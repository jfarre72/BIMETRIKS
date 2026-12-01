-- =====================================================================
-- Clientes por usuario (staff acotado a SUS clientes)
--
-- Antes: todo ADMIN / CONSULTANT veía y editaba TODOS los clientes.
-- Ahora:
--   * SUPER-ADMIN (profiles.is_super_admin): ve y administra todo.
--   * ADMIN / CONSULTANT: sólo los clientes de los que es miembro
--     (tabla client_members). Quien crea un cliente queda como miembro.
--   * ADMIN: además administra los usuarios y miembros de SUS clientes.
--   * CLIENT: sin cambios (sólo su cliente, profiles.client_id).
--
-- Los clientes existentes se asignan al super-admin (usuario "admin").
-- =====================================================================

-- Super-admin -----------------------------------------------------------------
alter table public.profiles add column if not exists is_super_admin boolean not null default false;

update public.profiles set is_super_admin = true
where id = (
  select id from public.profiles
  where role = 'ADMIN'
  order by (username = 'admin') desc, created_at asc
  limit 1
)
and not exists (select 1 from public.profiles where is_super_admin);

create or replace function public.is_super_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_super_admin and role = 'ADMIN' from public.profiles where id = auth.uid()), false);
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select role = 'ADMIN' from public.profiles where id = auth.uid()), false);
$$;

-- Miembros de cada cliente (staff con acceso) ----------------------------------
create table if not exists public.client_members (
  client_id   uuid not null references public.clients(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (client_id, user_id)
);
create index if not exists client_members_user_idx on public.client_members (user_id);

-- Clientes existentes → super-admin.
insert into public.client_members (client_id, user_id)
select c.id, p.id
from public.clients c cross join public.profiles p
where p.is_super_admin
on conflict do nothing;

-- Helpers de acceso para staff -------------------------------------------------
create or replace function public.staff_can_access_client(p_client_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_super_admin()
      or (public.is_staff() and exists (
            select 1 from public.client_members m
            where m.client_id = p_client_id and m.user_id = auth.uid()));
$$;

create or replace function public.staff_can_access_project(p_project_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_super_admin()
      or (public.is_staff() and exists (
            select 1 from public.projects p
            join public.client_members m on m.client_id = p.client_id
            where p.id = p_project_id and m.user_id = auth.uid()));
$$;

create or replace function public.staff_can_access_requirement(p_requirement_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.requirements r
    where r.id = p_requirement_id and public.staff_can_access_project(r.project_id)
  );
$$;

create or replace function public.staff_can_access_sprint(p_sprint_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.sprints s
    where s.id = p_sprint_id and public.staff_can_access_project(s.project_id)
  );
$$;

-- ADMIN que administra el cliente (miembro) o super-admin.
create or replace function public.admin_can_manage_client(p_client_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_super_admin()
      or (public.is_admin() and exists (
            select 1 from public.client_members m
            where m.client_id = p_client_id and m.user_id = auth.uid()));
$$;

-- Políticas staff: de "todo" a "sus clientes" ----------------------------------
drop policy if exists clients_staff_all on public.clients;
create policy clients_staff_all on public.clients
  for all using (public.staff_can_access_client(id)) with check (public.staff_can_access_client(id));

drop policy if exists projects_staff_all on public.projects;
create policy projects_staff_all on public.projects
  for all using (public.staff_can_access_client(client_id)) with check (public.staff_can_access_client(client_id));

-- Tablas con project_id (nombre de la política existente → tabla).
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('areas_staff_all', 'areas'),
      ('req_statuses_staff_all', 'req_statuses'),
      ('req_priorities_staff_all', 'req_priorities'),
      ('req_types_staff_all', 'req_types'),
      ('requirement_counters_staff_all', 'requirement_counters'),
      ('requirements_staff_all', 'requirements'),
      ('sprints_staff_all', 'sprints'),
      ('contracted_hours_staff_all', 'contracted_hours'),
      ('time_entries_staff_all', 'time_entries'),
      ('project_documents_staff_all', 'project_documents'),
      ('people_staff_all', 'people'),
      ('tasks_staff_all', 'tasks'),
      ('dashboards_staff_all', 'dashboards'),
      ('work_logs_staff_all', 'work_logs')
    ) as v(policy, tbl)
  loop
    execute format('drop policy if exists %I on public.%I;', r.policy, r.tbl);
    execute format(
      'create policy %I on public.%I for all using (public.staff_can_access_project(project_id)) with check (public.staff_can_access_project(project_id));',
      r.policy, r.tbl);
  end loop;
end $$;

-- Tablas colgadas de un requerimiento.
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('requirement_notes_staff_all', 'requirement_notes'),
      ('req_attachments_staff_all', 'requirement_attachments'),
      ('req_checklist_staff_all', 'requirement_checklist')
    ) as v(policy, tbl)
  loop
    execute format('drop policy if exists %I on public.%I;', r.policy, r.tbl);
    execute format(
      'create policy %I on public.%I for all using (public.staff_can_access_requirement(requirement_id)) with check (public.staff_can_access_requirement(requirement_id));',
      r.policy, r.tbl);
  end loop;
end $$;

drop policy if exists sprint_requirements_staff_all on public.sprint_requirements;
create policy sprint_requirements_staff_all on public.sprint_requirements
  for all
  using (public.staff_can_access_sprint(sprint_id))
  with check (public.staff_can_access_sprint(sprint_id) and public.staff_can_access_requirement(requirement_id));

-- client_members ---------------------------------------------------------------
alter table public.client_members enable row level security;

drop policy if exists client_members_select on public.client_members;
create policy client_members_select on public.client_members
  for select using (user_id = auth.uid() or public.staff_can_access_client(client_id));

drop policy if exists client_members_admin_insert on public.client_members;
create policy client_members_admin_insert on public.client_members
  for insert with check (public.admin_can_manage_client(client_id));

drop policy if exists client_members_admin_delete on public.client_members;
create policy client_members_admin_delete on public.client_members
  for delete using (public.admin_can_manage_client(client_id));

-- Perfiles: cada staff ve a los usuarios de SUS clientes ------------------------
create or replace function public.can_see_profile(p_profile_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_profile_id = auth.uid()
      or public.is_super_admin()
      or (public.is_staff() and exists (
            select 1 from public.profiles t
            where t.id = p_profile_id
              and (
                exists (select 1 from public.client_members mine
                        join public.client_members theirs on theirs.client_id = mine.client_id
                        where mine.user_id = auth.uid() and theirs.user_id = t.id)
                or exists (select 1 from public.client_members mine
                           where mine.user_id = auth.uid() and mine.client_id = t.client_id)
              )));
$$;

drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select
  using (public.can_see_profile(id));

-- Un usuario puede editar su perfil, pero NO su rol, cliente ni super-admin.
-- (service_role / SQL Editor, sin auth.uid(), no tiene restricción.)
create or replace function public.protect_profile_privileges()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_super_admin() then
    if new.role is distinct from old.role
       or new.client_id is distinct from old.client_id
       or new.is_super_admin is distinct from old.is_super_admin
       or new.username is distinct from old.username then
      raise exception 'No tenés permisos para cambiar el rol, cliente o usuario de un perfil';
    end if;
  end if;
  if auth.uid() is not null and new.is_super_admin is distinct from old.is_super_admin then
    raise exception 'El super-admin sólo se asigna desde la base';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_protect on public.profiles;
create trigger trg_profiles_protect before update on public.profiles
  for each row execute function public.protect_profile_privileges();

-- Alta de cliente: sólo ADMIN, y quien lo crea queda como miembro --------------
create or replace function public.create_client_project(
  p_client_name  text,
  p_project_name text default 'Servicio Data & Analytics',
  p_code         text default null
)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_name      text := nullif(trim(p_client_name), '');
  v_client_id uuid;
  v_project   uuid;
  v_template  uuid;
  v_code      text;
begin
  -- auth.uid() es null desde el SQL Editor / service_role: se permite.
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Sólo un ADMIN puede dar de alta clientes';
  end if;
  if v_name is null then
    raise exception 'El nombre del cliente es obligatorio';
  end if;
  if exists (select 1 from public.clients where lower(name) = lower(v_name)) then
    raise exception 'Ya existe un cliente llamado "%"', v_name;
  end if;

  -- Proyecto plantilla: el más antiguo (de él se copian los catálogos).
  select id into v_template from public.projects order by created_at asc limit 1;

  insert into public.clients (name) values (v_name) returning id into v_client_id;

  v_code := coalesce(
    nullif(trim(p_code), ''),
    upper(left(regexp_replace(v_name, '[^A-Za-z0-9]', '', 'g'), 6)) || '-01'
  );
  insert into public.projects (client_id, name, code)
  values (v_client_id, coalesce(nullif(trim(p_project_name), ''), 'Servicio Data & Analytics'), v_code)
  returning id into v_project;

  if v_template is not null then
    insert into public.req_statuses (project_id, name, color, sort_order, is_final)
      select v_project, name, color, sort_order, is_final from public.req_statuses where project_id = v_template;
    insert into public.req_priorities (project_id, name, color, weight)
      select v_project, name, color, weight from public.req_priorities where project_id = v_template;
    insert into public.req_types (project_id, name, color)
      select v_project, name, color from public.req_types where project_id = v_template;
  end if;

  -- Quien lo crea lo administra; el super-admin ve todo igual, pero lo sumamos
  -- para que figure como miembro.
  if auth.uid() is not null then
    insert into public.client_members (client_id, user_id) values (v_client_id, auth.uid())
    on conflict do nothing;
  end if;

  return v_project;
end;
$$;

grant execute on function public.create_client_project(text, text, text) to authenticated;
