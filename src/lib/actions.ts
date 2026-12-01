"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { cookies } from "next/headers";
import { ACTIVE_PROJECT_COOKIE, getProjectId } from "@/lib/project";
import { clearReadCache } from "@/lib/cache";
import { MEETING_STATUS_NAMES } from "@/lib/requirement-kind";

async function currentProfileId(): Promise<string | null> {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

/** Rol del usuario autenticado (ADMIN | CONSULTANT | CLIENT | null). */
async function currentProfileRole(): Promise<string | null> {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase.from("profiles").select("role").eq("id", user.id).single();
  return (data as any)?.role ?? null;
}

const NO_PERMISSION = { ok: false, error: "No tenés permisos para realizar esta acción." } as const;

/** true si el usuario autenticado es CLIENT (sólo lectura, salvo excepciones). */
async function isClientUser(): Promise<boolean> {
  return (await currentProfileRole()) === "CLIENT";
}

const emptyToNull = (v: unknown) => (v === "" || v === undefined ? null : v);

// ---------------------------------------------------------------------------
// Requerimientos
// ---------------------------------------------------------------------------
const requirementSchema = z.object({
  id: z.string().uuid().optional(),
  title: z.string().min(1, "El título es obligatorio"),
  description: z.preprocess(emptyToNull, z.string().nullable()),
  module: z.preprocess(emptyToNull, z.string().nullable()),
  dashboard: z.preprocess(emptyToNull, z.string().nullable()),
  area_id: z.preprocess(emptyToNull, z.string().uuid().nullable()),
  type_id: z.preprocess(emptyToNull, z.string().uuid().nullable()),
  priority_id: z.preprocess(emptyToNull, z.string().uuid().nullable()),
  status_id: z.preprocess(emptyToNull, z.string().uuid().nullable()),
  assignee_id: z.preprocess(emptyToNull, z.string().uuid().nullable()),
  validator_id: z.preprocess(emptyToNull, z.string().uuid().nullable()),
  estimated_hours: z.coerce.number().min(0).default(0),
  observations: z.preprocess(emptyToNull, z.string().nullable()),
  sprint_id: z.preprocess(emptyToNull, z.string().uuid().nullable()).optional(),
  kind: z.enum(["REQ", "MEETING"]).optional(),
});

export type ActionResult = { ok: boolean; error?: string; id?: string; code?: string };

// Inserta una entrada en el historial/timeline del requerimiento.
async function logReqNote(
  supabase: any,
  requirementId: string,
  eventType: string,
  body: string,
  authorId: string | null
) {
  await supabase.from("requirement_notes").insert({
    requirement_id: requirementId,
    event_type: eventType,
    event_date: new Date().toISOString().slice(0, 10),
    body,
    author_id: authorId,
  });
}

// Metadatos de los campos editables, para armar un historial legible.
const REQ_FIELD_META: Record<string, { label: string; table?: string }> = {
  title: { label: "Título" },
  description: { label: "Descripción" },
  module: { label: "Módulo" },
  dashboard: { label: "Dashboard" },
  area_id: { label: "Área", table: "areas" },
  type_id: { label: "Tipo", table: "req_types" },
  priority_id: { label: "Prioridad", table: "req_priorities" },
  status_id: { label: "Estado", table: "req_statuses" },
  assignee_id: { label: "Responsable", table: "people" },
  validator_id: { label: "Validación", table: "people" },
  estimated_hours: { label: "Horas estimadas" },
  observations: { label: "Observaciones" },
};

// Resuelve el nombre visible de un valor (id → nombre para campos catalogados).
async function displayFieldValue(supabase: any, field: string, value: unknown): Promise<string> {
  if (value === null || value === undefined || value === "") return "—";
  const table = REQ_FIELD_META[field]?.table;
  if (table) {
    const { data } = await supabase.from(table).select("name").eq("id", value).single();
    return (data as any)?.name ?? "—";
  }
  return String(value);
}

/** Compara los valores previos y nuevos de un requerimiento y registra en el
 *  historial cada campo modificado. */
async function logRequirementChanges(
  supabase: any,
  requirementId: string,
  before: Record<string, any>,
  after: Record<string, any>,
  authorId: string | null
) {
  const lines: string[] = [];
  for (const field of Object.keys(REQ_FIELD_META)) {
    if (!(field in after)) continue;
    const prev = before?.[field] ?? null;
    const next = after[field] ?? null;
    const changed =
      field === "estimated_hours" ? Number(prev ?? 0) !== Number(next ?? 0) : (prev ?? null) !== (next ?? null);
    if (!changed) continue;
    const [from, to] = await Promise.all([
      displayFieldValue(supabase, field, prev),
      displayFieldValue(supabase, field, next),
    ]);
    lines.push(`${REQ_FIELD_META[field].label}: "${from}" → "${to}"`);
  }
  if (lines.length > 0) {
    await logReqNote(supabase, requirementId, "edición", lines.join("\n"), authorId);
  }
}

/** Reasigna el sprint de un requerimiento y lo registra en el historial.
 *  `nextSprintId` null = quitar de todo sprint. Devuelve los sprints afectados. */
async function setRequirementSprint(
  supabase: any,
  requirementId: string,
  nextSprintId: string | null,
  authorId: string | null
): Promise<Set<string>> {
  const { data: prevLinks } = await supabase
    .from("sprint_requirements")
    .select("sprint_id")
    .eq("requirement_id", requirementId);
  const currentSprintId = (prevLinks?.[0] as any)?.sprint_id ?? null;
  const affected = new Set<string>((prevLinks ?? []).map((l: any) => l.sprint_id));
  if (currentSprintId === nextSprintId) return affected;

  await supabase.from("sprint_requirements").delete().eq("requirement_id", requirementId);
  if (nextSprintId) {
    await supabase
      .from("sprint_requirements")
      .insert({ sprint_id: nextSprintId, requirement_id: requirementId, added_by: authorId });
    affected.add(nextSprintId);
    const { data: sp } = await supabase.from("sprints").select("name").eq("id", nextSprintId).single();
    await logReqNote(supabase, requirementId, "sprint", `Asignado al sprint "${(sp as any)?.name ?? ""}"`, authorId);
    await maybePrioritizeOnSprint(supabase, requirementId, authorId);
  } else {
    await logReqNote(supabase, requirementId, "sprint", "Quitado del sprint", authorId);
  }
  return affected;
}

// Normaliza un nombre de estado: sin acentos, minúsculas, sin espacios extra.
function norm(s: string): string {
  return (s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

type StatusRow = { id: string; name: string; sort_order: number; is_final: boolean };

// Estados del proyecto, ordenados por su posición en el flujo.
async function getProjectStatuses(supabase: any): Promise<StatusRow[]> {
  const projectId = await getProjectId();
  const { data } = await supabase
    .from("req_statuses")
    .select("id,name,sort_order,is_final")
    .eq("project_id", projectId)
    .order("sort_order");
  return (data ?? []) as StatusRow[];
}

/**
 * Cambia el estado de un requerimiento y lo registra en el historial. Si el
 * salto omite estados intermedios (p. ej. de "En relevamiento" a "En
 * desarrollo"), deja constancia de que pasó por todos los estados previos.
 * `reason` reemplaza el texto por defecto de la nota principal.
 */
/** ¿El estado está habilitado para reuniones? */
async function isMeetingStatus(supabase: any, statusId: string): Promise<boolean> {
  const statuses = await getProjectStatuses(supabase);
  const s = statuses.find((x) => x.id === statusId);
  return !!s && MEETING_STATUS_NAMES.includes(norm(s.name));
}

async function changeStatus(
  supabase: any,
  requirementId: string,
  newStatusId: string,
  authorId: string | null,
  reason?: string
): Promise<void> {
  const { data: before } = await supabase.from("requirements").select("status_id,kind").eq("id", requirementId).single();
  const oldId = (before as any)?.status_id ?? null;
  if (oldId === newStatusId) return;
  const meeting = (before as any)?.kind === "MEETING";

  const { error } = await supabase
    .from("requirements")
    .update({ status_id: newStatusId, updated_by: authorId })
    .eq("id", requirementId);
  if (error) return;

  const statuses = await getProjectStatuses(supabase);
  const oldS = statuses.find((s) => s.id === oldId);
  const newS = statuses.find((s) => s.id === newStatusId);

  // Salto hacia adelante: registrar los estados intermedios que se dan por cumplidos.
  if (oldS && newS && newS.sort_order > oldS.sort_order + 1) {
    const skipped = statuses.filter(
      (s) =>
        s.sort_order > oldS.sort_order &&
        s.sort_order < newS.sort_order &&
        !s.is_final &&
        (!meeting || MEETING_STATUS_NAMES.includes(norm(s.name)))
    );
    if (skipped.length) {
      await logReqNote(
        supabase,
        requirementId,
        "estado",
        `Avance directo: se dan por cumplidos ${skipped.map((s) => s.name).join(", ")}`,
        authorId
      );
    }
  }

  await logReqNote(supabase, requirementId, "estado", reason ?? `Estado cambiado a "${newS?.name ?? ""}"`, authorId);

  const { data: links } = await supabase.from("sprint_requirements").select("sprint_id").eq("requirement_id", requirementId);
  for (const l of (links ?? []) as any[]) await syncSprintStatus(supabase, l.sprint_id);
}

/**
 * Al asignar a un sprint, un requerimiento sin estado o en "Nuevo" pasa a
 * "Priorizado" automáticamente (arranca el flujo desde ahí).
 */
async function maybePrioritizeOnSprint(supabase: any, requirementId: string, authorId: string | null): Promise<void> {
  const { data: r } = await supabase.from("requirements").select("status_id").eq("id", requirementId).single();
  const statuses = await getProjectStatuses(supabase);
  const priorizado = statuses.find((s) => norm(s.name) === "priorizado");
  if (!priorizado) return;
  const curId = (r as any)?.status_id ?? null;
  const cur = statuses.find((s) => s.id === curId);
  // Sólo promovemos cuando aún no tiene estado o está en "Nuevo".
  if (curId && norm(cur?.name ?? "") !== "nuevo") return;
  await changeStatus(supabase, requirementId, priorizado.id, authorId, "Priorizado automáticamente al asignar a un sprint");
}

/** Garantiza que el dashboard exista en el catálogo (lo agrega si es nuevo). */
async function ensureDashboard(supabase: any, name: string | null | undefined): Promise<void> {
  const value = (name ?? "").trim();
  if (!value) return;
  const projectId = await getProjectId();
  const { data: existing } = await supabase
    .from("dashboards")
    .select("id")
    .eq("project_id", projectId)
    .ilike("name", value)
    .limit(1);
  if (existing && existing.length > 0) return;
  const { data: last } = await supabase
    .from("dashboards")
    .select("sort_order")
    .eq("project_id", projectId)
    .order("sort_order", { ascending: false })
    .limit(1);
  const sort_order = Number((last?.[0] as any)?.sort_order ?? 0) + 1;
  await supabase.from("dashboards").insert({ project_id: projectId, name: value, sort_order });
}

export async function saveRequirement(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const parsed = requirementSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { ok: false, error: parsed.error.errors[0]?.message ?? "Datos inválidos" };
  }
  const supabase = createClient();
  const uid = await currentProfileId();
  const role = await currentProfileRole();
  const isClient = role === "CLIENT";
  let { id, sprint_id, kind, ...values } = parsed.data;
  let sprintProvided = "sprint_id" in parsed.data;

  // El CLIENT sólo puede CREAR (nunca editar/priorizar). Se ignoran los campos
  // de gestión y el requerimiento arranca en "Nuevo" para que el staff lo priorice.
  if (isClient) {
    if (id) return { ok: false, error: "No tenés permisos para editar requerimientos." };
    const statuses = await getProjectStatuses(supabase);
    const nuevo = statuses.find((s) => norm(s.name) === "nuevo");
    values = {
      ...values,
      type_id: null,
      priority_id: null,
      status_id: nuevo?.id ?? null,
      assignee_id: null,
      validator_id: null,
      estimated_hours: 0,
    };
    sprint_id = null;
    sprintProvided = false;
    kind = "REQ";
  }

  // Reuniones: sólo el ADMIN las crea y el tipo no cambia al editar.
  if (id) {
    const { data: cur } = await supabase.from("requirements").select("kind").eq("id", id).single();
    kind = (cur as any)?.kind ?? "REQ";
  } else if (kind === "MEETING" && role !== "ADMIN") {
    return { ok: false, error: "Sólo el administrador puede crear reuniones." };
  }
  if (kind === "MEETING") {
    // Sin tipo/dashboard/módulo/validación: no pasan por el flujo de desarrollo.
    values = { ...values, type_id: null, module: null, dashboard: null, validator_id: null };
    if (values.status_id && !(await isMeetingStatus(supabase, values.status_id))) {
      return { ok: false, error: "Las reuniones sólo pueden estar en Nuevo, Priorizado, Estimado o Finalizado." };
    }
  }

  // Si el dashboard indicado es nuevo, lo agregamos al catálogo.
  await ensureDashboard(supabase, values.dashboard);

  if (id) {
    // Estado previo, para registrar en el historial qué cambió.
    const { data: before } = await supabase
      .from("requirements")
      .select(Object.keys(REQ_FIELD_META).join(","))
      .eq("id", id)
      .single();

    const { error } = await supabase
      .from("requirements")
      .update({ ...values, updated_by: uid })
      .eq("id", id);
    if (error) return { ok: false, error: error.message };

    await logRequirementChanges(supabase, id, (before as any) ?? {}, values, uid);

    // Al cargar horas estimadas, el requerimiento pasa a "Estimado"
    // (si su estado actual es anterior a Estimado en el flujo).
    if (Number(values.estimated_hours) > 0) {
      const statuses = await getProjectStatuses(supabase);
      const estimado = statuses.find((s) => norm(s.name) === "estimado");
      const cur = statuses.find((s) => s.id === values.status_id);
      if (estimado && cur && cur.sort_order < estimado.sort_order) {
        await changeStatus(supabase, id, estimado.id, uid, `Estimado automáticamente (${values.estimated_hours} h)`);
      }
    }

    // Reasignación de sprint (queda registrada) y recálculo de su estado.
    if (sprintProvided) {
      const affected = await setRequirementSprint(supabase, id, sprint_id ?? null, uid);
      for (const sid of affected) await syncSprintStatus(supabase, sid);
      revalidatePath("/sprints");
    }

    revalidatePath("/backlog");
    revalidatePath(`/tracking/${id}`);
    clearReadCache();
    return { ok: true, id };
  }

  const projectId = await getProjectId();
  // Nuevo requerimiento cae al fondo de "Sin asignar" (mayor sort_index + 10).
  const { data: last } = await supabase
    .from("requirements")
    .select("sort_index")
    .eq("project_id", projectId)
    .order("sort_index", { ascending: false })
    .limit(1);
  const nextIndex = Number((last?.[0] as any)?.sort_index ?? 0) + 10;

  const { data, error } = await supabase
    .from("requirements")
    .insert({ ...values, kind: kind ?? "REQ", project_id: projectId, sort_index: nextIndex, created_by: uid, updated_by: uid })
    .select("id,code")
    .single();
  if (error) return { ok: false, error: error.message };
  if (data?.id && sprint_id) {
    const affected = await setRequirementSprint(supabase, data.id, sprint_id, uid);
    for (const sid of affected) await syncSprintStatus(supabase, sid);
    revalidatePath("/sprints");
  }
  revalidatePath("/backlog");
  clearReadCache();
  return { ok: true, id: data?.id, code: (data as any)?.code };
}

/**
 * Recalcula el estado de un sprint según sus requerimientos:
 * sin reqs → Planificado · todos finalizados → Finalizado · caso contrario → Activo.
 * No pisa un sprint en "Pausado" (control manual).
 */
async function syncSprintStatus(supabase: any, sprintId: string) {
  const { data: sprint } = await supabase.from("sprints").select("status").eq("id", sprintId).single();
  if (!sprint || sprint.status === "Pausado") return;
  const { data: links } = await supabase
    .from("sprint_requirements")
    .select("requirement:requirements(status:req_statuses(is_final))")
    .eq("sprint_id", sprintId);
  const reqs = (links ?? []).map((l: any) => l.requirement).filter(Boolean);
  let next: string;
  if (reqs.length === 0) next = "Planificado";
  else if (reqs.every((r: any) => r.status?.is_final)) next = "Finalizado";
  else next = "Activo";
  if (next !== sprint.status) await supabase.from("sprints").update({ status: next }).eq("id", sprintId);
}

export async function updateRequirementField(id: string, field: "status_id" | "priority_id", value: string) {
  if (await isClientUser()) return NO_PERMISSION;
  const supabase = createClient();
  const uid = await currentProfileId();

  if (field === "status_id") {
    const { data: req } = await supabase.from("requirements").select("kind").eq("id", id).single();
    if ((req as any)?.kind === "MEETING" && !(await isMeetingStatus(supabase, value))) {
      return { ok: false, error: "Estado no válido para una reunión." };
    }
    // changeStatus actualiza, registra el cambio (y los estados omitidos) y
    // recalcula el estado del sprint.
    await changeStatus(supabase, id, value, uid);
  } else {
    const { error } = await supabase
      .from("requirements")
      .update({ [field]: value, updated_by: uid })
      .eq("id", id);
    if (error) return { ok: false, error: error.message };
  }

  revalidatePath("/backlog");
  revalidatePath("/sprints");
  revalidatePath(`/tracking/${id}`);
  clearReadCache();
  return { ok: true };
}

/** Carga/actualiza las horas estimadas de un requerimiento (queda registrado). */
export async function updateEstimatedHours(requirementId: string, hours: number) {
  if (await isClientUser()) return NO_PERMISSION;
  if (hours == null || hours < 0) return { ok: false, error: "Ingresá las horas estimadas" };
  const supabase = createClient();
  const uid = await currentProfileId();
  const { error } = await supabase
    .from("requirements")
    .update({ estimated_hours: hours, updated_by: uid })
    .eq("id", requirementId);
  if (error) return { ok: false, error: error.message };
  await logReqNote(supabase, requirementId, "estado", `Horas estimadas: ${hours} h`, uid);
  revalidatePath("/backlog");
  revalidatePath("/sprints");
  revalidatePath(`/tracking/${requirementId}`);
  clearReadCache();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Notas / timeline manual
// ---------------------------------------------------------------------------
export async function addRequirementNote(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const reqId = String(formData.get("requirement_id") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  // El CLIENT sólo puede agregar notas simples (no eventos de estado/horas/etc.).
  const eventType = (await isClientUser()) ? "nota" : String(formData.get("event_type") ?? "nota");
  const eventDate = String(formData.get("event_date") ?? "") || new Date().toISOString().slice(0, 10);
  if (!reqId || !body) return { ok: false, error: "Escribí una nota" };
  const supabase = createClient();
  const uid = await currentProfileId();
  const { error } = await supabase.from("requirement_notes").insert({
    requirement_id: reqId,
    body,
    event_type: eventType,
    event_date: eventDate,
    author_id: uid,
  });
  if (error) return { ok: false, error: error.message };
  revalidatePath(`/tracking/${reqId}`);
  clearReadCache();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Sprints
// ---------------------------------------------------------------------------
const sprintSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().min(1, "El nombre es obligatorio"),
  description: z.preprocess(emptyToNull, z.string().nullable()),
  start_date: z.preprocess(emptyToNull, z.string().nullable()),
  target_date: z.preprocess(emptyToNull, z.string().nullable()),
  status: z.enum(["Planificado", "Activo", "Finalizado", "Pausado"]).default("Planificado"),
});

export async function saveSprint(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  if (await isClientUser()) return NO_PERMISSION;
  const parsed = sprintSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, error: parsed.error.errors[0]?.message ?? "Datos inválidos" };
  const supabase = createClient();
  const uid = await currentProfileId();
  const { id, ...values } = parsed.data;
  if (id) {
    const { error } = await supabase.from("sprints").update({ ...values, updated_by: uid }).eq("id", id);
    if (error) return { ok: false, error: error.message };
  } else {
    const { error } = await supabase
      .from("sprints")
      .insert({ ...values, project_id: await getProjectId(), created_by: uid, updated_by: uid });
    if (error) return { ok: false, error: error.message };
  }
  revalidatePath("/sprints");
  clearReadCache();
  return { ok: true };
}

export async function assignToSprint(sprintId: string, requirementIds: string[]) {
  if (await isClientUser()) return NO_PERMISSION;
  const supabase = createClient();
  const uid = await currentProfileId();
  const rows = requirementIds.map((requirement_id) => ({ sprint_id: sprintId, requirement_id, added_by: uid }));
  const { error } = await supabase.from("sprint_requirements").upsert(rows, { onConflict: "sprint_id,requirement_id" });
  if (error) return { ok: false, error: error.message };
  const { data: sp } = await supabase.from("sprints").select("name").eq("id", sprintId).single();
  for (const requirement_id of requirementIds) {
    await logReqNote(supabase, requirement_id, "sprint", `Asignado al sprint "${(sp as any)?.name ?? ""}"`, uid);
    await maybePrioritizeOnSprint(supabase, requirement_id, uid);
  }
  revalidatePath("/backlog");
  revalidatePath("/sprints");
  revalidatePath(`/sprints/${sprintId}`);
  clearReadCache();
  return { ok: true };
}

/**
 * Mueve un requerimiento a un grupo (sprint o "sin asignar") y persiste el
 * orden del grupo destino. `targetSprintId` null = sin asignar.
 * `orderedIds` es la lista completa de IDs del grupo destino, en el nuevo orden.
 */
export async function moveRequirement(
  requirementId: string,
  targetSprintId: string | null,
  orderedIds: string[]
) {
  if (await isClientUser()) return NO_PERMISSION;
  const supabase = createClient();
  const uid = await currentProfileId();

  // Sprints afectados (origen + destino) para recalcular su estado luego.
  const { data: prevLinks } = await supabase.from("sprint_requirements").select("sprint_id").eq("requirement_id", requirementId);
  const currentSprintId = (prevLinks?.[0] as any)?.sprint_id ?? null;
  const affected = new Set<string>([...(prevLinks ?? []).map((l: any) => l.sprint_id)]);
  if (targetSprintId) affected.add(targetSprintId);

  // 1) Reasignar sprint: sacar de cualquier sprint y, si corresponde, asignar al destino.
  await supabase.from("sprint_requirements").delete().eq("requirement_id", requirementId);
  if (targetSprintId) {
    const { error } = await supabase
      .from("sprint_requirements")
      .insert({ sprint_id: targetSprintId, requirement_id: requirementId, added_by: uid });
    if (error) return { ok: false, error: error.message };
  }

  // Registrar el cambio de sprint en el historial (solo si efectivamente cambió).
  if (currentSprintId !== targetSprintId) {
    if (targetSprintId) {
      const { data: sp } = await supabase.from("sprints").select("name").eq("id", targetSprintId).single();
      await logReqNote(supabase, requirementId, "sprint", `Asignado al sprint "${(sp as any)?.name ?? ""}"`, uid);
      await maybePrioritizeOnSprint(supabase, requirementId, uid);
    } else {
      await logReqNote(supabase, requirementId, "sprint", "Quitado del sprint", uid);
    }
  }

  // 2) Persistir el orden del grupo destino (sort_index = posición * 10).
  await Promise.all(
    orderedIds.map((id, i) =>
      supabase.from("requirements").update({ sort_index: (i + 1) * 10 }).eq("id", id)
    )
  );

  // 3) Recalcular estado de los sprints afectados.
  for (const sid of affected) await syncSprintStatus(supabase, sid);

  revalidatePath("/backlog");
  revalidatePath("/sprints");
  clearReadCache();
  return { ok: true };
}

export async function removeFromSprint(sprintId: string, requirementId: string) {
  if (await isClientUser()) return NO_PERMISSION;
  const supabase = createClient();
  const { error } = await supabase
    .from("sprint_requirements")
    .delete()
    .eq("sprint_id", sprintId)
    .eq("requirement_id", requirementId);
  if (error) return { ok: false, error: error.message };
  revalidatePath(`/sprints/${sprintId}`);
  clearReadCache();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Horas
// ---------------------------------------------------------------------------
export async function addTimeEntry(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const schema = z.object({
    entry_date: z.string().min(1),
    hours: z.coerce.number().positive("Las horas deben ser mayores a 0"),
    requirement_id: z.string().uuid("Elegí el requerimiento asociado"),
    sprint_id: z.preprocess(emptyToNull, z.string().uuid().nullable()),
    description: z.preprocess(emptyToNull, z.string().nullable()),
  });
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, error: parsed.error.errors[0]?.message ?? "Datos inválidos" };
  const supabase = createClient();
  const uid = await currentProfileId();
  const { error } = await supabase
    .from("time_entries")
    .insert({ ...parsed.data, project_id: await getProjectId(), created_by: uid });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/horas");
  revalidatePath("/");
  if (parsed.data.requirement_id) revalidatePath(`/tracking/${parsed.data.requirement_id}`);
  clearReadCache();
  return { ok: true };
}

/** Carga rápida de horas (usada al finalizar un requerimiento). */
export async function quickLogHours(
  requirementId: string,
  sprintId: string | null,
  hours: number,
  description?: string
) {
  if (await isClientUser()) return NO_PERMISSION;
  if (!hours || hours <= 0) return { ok: false, error: "Ingresá las horas reales" };
  const supabase = createClient();
  const uid = await currentProfileId();
  const { error } = await supabase.from("time_entries").insert({
    project_id: await getProjectId(),
    requirement_id: requirementId,
    sprint_id: sprintId,
    entry_date: new Date().toISOString().slice(0, 10),
    hours,
    description: description ?? null,
    created_by: uid,
  });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/backlog");
  revalidatePath("/sprints");
  revalidatePath("/horas");
  revalidatePath("/");
  revalidatePath(`/tracking/${requirementId}`);
  clearReadCache();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Registro de horas por requerimiento — staff (ADMIN / CONSULTANT).
// El ADMIN edita / borra cualquier registro; el CONSULTANT sólo los suyos.
// Se cargan a medida que se trabaja (fecha, horas, observación) y se suman a
// las horas utilizadas. Los requerimientos finalizados quedan como están.
// ---------------------------------------------------------------------------
const reqHoursSchema = z.object({
  requirement_id: z.string().uuid(),
  entry_date: z.string().min(1, "La fecha es obligatoria"),
  hours: z.coerce.number().positive("Las horas deben ser mayores a 0"),
  description: z.preprocess(emptyToNull, z.string().trim().nullable()),
});

/** true si el requerimiento está en un estado final (no admite cambios de horas). */
async function isRequirementFinal(supabase: ReturnType<typeof createClient>, requirementId: string) {
  const { data } = await supabase
    .from("requirements")
    .select("status:req_statuses(is_final)")
    .eq("id", requirementId)
    .single();
  return !!(data as any)?.status?.is_final;
}

/**
 * ¿El usuario actual puede editar / borrar este registro de horas?
 * ADMIN: cualquiera. CONSULTANT: sólo los que cargó él. CLIENT: ninguno.
 */
async function canManageTimeEntry(
  supabase: ReturnType<typeof createClient>,
  id: string,
  requirementId: string
): Promise<ActionResult | null> {
  const role = await currentProfileRole();
  if (role !== "ADMIN" && role !== "CONSULTANT") return NO_PERMISSION;
  const { data } = await supabase
    .from("time_entries")
    .select("created_by")
    .eq("id", id)
    .eq("requirement_id", requirementId)
    .maybeSingle();
  if (!data) return { ok: false, error: "No se encontró el registro de horas." };
  if (role === "CONSULTANT" && (data as any).created_by !== (await currentProfileId())) {
    return { ok: false, error: "Sólo podés modificar las horas que cargaste vos." };
  }
  return null;
}

function revalidateHours(requirementId: string) {
  revalidatePath(`/tracking/${requirementId}`);
  revalidatePath("/tracking");
  revalidatePath("/backlog");
  revalidatePath("/sprints");
  revalidatePath("/horas");
  revalidatePath("/");
  clearReadCache();
}

export async function logRequirementHours(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const role = await currentProfileRole();
  if (role !== "ADMIN" && role !== "CONSULTANT") return NO_PERMISSION;
  const parsed = reqHoursSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, error: parsed.error.errors[0]?.message ?? "Datos inválidos" };
  const supabase = createClient();
  const { requirement_id } = parsed.data;
  if (await isRequirementFinal(supabase, requirement_id)) {
    return { ok: false, error: "El requerimiento está finalizado: sus horas no se modifican." };
  }
  // Las horas cuentan en el sprint al que está asignado el requerimiento.
  const { data: link } = await supabase
    .from("sprint_requirements")
    .select("sprint_id")
    .eq("requirement_id", requirement_id)
    .limit(1)
    .maybeSingle();
  const { error } = await supabase.from("time_entries").insert({
    ...parsed.data,
    project_id: await getProjectId(),
    sprint_id: (link as any)?.sprint_id ?? null,
    created_by: await currentProfileId(),
  });
  if (error) return { ok: false, error: error.message };
  revalidateHours(requirement_id);
  return { ok: true };
}

const reqHoursUpdateSchema = reqHoursSchema.omit({ requirement_id: true });

/** Edita un registro de horas (fecha, horas, observación). Mismas reglas que la carga. */
export async function updateRequirementTimeEntry(
  id: string,
  requirementId: string,
  payload: { entry_date: string; hours: number | string; description?: string | null }
): Promise<ActionResult> {
  const parsed = reqHoursUpdateSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: parsed.error.errors[0]?.message ?? "Datos inválidos" };
  const supabase = createClient();
  const denied = await canManageTimeEntry(supabase, id, requirementId);
  if (denied) return denied;
  if (await isRequirementFinal(supabase, requirementId)) {
    return { ok: false, error: "El requerimiento está finalizado: sus horas no se modifican." };
  }
  const { data, error } = await supabase
    .from("time_entries")
    .update(parsed.data)
    .eq("id", id)
    .eq("requirement_id", requirementId)
    .select("id");
  if (error) return { ok: false, error: error.message };
  if (!data || data.length === 0) return { ok: false, error: "No se encontró el registro de horas." };
  revalidateHours(requirementId);
  return { ok: true };
}

export async function deleteRequirementTimeEntry(id: string, requirementId: string) {
  const supabase = createClient();
  const denied = await canManageTimeEntry(supabase, id, requirementId);
  if (denied) return denied;
  if (await isRequirementFinal(supabase, requirementId)) {
    return { ok: false, error: "El requerimiento está finalizado: sus horas no se modifican." };
  }
  const { error } = await supabase.from("time_entries").delete().eq("id", id).eq("requirement_id", requirementId);
  if (error) return { ok: false, error: error.message };
  revalidateHours(requirementId);
  return { ok: true };
}

export async function addContractedHours(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const schema = z.object({
    entry_date: z.string().min(1),
    hours: z.coerce.number().positive("Las horas deben ser mayores a 0"),
    note: z.preprocess(emptyToNull, z.string().nullable()),
  });
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, error: parsed.error.errors[0]?.message ?? "Datos inválidos" };
  const supabase = createClient();
  const uid = await currentProfileId();
  const { error } = await supabase
    .from("contracted_hours")
    .insert({ ...parsed.data, project_id: await getProjectId(), created_by: uid });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/horas");
  revalidatePath("/");
  clearReadCache();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Eliminaciones
// ---------------------------------------------------------------------------
export async function deleteRequirement(id: string) {
  const supabase = createClient();
  const uid = await currentProfileId();
  // Soft-delete para preservar historial; se saca de los sprints.
  const { data: prevLinks } = await supabase.from("sprint_requirements").select("sprint_id").eq("requirement_id", id);
  await supabase.from("sprint_requirements").delete().eq("requirement_id", id);
  // Las horas registradas se eliminan junto con el requerimiento.
  await supabase.from("time_entries").delete().eq("requirement_id", id);
  const { error } = await supabase
    .from("requirements")
    .update({ archived_at: new Date().toISOString(), updated_by: uid })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  for (const l of (prevLinks ?? []) as any[]) await syncSprintStatus(supabase, l.sprint_id);
  revalidatePath("/backlog");
  revalidatePath("/sprints");
  revalidatePath("/tracking");
  clearReadCache();
  return { ok: true };
}

export async function archiveSprint(id: string, archived: boolean) {
  if (await isClientUser()) return NO_PERMISSION;
  const supabase = createClient();
  const { error } = await supabase
    .from("sprints")
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  clearReadCache();
  revalidatePath("/sprints");
  revalidatePath("/backlog");
  return { ok: true };
}

export async function toggleContractedFlag(id: string, field: "invoiced" | "paid", value: boolean) {
  const supabase = createClient();
  const { error } = await supabase.from("contracted_hours").update({ [field]: value }).eq("id", id);
  if (error) return { ok: false, error: error.message };
  clearReadCache();
  revalidatePath("/facturacion");
  return { ok: true };
}

export async function setContractedInvoice(id: string, path: string | null, name: string | null) {
  const supabase = createClient();
  const { error } = await supabase.from("contracted_hours").update({ invoice_path: path, invoice_name: name }).eq("id", id);
  if (error) return { ok: false, error: error.message };
  clearReadCache();
  revalidatePath("/facturacion");
  return { ok: true };
}

export async function setContractedObservation(id: string, observation: string) {
  const supabase = createClient();
  const { error } = await supabase
    .from("contracted_hours")
    .update({ observation: observation.trim() || null })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  clearReadCache();
  revalidatePath("/facturacion");
  return { ok: true };
}

export async function setSprintContractedHours(id: string, hours: number | null) {
  if (await isClientUser()) return NO_PERMISSION;
  if (hours !== null && (!Number.isFinite(hours) || hours < 0)) return { ok: false, error: "Horas inválidas" };
  const supabase = createClient();
  const { error } = await supabase.from("sprints").update({ contracted_hours: hours }).eq("id", id);
  if (error) return { ok: false, error: error.message };
  clearReadCache();
  revalidatePath("/reporteria");
  return { ok: true };
}

export async function deleteSprint(id: string) {
  if (await isClientUser()) return NO_PERMISSION;
  const supabase = createClient();
  const { error } = await supabase.from("sprints").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/sprints");
  revalidatePath("/backlog");
  clearReadCache();
  return { ok: true };
}

export async function deleteTimeEntry(id: string) {
  const supabase = createClient();
  const { error } = await supabase.from("time_entries").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/horas");
  revalidatePath("/");
  clearReadCache();
  return { ok: true };
}

export async function deleteContractedHours(id: string) {
  const supabase = createClient();
  const { error } = await supabase.from("contracted_hours").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/horas");
  revalidatePath("/");
  clearReadCache();
  return { ok: true };
}

export async function deleteRequirementNote(id: string, requirementId: string) {
  if (await isClientUser()) return NO_PERMISSION;
  const supabase = createClient();
  const { error } = await supabase.from("requirement_notes").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  revalidatePath(`/tracking/${requirementId}`);
  clearReadCache();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Horas registrables (work_logs) — registro interno, sólo staff
// ---------------------------------------------------------------------------
const workLogSchema = z.object({
  id: z.string().uuid().optional(),
  log_date: z.string().min(1, "La fecha es obligatoria"),
  hours: z.coerce.number().positive("Las horas deben ser mayores a 0"),
  concept: z.string().trim().min(1, "El concepto es obligatorio"),
  notes: z.preprocess(emptyToNull, z.string().nullable()),
  image_path: z.string().nullable().optional(),
  image_name: z.string().nullable().optional(),
});

export async function upsertWorkLog(payload: z.input<typeof workLogSchema>) {
  const parsed = workLogSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  const { id, ...values } = parsed.data;
  const supabase = createClient();
  if (id) {
    const { error } = await supabase.from("work_logs").update(values).eq("id", id);
    if (error) return { ok: false, error: error.message };
  } else {
    const projectId = await getProjectId();
    const uid = await currentProfileId();
    const { error } = await supabase.from("work_logs").insert({ ...values, project_id: projectId, created_by: uid });
    if (error) return { ok: false, error: error.message };
  }
  revalidatePath("/configuracion");
  return { ok: true };
}

export async function toggleWorkLogInvoiced(id: string, value: boolean) {
  const supabase = createClient();
  const { error } = await supabase.from("work_logs").update({ invoiced: value }).eq("id", id);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/configuracion");
  return { ok: true };
}

export async function deleteWorkLog(id: string) {
  const supabase = createClient();
  const { data } = await supabase.from("work_logs").select("image_path").eq("id", id).single();
  const path = (data as any)?.image_path as string | null;
  if (path) await supabase.storage.from("attachments").remove([path]);
  const { error } = await supabase.from("work_logs").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/configuracion");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Responsables (people)
// ---------------------------------------------------------------------------
export async function upsertPerson(payload: { id?: string; name: string; role?: string; company?: string }) {
  const name = payload.name?.trim();
  if (!name) return { ok: false, error: "El nombre es obligatorio" };
  const supabase = createClient();
  const values = { name, role: payload.role?.trim() || null, company: payload.company?.trim() || null };
  if (payload.id) {
    const { error } = await supabase.from("people").update(values).eq("id", payload.id);
    if (error) return { ok: false, error: error.message };
  } else {
    const projectId = await getProjectId();
    const { data } = await supabase.from("people").select("sort_order").eq("project_id", projectId).order("sort_order", { ascending: false }).limit(1);
    const sort_order = Number((data?.[0] as any)?.sort_order ?? 0) + 1;
    const { error } = await supabase.from("people").insert({ ...values, project_id: projectId, sort_order });
    if (error) return { ok: false, error: error.message };
  }
  clearReadCache();
  revalidatePath("/configuracion");
  revalidatePath("/backlog");
  return { ok: true };
}

export async function deletePerson(id: string) {
  const supabase = createClient();
  const { error } = await supabase.from("people").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  clearReadCache();
  revalidatePath("/configuracion");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Tareas
// ---------------------------------------------------------------------------
export async function quickAddTask(title: string) {
  const t = title.trim();
  if (!t) return { ok: false, error: "Escribí un tema" };
  const supabase = createClient();
  const uid = await currentProfileId();
  const { error } = await supabase.from("tasks").insert({ project_id: await getProjectId(), title: t, created_by: uid });
  if (error) return { ok: false, error: error.message };
  clearReadCache();
  revalidatePath("/tareas");
  return { ok: true };
}

export async function saveTask(payload: {
  id?: string; title: string; detail?: string; assignee?: string; label?: string; due_date?: string | null;
}) {
  const title = payload.title?.trim();
  if (!title) return { ok: false, error: "El tema es obligatorio" };
  const supabase = createClient();
  const uid = await currentProfileId();
  const values = {
    title,
    detail: payload.detail?.trim() || null,
    assignee: payload.assignee?.trim() || null,
    label: payload.label?.trim() || null,
    due_date: payload.due_date || null,
  };
  if (payload.id) {
    const { error } = await supabase.from("tasks").update(values).eq("id", payload.id);
    if (error) return { ok: false, error: error.message };
  } else {
    const { error } = await supabase.from("tasks").insert({ ...values, project_id: await getProjectId(), created_by: uid });
    if (error) return { ok: false, error: error.message };
  }
  clearReadCache();
  revalidatePath("/tareas");
  return { ok: true };
}

export async function toggleTask(id: string, done: boolean) {
  const supabase = createClient();
  const { error } = await supabase.from("tasks").update({ done, done_at: done ? new Date().toISOString() : null }).eq("id", id);
  if (error) return { ok: false, error: error.message };
  clearReadCache();
  revalidatePath("/tareas");
  return { ok: true };
}

export async function deleteTask(id: string) {
  const supabase = createClient();
  const { error } = await supabase.from("tasks").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  clearReadCache();
  revalidatePath("/tareas");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Editar bloque de horas contratadas
// ---------------------------------------------------------------------------
export async function updateContractedHours(id: string, payload: { entry_date: string; hours: number; note?: string }) {
  if (!payload.hours || payload.hours <= 0) return { ok: false, error: "Las horas deben ser mayores a 0" };
  const supabase = createClient();
  const { error } = await supabase
    .from("contracted_hours")
    .update({ entry_date: payload.entry_date, hours: payload.hours, note: payload.note?.trim() || null })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  clearReadCache();
  revalidatePath("/horas");
  revalidatePath("/facturacion");
  revalidatePath("/");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
export async function signOut() {
  const supabase = createClient();
  await supabase.auth.signOut();
  cookies().delete(ACTIVE_PROJECT_COOKIE);
  revalidatePath("/", "layout");
}
