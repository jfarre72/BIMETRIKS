"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Pencil, KeyRound, Loader2, Check, X } from "lucide-react";
import { Button, Card, CardBody, Input, Label, Badge, Select } from "@/components/ui";
import { Modal } from "@/components/ui/sheet";
import {
  createPortalUser,
  updatePortalUser,
  resetUserPassword,
  type ManagedClient,
  type PortalRole,
  type PortalUser,
} from "@/lib/user-actions";

const ROLE_INFO: Record<PortalRole, { label: string; color: string; help: string }> = {
  ADMIN: {
    label: "Admin",
    color: "#7C3AED",
    help: "Administra sus clientes: crea clientes, usuarios y les da acceso.",
  },
  CONSULTANT: {
    label: "Consultor",
    color: "#1E5EFF",
    help: "Trabaja en los clientes asignados: carga horas, requerimientos, sprints. No administra usuarios.",
  },
  CLIENT: {
    label: "Cliente (lector)",
    color: "#D97706",
    help: "Usuario del cliente: sólo ve SU cliente y puede crear requerimientos.",
  },
};

export function UsersManager({
  users,
  clients,
  currentUserId,
  isSuperAdmin,
}: {
  users: PortalUser[];
  clients: ManagedClient[];
  currentUserId: string;
  isSuperAdmin: boolean;
}) {
  const router = useRouter();
  const clientName = useMemo(() => new Map(clients.map((c) => [c.id, c.name])), [clients]);

  // Alta
  const [createOpen, setCreateOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<PortalRole>("CONSULTANT");
  const [selected, setSelected] = useState<string[]>([]);

  // Edición de clientes / contraseña
  const [editing, setEditing] = useState<PortalUser | null>(null);
  const [editName, setEditName] = useState("");
  const [pwdUser, setPwdUser] = useState<PortalUser | null>(null);
  const [newPwd, setNewPwd] = useState("");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canManage = (u: PortalUser) =>
    u.id !== currentUserId && !u.is_super_admin && (u.role !== "ADMIN" || isSuperAdmin);

  function openCreate() {
    setUsername(""); setFullName(""); setPassword(""); setRole("CONSULTANT");
    setSelected(clients.length === 1 ? [clients[0].id] : []);
    setError(null); setCreateOpen(true);
  }
  function openEdit(u: PortalUser) {
    setEditing(u);
    setEditName(u.full_name || u.username);
    setSelected(u.clientIds.filter((id) => clientName.has(id)));
    setError(null);
  }
  function openPwd(u: PortalUser) { setPwdUser(u); setNewPwd(""); setError(null); }

  function toggleClient(id: string, single: boolean) {
    setSelected((cur) => (single ? [id] : cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  async function submitCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true); setError(null);
    const res = await createPortalUser({ username, password, fullName, role, clientIds: selected });
    setSaving(false);
    if (!res.ok) return setError(res.error ?? "No se pudo crear el usuario");
    setCreateOpen(false);
    setNotice(`Usuario «${username.trim().toLowerCase()}» creado. Pasale el usuario y la contraseña para que ingrese.`);
    router.refresh();
  }
  async function submitEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setSaving(true); setError(null);
    const res = await updatePortalUser(editing.id, { fullName: editName, clientIds: selected });
    setSaving(false);
    if (!res.ok) return setError(res.error ?? "No se pudo guardar");
    setEditing(null);
    router.refresh();
  }
  async function submitPwd(e: React.FormEvent) {
    e.preventDefault();
    if (!pwdUser) return;
    setSaving(true); setError(null);
    const res = await resetUserPassword(pwdUser.id, newPwd);
    setSaving(false);
    if (!res.ok) return setError(res.error ?? "No se pudo cambiar la contraseña");
    setNotice(`Contraseña de «${pwdUser.username}» actualizada.`);
    setPwdUser(null);
  }

  // Los ADMIN se crean desde «Administradores» (sólo super-admin).
  const roleOptions: PortalRole[] = ["CONSULTANT", "CLIENT"];

  const ClientPicker = ({ single }: { single: boolean }) => (
    <div>
      <Label>{single ? "Cliente" : "Clientes con acceso"}</Label>
      {clients.length === 0 ? (
        <p className="text-sm text-muted">No administrás clientes todavía. Creá uno en la pestaña Clientes.</p>
      ) : (
        <div className="max-h-48 space-y-1 overflow-y-auto rounded-xl border border-line p-2">
          {clients.map((c) => (
            <label key={c.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-canvas">
              <input
                type={single ? "radio" : "checkbox"}
                name="clients"
                checked={selected.includes(c.id)}
                onChange={() => toggleClient(c.id, single)}
                className="accent-brand"
              />
              <span className="text-ink">{c.name}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <Card>
      <CardBody>
        <div className="mb-3 flex items-center justify-between gap-3">
          <p className="text-sm text-muted">
            Usuarios de tus clientes. Cada usuario ve sólo los clientes a los que tiene acceso.
            {isSuperAdmin && " Como super-admin ves todos los usuarios."}
          </p>
          <Button size="sm" onClick={openCreate}><Plus size={15} /> Nuevo usuario</Button>
        </div>

        {notice && (
          <div className="mb-3 flex items-start justify-between gap-2 rounded-xl border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">
            <span>{notice}</span>
            <button onClick={() => setNotice(null)} aria-label="Cerrar"><X size={15} /></button>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-2 py-2">Usuario</th>
                <th className="w-36 px-2 py-2">Rol</th>
                <th className="px-2 py-2">Clientes</th>
                <th className="w-20 px-2 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="border-b border-line last:border-0 hover:bg-canvas/40">
                  <td className="px-2 py-2.5">
                    <div className="font-medium text-ink">{u.full_name || u.username}</div>
                    <div className="text-xs text-muted">@{u.username}{u.id === currentUserId && " · vos"}</div>
                  </td>
                  <td className="px-2 py-2.5">
                    <Badge color={ROLE_INFO[u.role].color}>{u.is_super_admin ? "Super-admin" : ROLE_INFO[u.role].label}</Badge>
                  </td>
                  <td className="px-2 py-2.5">
                    {u.is_super_admin ? (
                      <span className="text-muted">Todos</span>
                    ) : u.clientIds.length === 0 ? (
                      <span className="text-muted">—</span>
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {u.clientIds.map((id) => <Badge key={id}>{clientName.get(id) ?? "Otro cliente"}</Badge>)}
                      </div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2.5 text-right">
                    {canManage(u) && (
                      <>
                        <button onClick={() => openEdit(u)} title="Editar usuario" className="rounded-lg p-1.5 text-muted hover:bg-canvas hover:text-ink"><Pencil size={15} /></button>
                        <button onClick={() => openPwd(u)} title="Cambiar contraseña" className="rounded-lg p-1.5 text-muted hover:bg-canvas hover:text-ink"><KeyRound size={15} /></button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Alta */}
        <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Nuevo usuario">
          <form onSubmit={submitCreate} className="space-y-3">
            <div><Label>Usuario (para ingresar)</Label><Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="jperez" autoFocus required autoComplete="off" /></div>
            <div><Label>Nombre completo</Label><Input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Juan Pérez" /></div>
            <div><Label>Contraseña inicial</Label><Input type="text" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Mínimo 8 caracteres" required autoComplete="new-password" /></div>
            <div>
              <Label>Rol</Label>
              <Select
                value={role}
                onChange={(e) => {
                  const r = e.target.value as PortalRole;
                  setRole(r);
                  if (r === "CLIENT") setSelected((cur) => cur.slice(0, 1));
                }}
              >
                {roleOptions.map((r) => <option key={r} value={r}>{ROLE_INFO[r].label}</option>)}
              </Select>
              <p className="mt-1 text-xs text-muted">{ROLE_INFO[role].help}</p>
            </div>
            <ClientPicker single={role === "CLIENT"} />
            {error && <p className="text-sm text-red-600">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}><X size={15} /> Cancelar</Button>
              <Button type="submit" disabled={saving || selected.length === 0}>{saving ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Crear</Button>
            </div>
          </form>
        </Modal>

        {/* Editar usuario */}
        <Modal open={!!editing} onClose={() => setEditing(null)} title={`Editar @${editing?.username ?? ""}`}>
          {editing && (
            <form onSubmit={submitEdit} className="space-y-3">
              <div><Label>Nombre completo</Label><Input value={editName} onChange={(e) => setEditName(e.target.value)} required /></div>
              <div>
                <Label>Rol</Label>
                <p className="text-sm text-ink">{ROLE_INFO[editing.role].label}</p>
              </div>
              <ClientPicker single={editing.role === "CLIENT"} />
              {editing.clientIds.some((id) => !clientName.has(id)) && (
                <p className="text-xs text-muted">También tiene acceso a clientes que no administrás; esos no se modifican.</p>
              )}
              {error && <p className="text-sm text-red-600">{error}</p>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setEditing(null)}><X size={15} /> Cancelar</Button>
                <Button type="submit" disabled={saving || (editing.role === "CLIENT" && selected.length !== 1)}>{saving ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Guardar</Button>
              </div>
            </form>
          )}
        </Modal>

        {/* Contraseña */}
        <Modal open={!!pwdUser} onClose={() => setPwdUser(null)} title={`Nueva contraseña para @${pwdUser?.username ?? ""}`}>
          <form onSubmit={submitPwd} className="space-y-3">
            <div><Label>Nueva contraseña</Label><Input type="text" value={newPwd} onChange={(e) => setNewPwd(e.target.value)} placeholder="Mínimo 8 caracteres" autoFocus required autoComplete="new-password" /></div>
            {error && <p className="text-sm text-red-600">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setPwdUser(null)}><X size={15} /> Cancelar</Button>
              <Button type="submit" disabled={saving}>{saving ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Guardar</Button>
            </div>
          </form>
        </Modal>
      </CardBody>
    </Card>
  );
}
