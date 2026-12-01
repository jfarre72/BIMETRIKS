import { createClient } from "@supabase/supabase-js";

/**
 * Cliente con service_role: SALTEA el RLS. Usar SÓLO desde Server Actions,
 * después de validar los permisos del usuario que llama. Nunca en el browser.
 */
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY en el entorno del servidor (Vercel → Settings → Environment Variables).");
  }
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}
