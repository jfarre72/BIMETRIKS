/**
 * Crea un usuario de BiMetriks con un rol determinado.
 *
 * Uso:
 *   node scripts/create-user.mjs <username> <password> <ROLE> ["Nombre Completo"] [--cliente "Nombre Cliente"]
 *
 *   ROLE = ADMIN | CONSULTANT | CLIENT
 *
 * Ejemplo (usuario del cliente NAIKA):
 *   node scripts/create-user.mjs naika Clave2026 CLIENT "Usuario NAIKA" --cliente "NAIKA"
 *
 * Requiere en el entorno:
 *   NEXT_PUBLIC_SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY            (service role, NUNCA en el cliente)
 *   NEXT_PUBLIC_INTERNAL_EMAIL_DOMAIN    (opcional, default bimetriks.local)
 *
 * --cliente (por nombre, sin distinguir mayúsculas):
 *   - CLIENT: el perfil queda ligado a ese cliente; sólo verá ése. Si hay un
 *     único cliente cargado, es opcional.
 *   - ADMIN / CONSULTANT: queda con acceso (miembro) a ese cliente. Se puede
 *     repetir --cliente para varios. Sin --cliente no ve ningún cliente
 *     (después se le da acceso desde Configuración → Usuarios).
 *
 * Desde el portal (Configuración → Usuarios) un ADMIN puede hacer lo mismo
 * sin usar la terminal.
 */
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const domain = process.env.NEXT_PUBLIC_INTERNAL_EMAIL_DOMAIN ?? "bimetriks.local";

const argv = process.argv.slice(2);
const clientArgs = [];
for (let i = argv.indexOf("--cliente"); i >= 0; i = argv.indexOf("--cliente")) {
  if (argv[i + 1]) clientArgs.push(argv[i + 1]);
  argv.splice(i, 2);
}
const clientArg = clientArgs[0] ?? null;
const [username, password, roleArg, ...nameParts] = argv;
const role = (roleArg ?? "").toUpperCase();
const fullName = nameParts.join(" ") || username;

const VALID_ROLES = ["ADMIN", "CONSULTANT", "CLIENT"];

if (!url || !serviceKey) {
  console.error("Faltan NEXT_PUBLIC_SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY en el entorno.");
  process.exit(1);
}
if (!username || !password || !VALID_ROLES.includes(role)) {
  console.error('Uso: node scripts/create-user.mjs <username> <password> <ADMIN|CONSULTANT|CLIENT> ["Nombre"] [--cliente "Cliente"]');
  process.exit(1);
}

const email = `${username.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "")}@${domain}`;
const supabase = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });

const { data: allClients } = await supabase.from("clients").select("id,name").order("created_at", { ascending: true });
const all = allClients ?? [];
const findClient = (name) => all.find((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase()) ?? null;

// Staff: clientes a los que tendrá acceso (client_members).
const memberClients = [];
if (role !== "CLIENT") {
  for (const name of clientArgs) {
    const c = findClient(name);
    if (!c) {
      console.error(`No existe el cliente "${name}". Clientes cargados: ${all.map((x) => x.name).join(", ") || "(ninguno)"}`);
      process.exit(1);
    }
    memberClients.push(c);
  }
}

// Para CLIENT, ligamos el perfil al cliente indicado con --cliente.
let clientId = null;
if (role === "CLIENT") {
  let client = null;
  if (clientArg) {
    client = findClient(clientArg);
    if (!client) {
      console.error(`No existe el cliente "${clientArg}". Clientes cargados: ${all.map((c) => c.name).join(", ") || "(ninguno)"}`);
      process.exit(1);
    }
  } else if (all.length === 1) {
    client = all[0];
  } else {
    console.error(`Indicá el cliente con --cliente "Nombre". Clientes cargados: ${all.map((c) => c.name).join(", ") || "(ninguno)"}`);
    process.exit(1);
  }
  clientId = client.id;
  console.log(`→ Ligando el perfil al cliente "${client.name}".`);
}

const { data, error } = await supabase.auth.admin.createUser({
  email,
  password,
  email_confirm: true,
  user_metadata: { username, full_name: fullName },
});

if (error) {
  console.error("Error creando usuario:", error.message);
  process.exit(1);
}

const userId = data.user.id;
const { error: profileError } = await supabase.from("profiles").upsert({
  id: userId,
  username,
  full_name: fullName,
  role,
  client_id: clientId,
});

if (profileError) {
  console.error("Usuario creado pero falló el perfil:", profileError.message);
  process.exit(1);
}

if (memberClients.length) {
  const { error: memberError } = await supabase
    .from("client_members")
    .insert(memberClients.map((c) => ({ client_id: c.id, user_id: userId })));
  if (memberError) {
    console.error("Usuario creado pero falló la asignación de clientes:", memberError.message);
    process.exit(1);
  }
  console.log(`→ Acceso a: ${memberClients.map((c) => c.name).join(", ")}.`);
}

console.log(`✓ Usuario "${username}" creado con rol ${role} (email interno ${email}).`);
