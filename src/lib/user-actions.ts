"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { usernameToEmail } from "@/lib/constants";
import { getCurrentProfile, type CurrentProfile } from "@/lib/queries";

export type UserActionResult = { ok: boolean; error?: string };

export type PortalRole = "ADMIN" | "CONSULTANT" | "CLIENT";

export interface PortalUser {
  id: string;
  username: string;
  full_name: string | null;
  role: PortalRole;
  is_super_admin: boolean;
  /** CLIENT: su cliente. Staff: los clientes de los que es miembro. */
  clientIds: string[];
}

export interface ManagedClient {
  id: string;
  name: string;
}

const NO_PERMISSION: UserActionResult = { ok: false, error: "No tenés permisos para administrar usuarios." };

async function requireAdmin(): Promise<CurrentProfile | null> {
  const profile = await getCurrentProfile();
  return profile?.role === "ADMIN" ? profile : null;
}

/**
 * Clientes que el ADMIN actual administra (super-admin: todos). Sale del RLS:
 * un ADMIN sólo ve los clientes de los que es miembro.
 */
async function managedClientIds(): Promise<Set<string>> {
  const supabase = createClient();
  const { data } = await supabase.from("clients").select("id");
  return new Set(((data ?? []) as { id: string }[]).map((c) => c.id));
}

/** Usuarios visibles para el ADMIN (los de sus clientes) + sus clientes. */
export async function listPortalUsers(): Promise<{ users: PortalUser[]; clients: ManagedClient[] }> {
  if (!(await requireAdmin())) return { users: [], clients: [] };
  const supabase = createClient();
  const [profiles, members, clients] = await Promise.all([
    supabase.from("profiles").select("id,username,full_name,role,client_id,is_super_admin").order("username"),
    supabase.from("client_members").select("client_id,user_id"),
    supabase.from("clients").select("id,name").order("name"),
  ]);
  const byUser = new Map<string, string[]>();
  for (const m of (members.data ?? []) as { client_id: string; user_id: string }[]) {
    byUser.set(m.user_id, [...(byUser.get(m.user_id) ?? []), m.client_id]);
  }
  const users = ((profiles.data ?? []) as any[]).map((p) => ({
    id: p.id,
    username: p.username,
    full_name: p.full_name,
    role: p.role,
    is_super_admin: !!p.is_super_admin,
    clientIds: p.role === "CLIENT" ? (p.client_id ? [p.client_id] : []) : byUser.get(p.id) ?? [],
  }));
  return { users, clients: (clients.data ?? []) as ManagedClient[] };
}

const createSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .min(3, "El usuario debe tener al menos 3 caracteres")
    .max(40)
    .regex(/^[a-z0-9._-]+$/, "Usuario: sólo letras minúsculas, números, punto, guion y guion bajo"),
  password: z.string().min(8, "La contraseña debe tener al menos 8 caracteres"),
  fullName: z.string().trim().max(120).optional(),
  role: z.enum(["ADMIN", "CONSULTANT", "CLIENT"]),
  clientIds: z.array(z.string().uuid()),
});

/**
 * ADMIN: crea un usuario CONSULTANT / CLIENT y lo asigna a clientes que él
 * administra. CLIENT: exactamente un cliente (sólo verá ése).
 * Super-admin: además crea ADMIN, que pueden arrancar sin clientes (se dan de
 * alta los suyos al ingresar).
 */
export async function createPortalUser(payload: z.input<typeof createSchema>): Promise<UserActionResult> {
  const caller = await requireAdmin();
  if (!caller) return NO_PERMISSION;
  const parsed = createSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  const { username, password, role, clientIds } = parsed.data;
  const fullName = parsed.data.fullName || username;

  if (role === "ADMIN" && !caller.is_super_admin) {
    return { ok: false, error: "Sólo el super-admin puede crear administradores." };
  }
  if (role !== "ADMIN" && clientIds.length === 0) {
    return { ok: false, error: "Elegí al menos un cliente" };
  }
  if (role === "CLIENT" && clientIds.length !== 1) {
    return { ok: false, error: "Un usuario CLIENT se asigna a un único cliente." };
  }
  const managed = await managedClientIds();
  if (clientIds.some((id) => !managed.has(id))) {
    return { ok: false, error: "Sólo podés asignar clientes que administrás." };
  }

  let admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }

  const { data: existing } = await admin.from("profiles").select("id").eq("username", username).maybeSingle();
  if (existing) return { ok: false, error: `Ya existe el usuario "${username}".` };

  const { data: created, error } = await admin.auth.admin.createUser({
    email: usernameToEmail(username),
    password,
    email_confirm: true,
    user_metadata: { username, full_name: fullName },
  });
  if (error || !created.user) return { ok: false, error: error?.message ?? "No se pudo crear el usuario" };
  const userId = created.user.id;

  const { error: profileError } = await admin.from("profiles").upsert({
    id: userId,
    username,
    full_name: fullName,
    role,
    client_id: role === "CLIENT" ? clientIds[0] : null,
    is_super_admin: false,
  });
  if (profileError) {
    await admin.auth.admin.deleteUser(userId);
    return { ok: false, error: `No se pudo crear el perfil: ${profileError.message}` };
  }

  if (role !== "CLIENT" && clientIds.length > 0) {
    const { error: memberError } = await admin
      .from("client_members")
      .insert(clientIds.map((client_id) => ({ client_id, user_id: userId })));
    if (memberError) {
      await admin.auth.admin.deleteUser(userId);
      return { ok: false, error: `No se pudieron asignar los clientes: ${memberError.message}` };
    }
  }

  revalidatePath("/configuracion");
  return { ok: true };
}

/**
 * Lee el usuario destino con el RLS del ADMIN (si no lo ve, no es de sus
 * clientes) y valida que pueda tocarlo: un ADMIN común no administra a otros
 * ADMIN ni al super-admin.
 */
async function loadManageableUser(userId: string, caller: CurrentProfile) {
  const supabase = createClient();
  const { data } = await supabase
    .from("profiles")
    .select("id,role,client_id,is_super_admin")
    .eq("id", userId)
    .maybeSingle();
  const target = data as { id: string; role: PortalRole; client_id: string | null; is_super_admin: boolean } | null;
  if (!target) return null;
  if (target.id === caller.id) return null;
  if (target.is_super_admin) return null;
  if (target.role === "ADMIN" && !caller.is_super_admin) return null;
  return target;
}

/**
 * ADMIN: edita un usuario de sus clientes: nombre y a qué clientes (de los que
 * administra) tiene acceso. No toca los clientes que el ADMIN no administra.
 */
export async function updatePortalUser(
  userId: string,
  payload: { fullName: string; clientIds: string[] }
): Promise<UserActionResult> {
  const caller = await requireAdmin();
  if (!caller) return NO_PERMISSION;
  const target = await loadManageableUser(userId, caller);
  if (!target) return NO_PERMISSION;
  const fullName = payload.fullName?.trim();
  if (!fullName) return { ok: false, error: "El nombre es obligatorio" };
  if (fullName.length > 120) return { ok: false, error: "El nombre es demasiado largo" };
  const managed = await managedClientIds();
  const clientIds = payload.clientIds ?? [];
  const wanted = new Set(clientIds.filter((id) => managed.has(id)));
  if (target.role === "CLIENT") {
    if (wanted.size !== 1) return { ok: false, error: "Un usuario CLIENT se asigna a un único cliente." };
    if (target.client_id && !managed.has(target.client_id)) return NO_PERMISSION;
  }

  let admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  const { error: nameError } = await admin.from("profiles").update({ full_name: fullName }).eq("id", userId);
  if (nameError) return { ok: false, error: nameError.message };

  if (target.role === "CLIENT") {
    const { error } = await admin.from("profiles").update({ client_id: [...wanted][0] }).eq("id", userId);
    if (error) return { ok: false, error: error.message };
  } else {
    // Staff: altas/bajas en client_members con el RLS del ADMIN.
    const supabase = createClient();
    const { data: current } = await supabase.from("client_members").select("client_id").eq("user_id", userId);
    const have = new Set(((current ?? []) as { client_id: string }[]).map((m) => m.client_id));
    const toAdd = [...wanted].filter((id) => !have.has(id));
    const toRemove = [...have].filter((id) => managed.has(id) && !wanted.has(id));
    if (toAdd.length) {
      const { error } = await supabase.from("client_members").insert(toAdd.map((client_id) => ({ client_id, user_id: userId })));
      if (error) return { ok: false, error: error.message };
    }
    if (toRemove.length) {
      const { error } = await supabase.from("client_members").delete().eq("user_id", userId).in("client_id", toRemove);
      if (error) return { ok: false, error: error.message };
    }
  }

  revalidatePath("/configuracion");
  return { ok: true };
}

/** ADMIN: cambia la contraseña de un usuario de sus clientes. */
export async function resetUserPassword(userId: string, password: string): Promise<UserActionResult> {
  const caller = await requireAdmin();
  if (!caller) return NO_PERMISSION;
  if (!password || password.length < 8) return { ok: false, error: "La contraseña debe tener al menos 8 caracteres" };
  const target = await loadManageableUser(userId, caller);
  if (!target) return NO_PERMISSION;
  let admin;
  try {
    admin = createAdminClient();
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  const { error } = await admin.auth.admin.updateUserById(userId, { password });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Mi perfil (cualquier usuario sobre sí mismo)
// ---------------------------------------------------------------------------

/** Cambia el nombre visible del usuario actual. */
export async function updateMyProfile(payload: { fullName: string }): Promise<UserActionResult> {
  const profile = await getCurrentProfile();
  if (!profile) return { ok: false, error: "Sesión expirada" };
  const fullName = payload.fullName?.trim();
  if (!fullName) return { ok: false, error: "El nombre es obligatorio" };
  if (fullName.length > 120) return { ok: false, error: "El nombre es demasiado largo" };
  const supabase = createClient();
  const { error } = await supabase.from("profiles").update({ full_name: fullName }).eq("id", profile.id);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Cambia la contraseña del usuario actual (pide la actual para confirmar). */
export async function changeMyPassword(payload: { current: string; next: string }): Promise<UserActionResult> {
  const profile = await getCurrentProfile();
  if (!profile) return { ok: false, error: "Sesión expirada" };
  if (!payload.next || payload.next.length < 8) {
    return { ok: false, error: "La contraseña nueva debe tener al menos 8 caracteres" };
  }
  const supabase = createClient();
  const { error: authError } = await supabase.auth.signInWithPassword({
    email: usernameToEmail(profile.username),
    password: payload.current ?? "",
  });
  if (authError) return { ok: false, error: "La contraseña actual no es correcta" };
  const { error } = await supabase.auth.updateUser({ password: payload.next });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
