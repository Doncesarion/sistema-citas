import crypto from 'crypto';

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

// ── Sesiones del panel ──────────────────────────────────────────────────────
// El login ya no entrega sesión a una demo vencida, pero una sesión emitida antes
// del vencimiento dura hasta 24 h. Esto la corta en el servidor en cuanto la
// cuenta queda bloqueada. Superadmin (y su impersonación) nunca se bloquea, para
// poder revisar la información de cuentas dadas de baja.
const _cache = new Map(); // cliente_id → { habilitada, ts }
const CACHE_MS = 60 * 1000;

function _hmacOk(secret, payload, sig) {
  try {
    const exp = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    const a = Buffer.from(String(sig), 'hex'), b = Buffer.from(exp, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch { return false; }
}

function _saValido(token) {
  const secret = process.env.SA_SECRET;
  if (!token || !secret) return false;
  const dot = token.lastIndexOf('.');
  if (dot === -1) return false;
  const payload = token.slice(0, dot);
  return _hmacOk(secret, payload, token.slice(dot + 1)) && Date.now() <= parseInt(payload, 10);
}

export async function sesionDeCuentaBloqueada(req) {
  const token = req.headers['x-session-token'];
  const secret = process.env.SESSION_SECRET;
  if (!token || !secret) return false;
  if (_saValido(req.headers['x-sa-token'])) return false;
  const dot = token.lastIndexOf('.');
  if (dot === -1) return false;
  const payload = token.slice(0, dot);
  if (!_hmacOk(secret, payload, token.slice(dot + 1))) return false; // token inválido: lo rechaza el endpoint
  const [cliente_id, rol, expires] = payload.split(':');
  if (!cliente_id || cliente_id === 'sa' || rol === 'superadmin' || rol === 'bot') return false;
  if (!(Date.now() < parseInt(expires, 10))) return false;
  if (!/^[0-9a-f-]{36}$/i.test(cliente_id)) return false;

  const c = _cache.get(cliente_id);
  if (c && Date.now() - c.ts < CACHE_MS) return !c.habilitada;
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const { habilitada } = await estadoCuenta('https://xztqawulvrtjvtfixofy.supabase.co', { apikey: KEY, Authorization: `Bearer ${KEY}` }, cliente_id);
  _cache.set(cliente_id, { habilitada, ts: Date.now() });
  return !habilitada;
}

export const MSG_CUENTA_BLOQUEADA = 'Tu período de prueba terminó o la cuenta está inactiva. Activa un plan para seguir usando attempo.';
