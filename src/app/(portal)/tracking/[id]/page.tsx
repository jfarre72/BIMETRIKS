import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getRequirement, getRequirementNotes, getAttachments, getCatalogs, getChecklist, getCurrentProfile, getClientName, getRequirementTimeEntries } from "@/lib/queries";
import { isStaffRole } from "@/lib/auth";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardBody } from "@/components/ui";
import { PriorityBadge, TypeBadge, StatusBadge, CreatorBadge, MeetingTag } from "@/components/shared/req-badges";
import { StatusSelect } from "@/components/shared/status-select";
import { Checklist } from "@/components/shared/checklist";
import { AttachmentUploader } from "@/components/shared/attachment-uploader";
import { formatHours, formatDate } from "@/lib/utils";
import { Timeline } from "./timeline";
import { EditRequirementButton } from "./edit-requirement";
import { RequirementHours } from "./requirement-hours";

export const dynamic = "force-dynamic";

/** Pantalla desde la que se abrió la ficha (?from=…), para el «Volver». */
function backTarget(from: string | undefined): { href: string; label: string } {
  if (from === "backlog") return { href: "/backlog", label: "Volver al Backlog" };
  if (from === "sprints") return { href: "/sprints", label: "Volver a Sprints" };
  const sprint = from?.match(/^sprint-([0-9a-f-]{36})$/i);
  if (sprint) return { href: `/sprints/${sprint[1]}`, label: "Volver al Sprint" };
  return { href: "/tracking", label: "Volver a Tracking" };
}

export default async function RequirementDetailPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams: { from?: string };
}) {
  const back = backTarget(searchParams.from);
  const requirement = await getRequirement(params.id);
  if (!requirement) notFound();
  const [notes, attachments, catalogs, checklist, profile, clientName, timeEntries] = await Promise.all([
    getRequirementNotes(params.id),
    getAttachments(params.id),
    getCatalogs(),
    getChecklist(params.id),
    getCurrentProfile(),
    getClientName(),
    getRequirementTimeEntries(params.id),
  ]);
  const canManage = isStaffRole(profile?.role);
  const isAdmin = profile?.role === "ADMIN";
  const isFinal = !!requirement.status?.is_final;

  const meta: [string, React.ReactNode][] = [
    ["Área", requirement.area?.name ?? "—"],
    ["Tipo", requirement.kind === "MEETING" ? <MeetingTag key="t" kind={requirement.kind} /> : requirement.type ? <TypeBadge type={requirement.type} /> : "—"],
    ["Prioridad", <PriorityBadge key="p" priority={requirement.priority} />],
    ["Estado", canManage
      ? <StatusSelect key="s" requirementId={requirement.id} value={requirement.status_id} statuses={catalogs.statuses} sprintId={requirement.sprint?.id ?? null} estimatedHours={Number(requirement.estimated_hours ?? 0)} consumedHours={Number(requirement.consumed_hours ?? 0)} kind={requirement.kind} />
      : <StatusBadge key="s" status={requirement.status} />],
    ["Origen", <CreatorBadge key="o" creator={requirement.creator} clientName={clientName} />],
    ["Creado por", requirement.creator?.full_name || requirement.creator?.username || "—"],
    ["Responsable", requirement.assignee?.name ?? "—"],
    ["Validación", requirement.validator?.name ?? "—"],
    ["Sprint", requirement.sprint?.name ?? "—"],
    ["Módulo", requirement.module ?? "—"],
    ["Dashboard", requirement.dashboard ?? "—"],
    ["Horas estimadas", formatHours(requirement.estimated_hours)],
    ["Horas utilizadas", formatHours(requirement.consumed_hours)],
    ["Creado", formatDate(requirement.created_at)],
    ["Actualizado", formatDate(requirement.updated_at)],
  ];

  return (
    <div>
      <Link href={back.href} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft size={15} /> {back.label}
      </Link>

      <PageHeader
        title={requirement.title}
        subtitle={requirement.code}
        actions={canManage ? <EditRequirementButton catalogs={catalogs} requirement={requirement} /> : undefined}
      />

      {/* Encabezado horizontal con los datos del requerimiento */}
      <Card className="mb-4">
        <CardBody>
          {requirement.description && (
            <p className="mb-4 text-sm leading-relaxed text-muted">{requirement.description}</p>
          )}
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-6">
            {meta.map(([k, v]) => (
              <div key={k}>
                <dt className="text-[11px] uppercase tracking-wide text-muted">{k}</dt>
                <dd className="mt-1 text-sm text-ink">{v}</dd>
              </div>
            ))}
          </dl>
          {requirement.observations && (
            <div className="mt-4 border-t border-line pt-3">
              <p className="text-[11px] uppercase tracking-wide text-muted">Observaciones</p>
              <p className="mt-1 text-sm text-ink">{requirement.observations}</p>
            </div>
          )}
        </CardBody>
      </Card>

      {/* Registro de horas (carga parcial, sólo ADMIN) */}
      <Card className="mb-4">
        <CardBody>
          <RequirementHours
            requirementId={requirement.id}
            estimated={Number(requirement.estimated_hours ?? 0)}
            consumed={Number(requirement.consumed_hours ?? 0)}
            entries={timeEntries}
            statusName={requirement.status?.name}
            canLog={canManage}
            isAdmin={isAdmin}
            currentUserId={profile?.id ?? null}
            isFinal={isFinal}
          />
        </CardBody>
      </Card>

      {/* Checklist (subtareas) */}
      <Card className="mb-4">
        <CardBody>
          <Checklist requirementId={requirement.id} initial={checklist as any} readOnly={!canManage} />
        </CardBody>
      </Card>

      {/* Adjuntos */}
      {canManage && (
        <Card className="mb-4">
          <CardBody>
            <AttachmentUploader requirementId={requirement.id} initial={attachments as any} />
          </CardBody>
        </Card>
      )}

      {/* Timeline / notas debajo, a lo ancho */}
      <Card>
        <CardBody>
          <Timeline requirementId={requirement.id} notes={notes} canManage={canManage} />
        </CardBody>
      </Card>
    </div>
  );
}
