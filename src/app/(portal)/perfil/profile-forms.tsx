"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2 } from "lucide-react";
import { Button, Card, CardBody, Input, Label } from "@/components/ui";
import { updateMyProfile, changeMyPassword } from "@/lib/user-actions";

type Status = { ok: boolean; text: string } | null;

export function ProfileForms({ fullName, username }: { fullName: string; username: string }) {
  const router = useRouter();
  const [name, setName] = useState(fullName);
  const [savingName, setSavingName] = useState(false);
  const [nameStatus, setNameStatus] = useState<Status>(null);

  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [savingPwd, setSavingPwd] = useState(false);
  const [pwdStatus, setPwdStatus] = useState<Status>(null);

  async function saveName(e: React.FormEvent) {
    e.preventDefault();
    setSavingName(true); setNameStatus(null);
    const res = await updateMyProfile({ fullName: name });
    setSavingName(false);
    setNameStatus(res.ok ? { ok: true, text: "Nombre actualizado." } : { ok: false, text: res.error ?? "No se pudo guardar" });
    if (res.ok) router.refresh();
  }

  async function savePwd(e: React.FormEvent) {
    e.preventDefault();
    setPwdStatus(null);
    if (next !== confirm) return setPwdStatus({ ok: false, text: "La contraseña nueva y su confirmación no coinciden." });
    setSavingPwd(true);
    const res = await changeMyPassword({ current, next });
    setSavingPwd(false);
    if (!res.ok) return setPwdStatus({ ok: false, text: res.error ?? "No se pudo cambiar la contraseña" });
    setCurrent(""); setNext(""); setConfirm("");
    setPwdStatus({ ok: true, text: "Contraseña actualizada." });
  }

  const msg = (s: Status) => s && <p className={`text-sm ${s.ok ? "text-green-700" : "text-red-600"}`}>{s.text}</p>;

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardBody>
          <h2 className="mb-3 text-sm font-semibold text-ink">Datos</h2>
          <form onSubmit={saveName} className="space-y-3">
            <div>
              <Label>Usuario</Label>
              <Input value={username} disabled />
              <p className="mt-1 text-xs text-muted">Es con lo que ingresás; no se puede cambiar.</p>
            </div>
            <div><Label>Nombre completo</Label><Input value={name} onChange={(e) => setName(e.target.value)} required /></div>
            {msg(nameStatus)}
            <div className="flex justify-end">
              <Button type="submit" disabled={savingName}>{savingName ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Guardar</Button>
            </div>
          </form>
        </CardBody>
      </Card>

      <Card>
        <CardBody>
          <h2 className="mb-3 text-sm font-semibold text-ink">Cambiar contraseña</h2>
          <form onSubmit={savePwd} className="space-y-3">
            <div><Label>Contraseña actual</Label><Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required autoComplete="current-password" /></div>
            <div><Label>Contraseña nueva</Label><Input type="password" value={next} onChange={(e) => setNext(e.target.value)} placeholder="Mínimo 8 caracteres" required autoComplete="new-password" /></div>
            <div><Label>Repetir contraseña nueva</Label><Input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" /></div>
            {msg(pwdStatus)}
            <div className="flex justify-end">
              <Button type="submit" disabled={savingPwd}>{savingPwd ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Cambiar contraseña</Button>
            </div>
          </form>
        </CardBody>
      </Card>
    </div>
  );
}
