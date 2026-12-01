import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentProfile } from "@/lib/queries";
import { signOut } from "@/lib/actions";
import { Logo } from "@/components/brand/logo";
import { Card, CardBody } from "@/components/ui";
import { FirstClientForm } from "./first-client-form";

export const dynamic = "force-dynamic";

/** Usuario sin ningún cliente asignado (p. ej. un ADMIN recién creado). */
export default async function SinClientesPage() {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  const supabase = createClient();
  const { count } = await supabase.from("projects").select("id", { count: "exact", head: true });
  if ((count ?? 0) > 0) redirect("/");

  const isAdmin = profile.role === "ADMIN";
  return (
    <main className="flex min-h-screen items-center justify-center bg-canvas p-4">
      <div className="w-full max-w-md">
        <div className="mb-6 flex justify-center"><Logo /></div>
        <Card>
          <CardBody>
            <h1 className="text-base font-semibold text-ink">
              Hola, {profile.full_name || profile.username}
            </h1>
            {isAdmin ? (
              <>
                <p className="mt-1 mb-4 text-sm text-muted">
                  Todavía no administrás ningún cliente. Creá el primero para empezar; vas a poder sumar
                  usuarios desde Configuración → Usuarios.
                </p>
                <FirstClientForm />
              </>
            ) : (
              <p className="mt-1 text-sm text-muted">
                Tu usuario todavía no tiene clientes asignados. Pedile a tu administrador que te dé acceso.
              </p>
            )}
            <form action={signOut} className="mt-4 text-right">
              <button className="text-sm text-muted hover:text-ink">Cerrar sesión</button>
            </form>
          </CardBody>
        </Card>
      </div>
    </main>
  );
}
