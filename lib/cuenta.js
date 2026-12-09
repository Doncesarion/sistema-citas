// Estado de la cuenta de un negocio: decide si puede recibir reservas, mostrar
// horarios o responder con el bot. Lo usan crear-cita, slots, bot-chat y ai-chat.
//
// Una cuenta NO está habilitada si:
//  - activo === false (baja manual o bloqueo por superadmin), o
//  - es prueba gratuita (plan 'demo') con fecha_expiracion ya pasada.
// Misma regla que usa api/login.js para bloquear el panel, así el panel y la
// agenda pública quedan siempre alineados.

export function hoyISO() {
  return new Date().toISOString().split('T')[0];
}

export function cuentaBloqueada(cli) {
  if (!cli) return true;
  if (cli.activo === false) return true;
  if (cli.plan === 'demo' && cli.fecha_expiracion && cli.fecha_expiracion < hoyISO()) return true;
  return false;
}

// Devuelve { habilitada, cliente }. Si Supabase no responde se deja pasar
// (habilitada: true) para no botar la agenda de todos los clientes por una
// caída momentánea; si el cliente no existe, se bloquea.
export async function estadoCuenta(supabaseUrl, sh, cliente_id) {
  try {
    const r = await fetch(
      `${supabaseUrl}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cliente_id)}&select=id,activo,plan,fecha_expiracion&limit=1`,
      { headers: sh }
    );
    if (!r.ok) {
      console.error('estadoCuenta: supabase', r.status);
      return { habilitada: true, cliente: null };
    }
    const [cli] = await r.json();
    return { habilitada: !cuentaBloqueada(cli), cliente: cli || null };
  } catch (e) {
    console.error('estadoCuenta: exception', e.message);
    return { habilitada: true, cliente: null };
  }
}

export const MSG_AGENDA_NO_DISPONIBLE = 'La agenda online de este profesional no está disponible. Por favor contáctalo directamente.';
