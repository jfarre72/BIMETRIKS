"use client";

import { useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { Button, Input, Label } from "@/components/ui";
import { createClientProject } from "@/lib/client-actions";

export function FirstClientForm() {
  const [clientName, setClientName] = useState("");
  const [projectName, setProjectName] = useState("Servicio Data & Analytics");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const res = await createClientProject({ clientName, projectName });
    if (!res.ok) {
      setSaving(false);
      return setError(res.error ?? "No se pudo crear el cliente");
    }
    window.location.href = "/";
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <div><Label>Nombre del cliente</Label><Input value={clientName} onChange={(e) => setClientName(e.target.value)} placeholder="Ej.: ACME" autoFocus required /></div>
      <div><Label>Nombre del proyecto</Label><Input value={projectName} onChange={(e) => setProjectName(e.target.value)} /></div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end">
        <Button type="submit" disabled={saving}>{saving ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Crear cliente</Button>
      </div>
    </form>
  );
}
