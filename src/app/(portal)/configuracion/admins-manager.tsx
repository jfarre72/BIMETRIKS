"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, KeyRound, Loader2, Check, X, Copy, Wand2, ShieldCheck } from "lucide-react";
import { Button, Card, CardBody, Input, Label, Badge } from "@/components/ui";
import { Modal } from "@/components/ui/sheet";
import { createPortalUser, resetUserPassword, type ManagedClient, type PortalUser } from "@/lib/user-actions";

/** Contraseña legible para pasar por mensaje (sin caracteres ambiguos). */
function generatePassword(): string {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint32Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

type Credentials = { username: string; password: string; isNew: boolean };

/**
 * Sólo super-admin: alta de administradores. Un ADMIN nuevo arranca sin
 * clientes; al ingresar se da de alta los suyos y crea sus usuarios.
 */
export function AdminsManager({ users, clients }: { users: PortalUser[]; clients: ManagedClient[] }) {
  const router = useRouter();
  const clientName = useMemo(() => new Map(clients.map((c) => [c.id, c.name])), [clients]);
  const admins = users.filter((u) => u.role === "ADMIN" && !u.is_super_admin);

  const [createOpen, setCreateOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [pwdUser, setPwdUser] = useState<PortalUser | null>(null);
  const [newPwd, setNewPwd] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [credentials, setCredentials] = useState<Credentials | null>(null);
  const [copied, setCopied] = useState(false);

  function openCreate() {
    setUsername(""); setFullName(""); setPassword(generatePassword()); setError(null); setCreateOpen(true);
  }
  function openPwd(u: PortalUser) { setPwdUser(u); setNewPwd(generatePassword()); setError(null); }

  async function submitCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true); setError(null);
    const res = await createPortalUser({ username, password, fullName, role: "ADMIN", clientIds: [] });
    setSaving(false);
    if (!res.ok) return setError(res.error ?? "No se pudo crear el administrador");
    setCreateOpen(false);
    setCopied(false);
    setCredentials({ username: username.trim().toLowerCase(), password, isNew: true });
    router.refresh();
  }
  async function submitPwd(e: React.FormEvent) {
    e.preventDefault();
    if (!pwdUser) return;
    setSaving(true); setError(null);
    const res = await resetUserPassword(pwdUser.id, newPwd);
    setSaving(false);
    if (!res.ok) return setError(res.error ?? "No se pudo cambiar la contraseña");
    setCopied(false);
    setCredentials({ username: pwdUser.username, password: newPwd, isNew: false });
    setPwdUser(null);
  }

  const credentialsText = credentials
    ? `Portal BiMetriks: ${typeof window !== "undefined" ? window.location.origin : ""}/login\nUsuario: ${credentials.username}\nContraseña: ${credentials.password}`
    : "";

  async function copy() {
    try {
      await navigator.clipboard.writeText(credentialsText);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <Card>
      <CardBody>
        <div className="mb-3 flex items-center justify-between gap-3">
          <p className="text-sm text-muted">
            Sólo vos (super-admin) ves esta sección. Creá un administrador y pasale su usuario y contraseña: al
            ingresar da de alta sus propios clientes y usuarios, y sólo ve lo suyo.
          </p>
          <Button size="sm" onClick={openCreate}><Plus size={15} /> Nuevo administrador</Button>
        </div>

        {credentials && (
          <div className="mb-4 rounded-xl border border-green-200 bg-green-50 p-4">
            <div className="mb-2 flex items-start justify-between gap-2">
              <p className="text-sm font-medium text-green-800">
                {credentials.isNew ? "Administrador creado." : "Contraseña actualizada."} Pasale estos datos (la
                contraseña no se vuelve a mostrar):
              </p>
              <button onClick={() => setCredentials(null)} className="text-green-800" aria-label="Cerrar"><X size={15} /></button>
            </div>
            <pre className="whitespace-pre-wrap rounded-lg bg-white px-3 py-2 font-mono text-sm text-ink">{credentialsText}</pre>
            <div className="mt-2 flex justify-end">
              <Button size="sm" variant="secondary" onClick={copy}>
                {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? "Copiado" : "Copiar"}
              </Button>
            </div>
          </div>
        )}

        {admins.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted">Todavía no hay otros administradores.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
                  <th className="px-2 py-2">Administrador</th>
                  <th className="px-2 py-2">Sus clientes</th>
                  <th className="w-16 px-2 py-2"></th>
                </tr>
              </thead>
              <tbody>
                {admins.map((u) => (
                  <tr key={u.id} className="border-b border-line last:border-0 hover:bg-canvas/40">
                    <td className="px-2 py-2.5">
                      <div className="flex items-center gap-3">
                        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-violet-100 text-violet-700"><ShieldCheck size={15} /></span>
                        <div>
                          <div className="font-medium text-ink">{u.full_name || u.username}</div>
                          <div className="text-xs text-muted">@{u.username}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-2 py-2.5">
                      {u.clientIds.length === 0 ? (
                        <span className="text-muted">Sin clientes todavía</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {u.clientIds.map((id) => <Badge key={id}>{clientName.get(id) ?? "Cliente"}</Badge>)}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2.5 text-right">
                      <button onClick={() => openPwd(u)} title="Cambiar contraseña" className="rounded-lg p-1.5 text-muted hover:bg-canvas hover:text-ink"><KeyRound size={15} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Nuevo administrador">
          <form onSubmit={submitCreate} className="space-y-3">
            <div><Label>Usuario (para ingresar)</Label><Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="mgarcia" autoFocus required autoComplete="off" /></div>
            <div><Label>Nombre completo</Label><Input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="María García" /></div>
            <div>
              <Label>Contraseña inicial</Label>
              <div className="flex gap-2">
                <Input type="text" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" className="font-mono" />
                <Button type="button" variant="secondary" onClick={() => setPassword(generatePassword())} title="Generar otra"><Wand2 size={15} /></Button>
              </div>
              <p className="mt-1 text-xs text-muted">Mínimo 8 caracteres. Después la puede cambiar desde «Mi perfil».</p>
            </div>
            {error && <p className="text-sm text-red-600">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}><X size={15} /> Cancelar</Button>
              <Button type="submit" disabled={saving}>{saving ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Crear</Button>
            </div>
          </form>
        </Modal>

        <Modal open={!!pwdUser} onClose={() => setPwdUser(null)} title={`Nueva contraseña para @${pwdUser?.username ?? ""}`}>
          <form onSubmit={submitPwd} className="space-y-3">
            <div>
              <Label>Nueva contraseña</Label>
              <div className="flex gap-2">
                <Input type="text" value={newPwd} onChange={(e) => setNewPwd(e.target.value)} required autoComplete="new-password" className="font-mono" />
                <Button type="button" variant="secondary" onClick={() => setNewPwd(generatePassword())} title="Generar otra"><Wand2 size={15} /></Button>
              </div>
            </div>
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
