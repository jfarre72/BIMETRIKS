"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Loader2, Clock, Trash2, Pencil, Check, X } from "lucide-react";
import { Button, Input, Label, ProgressBar, EmptyState } from "@/components/ui";
import { logRequirementHours, deleteRequirementTimeEntry, updateRequirementTimeEntry } from "@/lib/actions";
import { formatDate, formatHours, pct } from "@/lib/utils";
import type { RequirementTimeEntry } from "@/lib/types";

/** Registro de horas del requerimiento: se cargan a medida que se trabaja
 *  (fecha, horas, observación) y se suman a las horas utilizadas. */
export function RequirementHours({
  requirementId,
  estimated,
  consumed,
  entries,
  statusName,
  canLog,
  isAdmin,
  currentUserId,
  isFinal,
}: {
  requirementId: string;
  estimated: number;
  consumed: number;
  entries: RequirementTimeEntry[];
  statusName?: string | null;
  /** Staff (ADMIN / CONSULTANT) carga horas. */
  canLog: boolean;
  /** ADMIN edita / borra cualquier registro; el CONSULTANT sólo los suyos. */
  isAdmin: boolean;
  currentUserId: string | null;
  /** Finalizado: las horas quedan como están (sólo lectura). */
  isFinal: boolean;
}) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editable = canLog && !isFinal;
  const canEditEntry = (t: RequirementTimeEntry) => editable && (isAdmin || (!!currentUserId && t.created_by === currentUserId));

  // Edición en línea de un registro.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDate, setEditDate] = useState("");
  const [editHours, setEditHours] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  function startEdit(t: RequirementTimeEntry) {
    setEditingId(t.id);
    setEditDate(t.entry_date);
    setEditHours(String(t.hours));
    setEditDesc(t.description ?? "");
    setEditError(null);
  }
  function cancelEdit() {
    setEditingId(null);
    setEditError(null);
  }
  async function saveEdit() {
    if (!editingId) return;
    setSavingEdit(true);
    setEditError(null);
    const res = await updateRequirementTimeEntry(editingId, requirementId, {
      entry_date: editDate,
      hours: editHours,
      description: editDesc,
    });
    setSavingEdit(false);
    if (!res.ok) return setEditError(res.error ?? "No se pudo guardar");
    setEditingId(null);
    router.refresh();
  }
  const over = estimated > 0 && consumed > estimated;
  const remaining = Math.max(estimated - consumed, 0);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setPending(true);
    setError(null);
    const res = await logRequirementHours(null, new FormData(form));
    setPending(false);
    if (!res.ok) return setError(res.error ?? "No se pudo guardar");
    form.reset();
    setAdding(false);
    router.refresh();
  }

  async function onDelete(id: string) {
    if (!confirm("¿Eliminar este registro de horas?")) return;
    const res = await deleteRequirementTimeEntry(id, requirementId);
    if (!res.ok) return alert(res.error ?? "No se pudo eliminar");
    router.refresh();
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">Registro de horas</h3>
        {editable && !adding && (
          <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
            <Plus size={15} /> Registrar horas
          </Button>
        )}
      </div>

      {/* Resumen: estimado / utilizado */}
      <div className="mb-4 rounded-xl border border-line bg-canvas/60 p-4">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
          <span className="text-muted">Estimado</span>
          <span className="font-semibold tabular text-ink">{formatHours(estimated)}</span>
          <span className="text-muted">/</span>
          <span className="text-muted">Utilizado</span>
          <span className="font-semibold tabular" style={{ color: over ? "#DC2626" : "#1E5EFF" }}>
            {formatHours(consumed)}
          </span>
          {statusName && <span className="text-muted">({statusName})</span>}
          {estimated > 0 && (
            <span className="ml-auto text-xs text-muted">
              {over ? `Excedido en ${formatHours(consumed - estimated)}` : `Restan ${formatHours(remaining)}`} · {pct(consumed, estimated)}%
            </span>
          )}
        </div>
        {estimated > 0 && (
          <ProgressBar className="mt-2" value={pct(consumed, estimated)} color={over ? "#DC2626" : "#1E5EFF"} />
        )}
      </div>

      {adding && (
        <form onSubmit={onSubmit} className="mb-5 rounded-xl border border-line bg-canvas/60 p-4">
          <input type="hidden" name="requirement_id" value={requirementId} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[160px_120px_1fr]">
            <div>
              <Label>Fecha</Label>
              <Input type="date" name="entry_date" defaultValue={new Date().toISOString().slice(0, 10)} required />
            </div>
            <div>
              <Label>Horas</Label>
              <Input type="number" name="hours" step="0.25" min="0.25" placeholder="2" autoFocus required />
            </div>
            <div>
              <Label>Observación</Label>
              <Input name="description" placeholder="Ej: Modelado de tablas / ajustes de visual…" />
            </div>
          </div>
          {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
          <div className="mt-3 flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => { setAdding(false); setError(null); }}>Cancelar</Button>
            <Button type="submit" size="sm" disabled={pending}>
              {pending && <Loader2 size={15} className="animate-spin" />} Guardar
            </Button>
          </div>
        </form>
      )}

      {entries.length === 0 ? (
        <EmptyState
          title="Sin horas registradas"
          description={editable ? "Cargá las horas a medida que trabajás en el requerimiento." : undefined}
          icon={<Clock size={26} />}
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-[11px] uppercase tracking-wide text-muted">
                <th className="px-2 py-2 font-medium">Fecha</th>
                <th className="px-2 py-2 text-right font-medium">Horas</th>
                <th className="px-2 py-2 font-medium">Observación</th>
                <th className="px-2 py-2 font-medium">Cargado por</th>
                {editable && <th className="w-16 px-2 py-2" />}
              </tr>
            </thead>
            <tbody>
              {entries.map((t) =>
                editingId === t.id ? (
                  <tr key={t.id} className="border-b border-line/60 bg-canvas/60 last:border-0">
                    <td className="px-2 py-2">
                      <Input type="date" value={editDate} onChange={(e) => setEditDate(e.target.value)} className="h-9 min-w-[140px]" required />
                    </td>
                    <td className="px-2 py-2">
                      <Input
                        type="number"
                        step="0.25"
                        min="0.25"
                        value={editHours}
                        onChange={(e) => setEditHours(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") saveEdit(); if (e.key === "Escape") cancelEdit(); }}
                        className="h-9 w-24 text-right"
                        autoFocus
                        required
                      />
                    </td>
                    <td className="px-2 py-2" colSpan={2}>
                      <Input
                        value={editDesc}
                        onChange={(e) => setEditDesc(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") saveEdit(); if (e.key === "Escape") cancelEdit(); }}
                        placeholder="Observación"
                        className="h-9"
                      />
                      {editError && <p className="mt-1 text-xs text-red-600">{editError}</p>}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-right">
                      <button
                        onClick={saveEdit}
                        disabled={savingEdit}
                        className="rounded p-1 text-brand hover:bg-brand/10"
                        aria-label="Guardar cambios"
                        title="Guardar"
                      >
                        {savingEdit ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                      </button>
                      <button onClick={cancelEdit} className="rounded p-1 text-muted hover:bg-canvas hover:text-ink" aria-label="Cancelar edición" title="Cancelar">
                        <X size={14} />
                      </button>
                    </td>
                  </tr>
                ) : (
                  <tr key={t.id} className="border-b border-line/60 last:border-0">
                    <td className="whitespace-nowrap px-2 py-2 text-muted">{formatDate(t.entry_date + "T00:00:00")}</td>
                    <td className="px-2 py-2 text-right tabular font-medium text-ink">{formatHours(t.hours)}</td>
                    <td className="px-2 py-2 text-ink">{t.description || "—"}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-muted">{t.creator?.full_name || t.creator?.username || "—"}</td>
                    {editable && (
                      <td className="whitespace-nowrap px-2 py-2 text-right">
                        {canEditEntry(t) && (<>
                        <button
                          onClick={() => startEdit(t)}
                          className="rounded p-1 text-muted hover:bg-canvas hover:text-ink"
                          aria-label="Editar registro"
                          title="Editar"
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          onClick={() => onDelete(t.id)}
                          className="rounded p-1 text-muted hover:bg-red-50 hover:text-red-600"
                          aria-label="Eliminar registro"
                          title="Eliminar"
                        >
                          <Trash2 size={13} />
                        </button>
                        </>)}
                      </td>
                    )}
                  </tr>
                )
              )}
            </tbody>
            <tfoot>
              <tr className="text-sm font-semibold text-ink">
                <td className="px-2 py-2">Total</td>
                <td className="px-2 py-2 text-right tabular">{formatHours(consumed)}</td>
                <td colSpan={editable ? 3 : 2} />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
