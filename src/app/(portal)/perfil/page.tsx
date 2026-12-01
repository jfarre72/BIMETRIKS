import { redirect } from "next/navigation";
import { getCurrentProfile } from "@/lib/queries";
import { PageHeader } from "@/components/layout/page-header";
import { ProfileForms } from "./profile-forms";

export const dynamic = "force-dynamic";

const ROLE_LABEL: Record<string, string> = {
  ADMIN: "Administrador",
  CONSULTANT: "Consultor",
  CLIENT: "Cliente",
};

export default async function PerfilPage() {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  const roleLabel = profile.is_super_admin ? "Super-admin" : ROLE_LABEL[profile.role] ?? profile.role;
  return (
    <div>
      <PageHeader title="Mi perfil" subtitle={`@${profile.username} · ${roleLabel}`} />
      <ProfileForms fullName={profile.full_name || profile.username} username={profile.username} />
    </div>
  );
}
