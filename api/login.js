import crypto from 'crypto';
import { promisify } from 'util';
import { firmarTokenPago } from '../lib/trial.js';

const scryptAsync = promisify(crypto.scrypt);

// Rate limiting persistente con Upstash Redis (fallback a Map en memoria)
const _loginFallback = new Map();
const registroRateLimit = new Map();
async function isRateLimited(ip) {
  const MAX = 10;
  const WINDOW_S = 15 * 60;

  const url   = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  if (url && token) {
    try {
      const bucket = Math.floor(Date.now() / (WINDOW_S * 1000));
      const key = `rl:login:${ip}:${bucket}`;
      const r = await fetch(`${url}/pipeline`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify([['INCR', key], ['EXPIRE', key, WINDOW_S * 2]])
      });
      const data = await r.json();
      const count = data[0]?.result;
      if (typeof count === 'number') return count > MAX;
    } catch {}
  }

  // Fallback en memoria si Upstash no está disponible
  const now = Date.now();
  const entry = _loginFallback.get(ip);
  if (!entry || now > entry.resetAt) {
    _loginFallback.set(ip, { count: 1, resetAt: now + WINDOW_S * 1000 });
    return false;
  }
  if (entry.count >= MAX) return true;
  entry.count++;
  return false;
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await scryptAsync(password, salt, 64);
  return `scrypt$${salt}$${hash.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  if (!stored) return { ok: false, upgrade: false, first: false };

  // First-login password: prefix 'first$scrypt$...'
  if (stored.startsWith('first$')) {
    const inner = stored.slice(6);
    const parts = inner.split('$');
    if (parts.length === 3 && parts[0] === 'scrypt') {
      const [, salt, hashHex] = parts;
      const hash = await scryptAsync(password, salt, 64);
      const storedBuf = Buffer.from(hashHex, 'hex');
      if (hash.length !== storedBuf.length) return { ok: false, upgrade: false, first: false };
      const ok = crypto.timingSafeEqual(hash, storedBuf);
      return { ok, upgrade: false, first: ok };
    }
  }

  if (!stored.startsWith('scrypt$')) {
    // Password legacy en texto plano — comparar con timing-safe
    let match = false;
    try {
      match = crypto.timingSafeEqual(Buffer.from(stored), Buffer.from(password));
    } catch { match = false; }
    return { ok: match, upgrade: match, first: false };
  }
  const parts = stored.split('$');
  if (parts.length !== 3) return { ok: false, upgrade: false, first: false };
  const [, salt, hashHex] = parts;
  const hash = await scryptAsync(password, salt, 64);
  const storedBuf = Buffer.from(hashHex, 'hex');
  if (hash.length !== storedBuf.length) return { ok: false, upgrade: false, first: false };
  const ok = crypto.timingSafeEqual(hash, storedBuf);
  return { ok, upgrade: false, first: false };
}

const BASE_URL = (process.env.BASE_URL || 'https://app.attempo.cl').trim().replace(/\/$/, '');
const TOKEN_RE  = /^[a-f0-9]{64}$/;
const OAUTH_REDIRECT = 'https://app.attempo.cl/api/oauth-login';

// ── Aviso interno: nueva demo activada ─────────────────────────────────────
// Llega al equipo para contactar a la persona y darle la asesoría de configuración.
const DEMO_ALERT_TO = (process.env.DEMO_ALERT_EMAIL || 'cesarsalinasmunoz@gmail.com')
  .split(',').map(s => s.trim()).filter(Boolean);
/** Normaliza teléfono a formato internacional. Chile: 9XXXXXXXX → +569XXXXXXXX. null si no es válido. */
export function normalizarTelefono(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 9 && d.startsWith('9')) return `+56${d}`;          // celular Chile sin código
  if (d.length === 11 && d.startsWith('569')) return `+${d}`;         // 569XXXXXXXX
  if (d.length === 8) return `+569${d}`;                               // 8 dígitos sin el 9 inicial
  if (d.length >= 8 && d.length <= 15) return `+${d}`;                 // otro país
  return null;
}
const _esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Segundo aviso: la demo registrada con Google/Microsoft ingresó su teléfono */
export async function notificarTelefonoDemo({ nombre, negocio, email, telefono }) {
  if (!process.env.RESEND_API_KEY) return;
  const primerNombre = String(nombre || '').trim().split(' ')[0] || '';
  const msg = `Hola ${primerNombre}, soy César de attempo. Vi que activaste tu prueba gratis y me gustaría ayudarte a dejar tu agenda lista (horarios, servicios, recordatorios por WhatsApp y tu link de reservas). ¿Te acomoda una videollamada corta de 15 minutos?`;
  const wa = `https://wa.me/${telefono.replace(/\D/g, '')}?text=${encodeURIComponent(msg)}`;
  const html = `<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:28px 24px;background:#fff;border:1px solid #ede9fe;border-radius:14px">
  <p style="margin:0;color:#6C5CE4;font-size:12px;text-transform:uppercase;letter-spacing:.06em">Teléfono recibido</p>
  <h2 style="margin:4px 0 14px;color:#1e1b3a;font-size:19px">${_esc(negocio)}</h2>
  <p style="margin:0 0 6px;color:#4b5563;font-size:14px"><strong>${_esc(nombre)}</strong> · <a href="mailto:${_esc(email)}" style="color:#6C5CE4">${_esc(email)}</a></p>
  <p style="margin:0 0 18px;color:#4b5563;font-size:14px">📞 <a href="tel:${_esc(telefono)}" style="color:#6C5CE4">${_esc(telefono)}</a></p>
  <a href="${wa}" style="display:inline-block;background:#25D366;color:#fff;text-decoration:none;padding:11px 20px;border-radius:8px;font-size:14px;font-weight:600">WhatsApp para la asesoría →</a>
</div>`;
  try {
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'attempo <contacto@attempo.cl>', to: DEMO_ALERT_TO, reply_to: email,
        subject: `📞 Teléfono de demo: ${String(negocio || '').slice(0, 60)} — ${telefono}`, html,
      }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (e) { console.error('[demo-tel] error:', e.message); }
}

function _verificarSesion(token) {
  const secret = process.env.SESSION_SECRET;
  if (!token || !secret) return null;
  const dot = token.lastIndexOf('.');
  if (dot === -1) return null;
  const payload = token.slice(0, dot), sig = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  try { if (!crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'))) return null; } catch { return null; }
  const [cliente_id, rol, expires] = payload.split(':');
  if (!cliente_id || Date.now() > parseInt(expires)) return null;
  return { cliente_id, rol };
}

export async function notificarNuevaDemo({ nombre, negocio, email, telefono, rubro, metodo, slug, fechaExpiracion }) {
  if (!process.env.RESEND_API_KEY) return;
  const primerNombre = String(nombre || '').trim().split(' ')[0] || '';
  const fechaHora = new Date().toLocaleString('es-CL', { timeZone: 'America/Santiago', dateStyle: 'full', timeStyle: 'short' });
  const expira = fechaExpiracion
    ? new Date(fechaExpiracion + 'T12:00:00').toLocaleDateString('es-CL', { day: 'numeric', month: 'long', year: 'numeric' })
    : '—';
  const asunto = `Asesoría para configurar tu agenda en attempo`;
  const cuerpo = `Hola ${primerNombre}, soy César de attempo. Vi que activaste tu prueba gratis y me gustaría ayudarte a dejar tu agenda lista (horarios, servicios, recordatorios por WhatsApp y tu link de reservas). ¿Te acomoda una videollamada corta de 15 minutos? Dime qué día y hora te sirve.`;
  const mailto = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(asunto)}&body=${encodeURIComponent(cuerpo)}`;
  const waUrl = telefono ? `https://wa.me/${telefono.replace(/\D/g, '')}?text=${encodeURIComponent(cuerpo)}` : null;
  const fila = (k, v) => `<tr><td style="padding:9px 0;color:#9ca3af;font-size:13px;width:130px;vertical-align:top">${k}</td><td style="padding:9px 0;color:#1e1b3a;font-size:14px">${v}</td></tr>`;

  const html = `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#f5f3ff;font-family:Inter,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f3ff;padding:32px 16px"><tr><td align="center">
<table width="540" cellpadding="0" cellspacing="0" style="max-width:540px;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #ede9fe">
  <tr><td style="background:#6C5CE4;padding:18px 28px">
    <p style="margin:0;color:#fff;font-size:12px;letter-spacing:.06em;text-transform:uppercase;opacity:.85">Nueva demo activada</p>
    <h1 style="margin:4px 0 0;color:#fff;font-size:20px">${_esc(negocio)}</h1>
  </td></tr>
  <tr><td style="padding:22px 28px 6px">
    <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
      ${fila('Nombre', `<strong>${_esc(nombre)}</strong>`)}
      ${fila('Email', `<a href="mailto:${_esc(email)}" style="color:#6C5CE4">${_esc(email)}</a>`)}
      ${fila('Teléfono', telefono
        ? `<a href="tel:${_esc(telefono)}" style="color:#6C5CE4">${_esc(telefono)}</a>`
        : '<span style="color:#9ca3af">Pendiente — se le pide al entrar al panel. Te llegará otro aviso cuando lo ingrese.</span>')}
      ${fila('Rubro', _esc(rubro || 'No indicado'))}
      ${fila('Registro', `${_esc(metodo)} · ${_esc(fechaHora)}`)}
      ${fila('Prueba hasta', _esc(expira))}
      ${slug ? fila('Link reservas', `<a href="${BASE_URL}/reservar/${_esc(slug)}" style="color:#6C5CE4">app.attempo.cl/reservar/${_esc(slug)}</a>`) : ''}
    </table>
  </td></tr>
  <tr><td style="padding:14px 28px 4px">
    <p style="margin:0 0 10px;color:#4b5563;font-size:13px;line-height:1.6"><strong>Checklist de asesoría:</strong> horarios de atención · servicios y duración · conectar WhatsApp · recordatorios · compartir link de reservas · medios de pago.</p>
  </td></tr>
  <tr><td style="padding:12px 28px 26px">
    ${waUrl ? `<a href="${waUrl}" style="display:inline-block;background:#25D366;color:#fff;text-decoration:none;padding:11px 20px;border-radius:8px;font-size:14px;font-weight:600;margin:0 8px 8px 0">WhatsApp →</a>` : ''}
    <a href="${mailto}" style="display:inline-block;background:#6C5CE4;color:#fff;text-decoration:none;padding:11px 20px;border-radius:8px;font-size:14px;font-weight:600;margin:0 8px 8px 0">Escribirle para la asesoría →</a>
    <a href="${BASE_URL}/superadmin.html" style="display:inline-block;border:1px solid #ddd6fe;color:#6C5CE4;text-decoration:none;padding:10px 18px;border-radius:8px;font-size:14px;font-weight:500">Ver en superadmin</a>
  </td></tr>
</table>
</td></tr></table></body></html>`;

  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'attempo <contacto@attempo.cl>',
        to: DEMO_ALERT_TO,
        reply_to: email,
        subject: `🆕 Nueva demo: ${String(negocio || '').slice(0, 60)} — ${String(nombre || '').slice(0, 40)}`,
        html,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) console.error('[demo-alert] resend:', r.status, await r.text().catch(() => ''));
  } catch (e) {
    console.error('[demo-alert] error:', e.message);
  }
}

function _oauthOkPage(d) {
  const j = JSON.stringify(d).replace(/</g,'\\u003c');
  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><title>Iniciando…</title><style>body{margin:0;background:#f5f3ff;display:flex;align-items:center;justify-content:center;min-height:100vh;font-family:sans-serif}p{color:#6C5CE4;font-size:14px}</style></head><body><p>Iniciando sesión…</p><script>(function(){var d=${j};try{localStorage.setItem('attempo_session_token',d.session_token);localStorage.setItem('attempo_user',JSON.stringify({nombre:d.nombre,rol:d.rol,cliente_id:d.cliente_id,plan:d.plan||'demo',fecha_expiracion:d.fecha_expiracion||null,tipo_plan:d.tipo_plan||null,ts:Date.now()}));if(d.pedir_telefono){localStorage.setItem('attempo_pedir_tel',String(d.cliente_id))}else{localStorage.removeItem('attempo_pedir_tel')}}catch(e){}window.location.replace('/admin');})()\n<\/script></body></html>`;
}

function _oauthErrPage(msg, to) {
  const dest = (to==='/login'||to==='/registro') ? `${to}?oauth_error=${encodeURIComponent(msg)}` : to;
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body><script>window.location.replace(${JSON.stringify(dest)});<\/script></body></html>`;
}

export default async function handler(req, res) {
  const SUPABASE_URL = 'https://xztqawulvrtjvtfixofy.supabase.co';
  const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh = { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` };

  // — GET: OAuth flow (provider=google|microsoft) o validar token reset —
  if (req.method === 'GET') {
    const { token, code, state, error: oauthError, provider } = req.query;

    // ── OAuth: si llega con provider, code o state → flujo OAuth ──────────
    if (provider || code || oauthError) {
      const SESSION_SECRET = process.env.SESSION_SECRET;
      const shJ = { ...sh, 'Content-Type': 'application/json' };

      // Iniciar flujo → redirigir al proveedor
      if (!code && !oauthError) {
        const prov = provider || 'google';
        const csrf = crypto.randomBytes(16).toString('hex');
        const stateB = Buffer.from(JSON.stringify({ provider: prov, csrf })).toString('base64url');
        res.setHeader('Set-Cookie', `oauth_st=${csrf}; HttpOnly; SameSite=Lax; Path=/api/oauth-login; Max-Age=600`);
        if (prov === 'google') {
          const id = process.env.GOOGLE_LOGIN_CLIENT_ID;
          if (!id) return res.status(503).send('Google Sign-In no configurado.');
          return res.redirect(302, 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
            client_id: id, redirect_uri: OAUTH_REDIRECT, response_type: 'code',
            scope: 'openid email profile', state: stateB, access_type: 'online',
          }));
        }
        if (prov === 'microsoft') {
          const id = process.env.MICROSOFT_CLIENT_ID;
          if (!id) return res.status(503).send('Microsoft Sign-In no configurado.');
          return res.redirect(302, 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?' + new URLSearchParams({
            client_id: id, redirect_uri: OAUTH_REDIRECT, response_type: 'code',
            scope: 'openid email profile', state: stateB,
          }));
        }
        return res.status(400).send('Proveedor no soportado');
      }

      // Error desde el proveedor
      if (oauthError) {
        res.setHeader('Content-Type', 'text/html');
        return res.send(_oauthErrPage('acceso_cancelado', '/login'));
      }

      // Callback con code
      let stateObj;
      try { stateObj = JSON.parse(Buffer.from(state, 'base64url').toString()); }
      catch { res.setHeader('Content-Type', 'text/html'); return res.send(_oauthErrPage('state_invalido', '/login')); }

      const rawCookie = req.headers.cookie?.split(';').find(c => c.trim().startsWith('oauth_st='));
      const cookieCsrf = rawCookie ? rawCookie.split('=')[1]?.trim() : '';
      if (!cookieCsrf || cookieCsrf !== stateObj.csrf) {
        res.setHeader('Content-Type', 'text/html');
        return res.send(_oauthErrPage('csrf_invalido', '/login'));
      }
      res.setHeader('Set-Cookie', 'oauth_st=; HttpOnly; SameSite=Lax; Path=/api/oauth-login; Max-Age=0');

      const prov = stateObj.provider;
      let email, nombre;
      try {
        if (prov === 'google') {
          const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ code, client_id: process.env.GOOGLE_LOGIN_CLIENT_ID,
              client_secret: process.env.GOOGLE_LOGIN_CLIENT_SECRET, redirect_uri: OAUTH_REDIRECT, grant_type: 'authorization_code' })
          });
          const tokens = await tokenRes.json();
          if (!tokenRes.ok || !tokens.access_token) throw new Error('google token error');
          const info = await (await fetch('https://www.googleapis.com/oauth2/v2/userinfo', { headers: { Authorization: `Bearer ${tokens.access_token}` } })).json();
          email = info.email; nombre = info.name;
        }
        if (prov === 'microsoft') {
          const tokenRes = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
            method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ code, client_id: process.env.MICROSOFT_CLIENT_ID,
              client_secret: process.env.MICROSOFT_CLIENT_SECRET, redirect_uri: OAUTH_REDIRECT,
              grant_type: 'authorization_code', scope: 'openid email profile' })
          });
          const tokens = await tokenRes.json();
          if (!tokenRes.ok || !tokens.access_token) throw new Error('microsoft token error');
          const info = await (await fetch('https://graph.microsoft.com/v1.0/me', { headers: { Authorization: `Bearer ${tokens.access_token}` } })).json();
          email = info.mail || info.userPrincipalName; nombre = info.displayName;
        }
      } catch(e) {
        console.error('oauth error:', e.message);
        res.setHeader('Content-Type', 'text/html');
        return res.send(_oauthErrPage('error_proveedor', '/login'));
      }

      if (!email) { res.setHeader('Content-Type', 'text/html'); return res.send(_oauthErrPage('sin_email', '/login')); }
      const emailNorm = email.trim().toLowerCase();

      const rUser = await fetch(`${SUPABASE_URL}/rest/v1/usuarios?email=eq.${encodeURIComponent(emailNorm)}&select=id,email,nombre,rol,cliente_id&limit=1`, { headers: sh });
      const users = await rUser.json();
      let user = Array.isArray(users) && users.length ? users[0] : null;
      let cliente_id = user?.cliente_id;

      if (!user || !cliente_id) {
        const primerNombre = (nombre || emailNorm.split('@')[0]).split(' ')[0];
        const slugBase = (nombre || emailNorm.split('@')[0]).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
        const slug = `${slugBase || 'negocio'}-${Math.floor(1000 + Math.random() * 9000)}`;
        const today = new Date().toISOString().split('T')[0];
        const expDate = new Date(); expDate.setDate(expDate.getDate() + 14);
        const rCli = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema`, {
          method: 'POST', headers: { ...shJ, Prefer: 'return=representation' },
          body: JSON.stringify({ nombre_negocio: `Consulta de ${primerNombre}`, email: emailNorm,
            contacto_nombre: nombre || primerNombre, plan: 'demo', fecha_inicio: today,
            fecha_expiracion: expDate.toISOString().split('T')[0], password_hash: '', activo: true, booking_slug: slug, rubro: null })
        });
        if (!rCli.ok) { res.setHeader('Content-Type','text/html'); return res.send(_oauthErrPage('error_crear_cuenta','/registro')); }
        const cli = await rCli.json(); cliente_id = (Array.isArray(cli) ? cli[0] : cli)?.id;
        if (!cliente_id) { res.setHeader('Content-Type','text/html'); return res.send(_oauthErrPage('error_crear_cuenta','/registro')); }
        const rUsr = await fetch(`${SUPABASE_URL}/rest/v1/usuarios`, {
          method: 'POST', headers: { ...shJ, Prefer: 'return=representation' },
          body: JSON.stringify({ username: emailNorm, email: emailNorm, nombre: nombre || primerNombre, password: `oauth:${prov}`, rol: 'admin', cliente_id })
        });
        if (!rUsr.ok) {
          await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}`, { method: 'DELETE', headers: sh });
          res.setHeader('Content-Type','text/html'); return res.send(_oauthErrPage('error_crear_usuario','/registro'));
        }
        user = await rUsr.json(); user = Array.isArray(user) ? user[0] : user; user.rol = user?.rol || 'admin';
        await notificarNuevaDemo({
          nombre: nombre || primerNombre, negocio: `Consulta de ${primerNombre}`, email: emailNorm, rubro: null,
          metodo: prov === 'microsoft' ? 'Cuenta Microsoft' : 'Cuenta Google', slug,
          fechaExpiracion: expDate.toISOString().split('T')[0],
        });
      }

      let plan = null, fecha_expiracion = null, tipo_plan = null, pedir_telefono = false;
      try {
        const [cli] = await (await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}&select=plan,fecha_expiracion,tipo_plan,contacto_tel&limit=1`, { headers: sh })).json();
        plan = cli?.plan || null; fecha_expiracion = cli?.fecha_expiracion || null; tipo_plan = cli?.tipo_plan || null;
        // Demos creadas con Google/Microsoft no tienen teléfono: se pide al entrar al panel
        pedir_telefono = plan === 'demo' && !String(cli?.contacto_tel || '').trim();
      } catch(_) {}

      if (plan === 'demo' && fecha_expiracion && fecha_expiracion < new Date().toISOString().split('T')[0]) {
        const _pt = firmarTokenPago(cliente_id);
        res.setHeader('Content-Type','text/html'); return res.send(_oauthErrPage('trial_expirado', _pt ? `/trial-expirada#t=${_pt}` : '/trial-expirada'));
      }

      const expires = Date.now() + 24 * 60 * 60 * 1000;
      const payload = `${cliente_id}:${user.rol || 'admin'}:${expires}`;
      const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
      const session_token = `${payload}.${sig}`;

      res.setHeader('Content-Type','text/html');
      return res.send(_oauthOkPage({ session_token, nombre: user.nombre || nombre, rol: user.rol || 'admin', cliente_id, plan, fecha_expiracion, tipo_plan, pedir_telefono }));
    }

    // — Validar token de recuperación de contraseña —
    if (!token || !TOKEN_RE.test(token)) return res.status(400).json({ error: 'Token inválido' });
    const r = await fetch(`${SUPABASE_URL}/rest/v1/password_resets?token=eq.${token}&used=eq.false&select=expires_at`, { headers: sh });
    const rows = await r.json();
    if (!rows.length) return res.status(400).json({ error: 'Token inválido o ya usado' });
    if (new Date(rows[0].expires_at) < new Date()) return res.status(400).json({ error: 'El enlace ha expirado' });
    return res.status(200).json({ ok: true });
  }

  if (req.method !== 'POST') return res.status(405).end();

  const ip = (req.headers['x-forwarded-for'] || 'unknown').split(',')[0].trim();
  if (await isRateLimited(ip)) {
    return res.status(429).json({ error: 'Demasiados intentos. Espera 15 minutos.' });
  }

  // — POST { email } → solicitar recuperación de contraseña —
  if (req.body?.email && !req.body.password && !req.body.action && !req.body.usuario && !req.body.token) {
    const { email } = req.body;
    try {
      const userCheck = await fetch(`${SUPABASE_URL}/rest/v1/usuarios?email=eq.${encodeURIComponent(email)}&select=email`, { headers: sh });
      const users = await userCheck.json();
      if (!users.length) return res.status(200).json({ ok: true });

      const resetToken = crypto.randomBytes(32).toString('hex');
      const expiresAt  = new Date(Date.now() + 60 * 60 * 1000).toISOString();

      // Invalidar tokens anteriores del mismo email
      await fetch(`${SUPABASE_URL}/rest/v1/password_resets?email=eq.${encodeURIComponent(email)}&used=eq.false`, {
        method: 'PATCH',
        headers: { ...sh, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ used: true }),
      }).catch(() => {});

      await fetch(`${SUPABASE_URL}/rest/v1/password_resets`, {
        method: 'POST',
        headers: { ...sh, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ email, token: resetToken, expires_at: expiresAt })
      });

      const resetLink = `${BASE_URL}/reset-password?token=${resetToken}`;
      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: 'Attempo <contacto@attempo.cl>',
          to: [email],
          subject: 'Recuperación de contraseña — Attempo',
          html: `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#1a1a2e">
            <img src="${BASE_URL}/logo_attempo.png" width="48" style="border-radius:12px;margin-bottom:20px" alt="Attempo">
            <h2 style="margin:0 0 8px;font-size:20px;font-weight:700">Recuperación de contraseña</h2>
            <p style="margin:0 0 20px;color:#555;font-size:14px">Recibimos una solicitud para restablecer la contraseña de tu cuenta en Attempo.<br>Si no fuiste tú, puedes ignorar este mensaje.</p>
            <a href="${resetLink}" style="display:inline-block;background:#6C5CE4;color:#fff;text-decoration:none;padding:12px 28px;border-radius:10px;font-size:15px;font-weight:600;margin-bottom:20px">Restablecer contraseña</a>
            <p style="margin:0 0 8px;color:#888;font-size:12px">Este enlace es válido por <strong>1 hora</strong>.</p>
            <p style="margin:0 0 20px;color:#888;font-size:12px">O copia: <span style="color:#6C5CE4">${resetLink}</span></p>
            <hr style="border:none;border-top:1px solid #eee;margin:24px 0">
            <p style="margin:0;font-size:12px;color:#999">Attempo · Todo a tu tiempo · <a href="https://attempo.cl" style="color:#999">attempo.cl</a></p>
          </div>`
        })
      });
      return res.status(200).json({ ok: true });
    } catch (err) {
      console.error('reset-password request error:', err.message);
      return res.status(500).json({ error: 'Error interno' });
    }
  }

  // — POST { token, password } → aplicar nueva contraseña —
  if (req.body?.token && req.body?.password && !req.body.action && !req.body.usuario) {
    const { token, password } = req.body;
    if (!TOKEN_RE.test(token)) return res.status(400).json({ error: 'Token inválido' });
    if (password.length < 8) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres' });

    const check = await fetch(`${SUPABASE_URL}/rest/v1/password_resets?token=eq.${token}&used=eq.false&select=email,expires_at`, { headers: sh });
    const rows  = await check.json();
    if (!rows.length) return res.status(400).json({ error: 'Token inválido o ya usado' });
    if (new Date(rows[0].expires_at) < new Date()) return res.status(400).json({ error: 'El enlace ha expirado' });

    const hashedPassword = await hashPassword(password);
    const update = await fetch(`${SUPABASE_URL}/rest/v1/usuarios?email=eq.${encodeURIComponent(rows[0].email)}`, {
      method: 'PATCH',
      headers: { ...sh, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ password: hashedPassword })
    });
    if (!update.ok) return res.status(500).json({ error: 'Error al actualizar contraseña' });

    await fetch(`${SUPABASE_URL}/rest/v1/password_resets?token=eq.${token}`, {
      method: 'PATCH',
      headers: { ...sh, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ used: true })
    });
    return res.status(200).json({ ok: true });
  }

  // — Guardar teléfono (demo registrada con Google/Microsoft) —
  if (req.body?.action === 'guardar_telefono') {
    const ses = _verificarSesion(req.body.session_token || (req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
    if (!ses) return res.status(401).json({ error: 'Sesión inválida, vuelve a iniciar sesión' });
    const telefono = normalizarTelefono(req.body.telefono);
    if (!telefono) return res.status(400).json({ error: 'Ingresa un teléfono válido (ej: +56 9 1234 5678)' });
    const shJ = { ...sh, 'Content-Type': 'application/json' };
    const rCli = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(ses.cliente_id)}&select=nombre_negocio,contacto_nombre,email,contacto_tel&limit=1`, { headers: sh });
    const [cli] = await rCli.json().catch(() => []);
    if (!cli) return res.status(404).json({ error: 'Cuenta no encontrada' });
    const rUp = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(ses.cliente_id)}`, {
      method: 'PATCH', headers: { ...shJ, Prefer: 'return=minimal' }, body: JSON.stringify({ contacto_tel: telefono }),
    });
    if (!rUp.ok) return res.status(500).json({ error: 'No se pudo guardar el teléfono' });
    if (!String(cli.contacto_tel || '').trim()) {
      await notificarTelefonoDemo({ nombre: cli.contacto_nombre, negocio: cli.nombre_negocio, email: cli.email, telefono });
    }
    return res.status(200).json({ ok: true, telefono });
  }

  // — Verificar OTP de MFA —
  if (req.body?.action === 'verify_mfa') {
    const { mfa_token, otp } = req.body;
    if (!mfa_token || !otp) return res.status(400).json({ error: 'Datos incompletos' });
    const SECRET = process.env.SESSION_SECRET;
    if (!SECRET) return res.status(500).json({ error: 'Servidor no configurado' });
    const dot = mfa_token.lastIndexOf('.');
    if (dot === -1) return res.status(401).json({ error: 'Token inválido' });
    const mfaPayload = mfa_token.slice(0, dot);
    const mfaSig    = mfa_token.slice(dot + 1);
    const expected  = crypto.createHmac('sha256', SECRET).update(mfaPayload).digest('hex');
    try {
      const sigBuf = Buffer.from(mfaSig, 'hex');
      const expBuf = Buffer.from(expected, 'hex');
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        return res.status(401).json({ error: 'Token inválido' });
      }
    } catch { return res.status(401).json({ error: 'Token inválido' }); }
    const parts = mfaPayload.split(':');
    if (parts.length !== 3) return res.status(401).json({ error: 'Token inválido' });
    const [userId, storedOtpHmac, expStr] = parts;
    if (Date.now() > parseInt(expStr)) return res.status(401).json({ error: 'Código expirado' });
    const submittedHmac = crypto.createHmac('sha256', SECRET).update(String(otp)).digest('hex');
    try {
      const sBuf = Buffer.from(submittedHmac, 'hex');
      const tBuf = Buffer.from(storedOtpHmac, 'hex');
      if (sBuf.length !== tBuf.length || !crypto.timingSafeEqual(sBuf, tBuf)) {
        return res.status(401).json({ error: 'Código incorrecto' });
      }
    } catch { return res.status(401).json({ error: 'Código incorrecto' }); }
    const r2 = await fetch(
      `${SUPABASE_URL}/rest/v1/usuarios?id=eq.${encodeURIComponent(userId)}&select=username,email,nombre,rol,destino,cliente_id`,
      { headers: sh }
    );
    const rows2 = await r2.json();
    if (!rows2.length) return res.status(401).json({ error: 'Usuario no encontrado' });
    const u2 = rows2[0];
    const saExpires = Date.now() + 24 * 60 * 60 * 1000;
    // Superadmin no tiene cliente_id — no incluir session_token estándar (usa x-sa-token propio)
    const session_token = u2.cliente_id
      ? (() => { const p = `${u2.cliente_id}:${u2.rol}:${saExpires}`; return `${p}.${crypto.createHmac('sha256', SECRET).update(p).digest('hex')}`; })()
      : null;
    return res.status(200).json({
      ok: true,
      usuario: u2.email || u2.username,
      nombre: u2.nombre,
      rol: u2.rol,
      destino: u2.destino,
      cliente_id: u2.cliente_id,
      session_token,
    });
  }

  // ── Registro de nuevo cliente ────────────────────────────────────────────
  if (req.body?.action === 'registro') {
    const regIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'unknown';
    const regNow = Date.now();
    const regWindowMs = 60 * 60 * 1000; // 1 hora
    const regMaxAttempts = 3;
    const regEntry = registroRateLimit.get(regIp) || { count: 0, start: regNow };
    if (regNow - regEntry.start > regWindowMs) { regEntry.count = 0; regEntry.start = regNow; }
    regEntry.count++;
    registroRateLimit.set(regIp, regEntry);
    if (regEntry.count > regMaxAttempts) {
      return res.status(429).json({ error: 'Demasiados registros. Intenta en una hora.' });
    }
    const { nombre, negocio, email, password, rubro } = req.body;
    if (!nombre?.trim() || !negocio?.trim() || !email?.trim() || !password || !req.body.telefono?.trim()) {
      return res.status(400).json({ error: 'Completa todos los campos requeridos' });
    }
    const telefono = normalizarTelefono(req.body.telefono);
    if (!telefono) {
      return res.status(400).json({ error: 'Ingresa un teléfono válido (ej: +56 9 1234 5678)' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres' });
    }
    const SUPA_URL = 'https://xztqawulvrtjvtfixofy.supabase.co';
    const SUPA_KEY = process.env.SUPABASE_SERVICE_KEY;
    const sh = { apikey: SUPA_KEY, Authorization: `Bearer ${SUPA_KEY}`, 'Content-Type': 'application/json' };
    const emailNorm = email.trim().toLowerCase();

    const rCheck = await fetch(
      `${SUPA_URL}/rest/v1/usuarios?email=eq.${encodeURIComponent(emailNorm)}&select=id,cliente_id&limit=1`,
      { headers: sh }
    );
    const existing = await rCheck.json();
    if (Array.isArray(existing) && existing.length > 0) {
      const existingUser = existing[0];
      // Si el usuario ya tiene un cliente asignado, es una cuenta real → bloquear
      if (existingUser.cliente_id) {
        return res.status(409).json({ error: 'Este email ya está registrado' });
      }
      // Si el usuario existe pero sin cliente (registro incompleto), limpiar el orfanado
      await fetch(`${SUPA_URL}/rest/v1/usuarios?id=eq.${existingUser.id}`,
        { method: 'DELETE', headers: sh }).catch(() => {});
    }

    const slugBase = negocio.trim().toLowerCase()
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const slug = `${slugBase || 'negocio'}-${Math.floor(1000 + Math.random() * 9000)}`;
    const today = new Date().toISOString().split('T')[0];
    const expDate = new Date(); expDate.setDate(expDate.getDate() + 14);
    const expStr = expDate.toISOString().split('T')[0];

    const rCli = await fetch(`${SUPA_URL}/rest/v1/clientes_sistema`, {
      method: 'POST',
      headers: { ...sh, Prefer: 'return=representation' },
      body: JSON.stringify({
        nombre_negocio:  negocio.trim(),
        email:           emailNorm,
        contacto_nombre: nombre.trim(),
        contacto_tel:    telefono,
        plan:            'demo',
        fecha_inicio:    today,
        fecha_expiracion: expStr,
        password_hash:   '',
        activo:          true,
        booking_slug:    slug,
        rubro:           rubro || null
      })
    });
    if (!rCli.ok) {
      const txt = await rCli.text().catch(() => '');
      console.error('[registro] error clientes_sistema:', txt);
      return res.status(500).json({ error: 'Error al crear la cuenta' });
    }
    const cliData = await rCli.json();
    const cliente = Array.isArray(cliData) ? cliData[0] : cliData;
    const cliente_id = cliente?.id;
    if (!cliente_id) return res.status(500).json({ error: 'Error al crear la cuenta' });

    const pwHash = await hashPassword(password);
    const rUsr = await fetch(`${SUPA_URL}/rest/v1/usuarios`, {
      method: 'POST',
      headers: { ...sh, Prefer: 'return=representation' },
      body: JSON.stringify({
        username:   emailNorm,
        email:      emailNorm,
        nombre:     nombre.trim(),
        password:   pwHash,
        rol:        'admin',
        cliente_id
      })
    });
    if (!rUsr.ok) {
      const txt = await rUsr.text().catch(() => '');
      console.error('[registro] error usuario:', txt);
      await fetch(`${SUPA_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}`,
        { method: 'DELETE', headers: sh });
      return res.status(500).json({ error: 'Error al crear el usuario' });
    }

    const primerNombre = nombre.trim().split(' ')[0];
    await notificarNuevaDemo({
      nombre: nombre.trim(), negocio: negocio.trim(), email: emailNorm, telefono, rubro,
      metodo: 'Formulario de registro', slug, fechaExpiracion: expStr,
    });
    if (process.env.RESEND_API_KEY) {
      fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: 'attempo <contacto@attempo.cl>',
          to: [emailNorm],
          subject: `¡Bienvenido a attempo, ${primerNombre}! — 3 pasos para empezar`,
          html: `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#f5f3ff;font-family:Inter,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f3ff;padding:40px 20px">
<tr><td align="center">
<table width="540" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(108,92,228,0.10)">

<!-- Header -->
<tr><td style="background:#6C5CE4;padding:28px 32px;text-align:center">
  <img src="https://app.attempo.cl/logo_attempo.png" alt="attempo" height="36" style="display:block;margin:0 auto 8px">
  <p style="margin:0;color:rgba(255,255,255,0.85);font-size:13px">Todo a tu tiempo</p>
</td></tr>

<!-- Saludo -->
<tr><td style="padding:32px 32px 0;text-align:center">
  <h2 style="margin:0 0 10px;color:#2d2d2d;font-size:22px">¡Hola, ${primerNombre}!</h2>
  <p style="margin:0 0 8px;color:#6b7280;font-size:15px;line-height:1.6">
    Tu cuenta está lista. Tienes <strong style="color:#6C5CE4">14 días de prueba gratis</strong>.
  </p>
  <p style="margin:0 0 28px;color:#9ca3af;font-size:13px">Sigue estos 3 pasos para recibir tu primer mensaje por el bot:</p>
</td></tr>

<!-- Pasos -->
<tr><td style="padding:0 24px 24px">
  <table width="100%" cellpadding="0" cellspacing="0">
    <tr><td style="padding:12px 16px;background:#f8f7ff;border-radius:10px;border-left:3px solid #6C5CE4;margin-bottom:10px">
      <table width="100%" cellpadding="0" cellspacing="0"><tr>
        <td style="width:28px;vertical-align:top;padding-top:2px">
          <div style="width:22px;height:22px;border-radius:50%;background:#6C5CE4;color:#fff;font-size:11px;font-weight:700;text-align:center;line-height:22px">1</div>
        </td>
        <td style="padding-left:10px">
          <div style="font-size:13px;font-weight:600;color:#2d2d2d;margin-bottom:2px">Personaliza tu perfil</div>
          <div style="font-size:12px;color:#6b7280">Agrega el nombre de tu negocio, logo y descripción.</div>
          <a href="https://app.attempo.cl/configuracion" style="font-size:12px;color:#6C5CE4;text-decoration:none;font-weight:600">Ir a Configuración →</a>
        </td>
      </tr></table>
    </td></tr>
    <tr><td style="height:8px"></td></tr>
    <tr><td style="padding:12px 16px;background:#f8f7ff;border-radius:10px;border-left:3px solid #6C5CE4">
      <table width="100%" cellpadding="0" cellspacing="0"><tr>
        <td style="width:28px;vertical-align:top;padding-top:2px">
          <div style="width:22px;height:22px;border-radius:50%;background:#6C5CE4;color:#fff;font-size:11px;font-weight:700;text-align:center;line-height:22px">2</div>
        </td>
        <td style="padding-left:10px">
          <div style="font-size:13px;font-weight:600;color:#2d2d2d;margin-bottom:2px">Conecta Instagram o WhatsApp</div>
          <div style="font-size:12px;color:#6b7280">El bot responde automáticamente en estos canales.</div>
          <a href="https://app.attempo.cl/bandeja/canales" style="font-size:12px;color:#6C5CE4;text-decoration:none;font-weight:600">Ir a Canales →</a>
        </td>
      </tr></table>
    </td></tr>
    <tr><td style="height:8px"></td></tr>
    <tr><td style="padding:12px 16px;background:#f8f7ff;border-radius:10px;border-left:3px solid #6C5CE4">
      <table width="100%" cellpadding="0" cellspacing="0"><tr>
        <td style="width:28px;vertical-align:top;padding-top:2px">
          <div style="width:22px;height:22px;border-radius:50%;background:#6C5CE4;color:#fff;font-size:11px;font-weight:700;text-align:center;line-height:22px">3</div>
        </td>
        <td style="padding-left:10px">
          <div style="font-size:13px;font-weight:600;color:#2d2d2d;margin-bottom:2px">Activa y prueba tu bot</div>
          <div style="font-size:12px;color:#6b7280">Configura el saludo, FAQs y pruébalo desde el panel.</div>
          <a href="https://app.attempo.cl/bandeja/chatbot" style="font-size:12px;color:#6C5CE4;text-decoration:none;font-weight:600">Ir a Chatbot →</a>
        </td>
      </tr></table>
    </td></tr>
  </table>
</td></tr>

<!-- CTA -->
<tr><td style="padding:0 32px 32px;text-align:center">
  <a href="https://app.attempo.cl/admin" style="display:inline-block;padding:14px 36px;background:#6C5CE4;color:#fff;text-decoration:none;border-radius:10px;font-size:15px;font-weight:600">Ir a mi dashboard →</a>
  <p style="margin:20px 0 0;color:#9ca3af;font-size:12px">¿Necesitas ayuda? Escríbenos por WhatsApp al <a href="https://wa.me/56957285407" style="color:#6C5CE4;text-decoration:none">+56 9 5728 5407</a></p>
</td></tr>

<!-- Footer -->
<tr><td style="background:#f9f8ff;padding:16px 32px;text-align:center;border-top:1px solid #ede9fe">
  <p style="margin:0;color:#9ca3af;font-size:12px">attempo — Todo a tu tiempo</p>
</td></tr>
</table>
</td></tr>
</table>
</body></html>`
        })
      }).catch(e => console.error('[registro] email error:', e.message));
    }

    const SESSION_SECRET = process.env.SESSION_SECRET;
    let session_token = null;
    if (SESSION_SECRET) {
      const expires = Date.now() + 24 * 60 * 60 * 1000;
      const payload = `${cliente_id}:admin:${expires}`;
      const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
      session_token = `${payload}.${sig}`;
    }

    return res.status(200).json({ ok: true, nombre: nombre.trim(), rol: 'admin', cliente_id, session_token, plan: 'demo', fecha_expiracion: expStr });
  }

  const { usuario, password } = req.body || {};
  if (!usuario || !password) return res.status(400).json({ error: 'Datos incompletos' });

  try {
    const input = usuario.trim().toLowerCase();

    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/usuarios?or=(username.eq.${encodeURIComponent(input)},email.eq.${encodeURIComponent(input)})&select=id,username,password,email,nombre,rol,destino,cliente_id`,
      { headers: sh }
    );

    const rows = await r.json();
    if (!rows.length) return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });

    const u = rows[0];
    const { ok, upgrade, first } = await verifyPassword(password, u.password || '');

    if (!ok) return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });

    // Auto-upgrade contraseña legacy a hash scrypt
    if (upgrade) {
      const newHash = await hashPassword(password);
      fetch(`${SUPABASE_URL}/rest/v1/usuarios?id=eq.${u.id}`, {
        method: 'PATCH',
        headers: { ...sh, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ password: newHash })
      }).catch(() => {});
    }

    const SESSION_SECRET = process.env.SESSION_SECRET;

    // Superadmin requiere MFA — enviar OTP por email
    if (u.rol === 'superadmin' && SESSION_SECRET) {
      const otp = String(Math.floor(100000 + Math.random() * 900000));
      const otpHmac = crypto.createHmac('sha256', SESSION_SECRET).update(otp).digest('hex');
      const mfaExp = Date.now() + 10 * 60 * 1000;
      const mfaPayload = `${u.id}:${otpHmac}:${mfaExp}`;
      const mfaSig = crypto.createHmac('sha256', SESSION_SECRET).update(mfaPayload).digest('hex');
      const mfa_token = `${mfaPayload}.${mfaSig}`;
      const SA_EMAIL = process.env.SA_EMAIL;
      if (SA_EMAIL && process.env.RESEND_API_KEY) {
        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: 'attempo <contacto@attempo.cl>',
            to: [SA_EMAIL],
            subject: 'Código de verificación superadmin — attempo',
            html: `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f5f3ff;font-family:Arial,sans-serif">
<div style="max-width:420px;margin:32px auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(108,92,228,0.1)">
  <div style="background:#6C5CE4;padding:24px 32px;text-align:center">
    <p style="margin:0;color:#fff;font-size:15px;font-weight:700">attempo superadmin</p>
  </div>
  <div style="padding:32px;text-align:center">
    <p style="margin:0 0 8px;color:#6b7280;font-size:14px">Tu código de verificación es:</p>
    <p style="margin:0 0 16px;font-size:36px;font-weight:800;letter-spacing:8px;color:#2d2d2d;font-family:'Courier New',monospace">${otp}</p>
    <p style="margin:0;color:#9ca3af;font-size:12px">Expira en 10 minutos. No compartas este código.</p>
  </div>
</div></body></html>`
          })
        }).catch(e => console.error('MFA email error:', e.message));
      }
      return res.status(200).json({ mfa_required: true, mfa_token });
    }

    if (!u.cliente_id) {
      return res.status(403).json({ ok: false, error: 'Usuario sin negocio asociado. Contacta a soporte.' });
    }

    let session_token = null;
    if (SESSION_SECRET && u.cliente_id) {
      const expires = Date.now() + 24 * 60 * 60 * 1000;
      const payload = `${u.cliente_id}:${u.rol}:${expires}`;
      const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
      session_token = `${payload}.${sig}`;
    }

    // Obtener plan info para feature gating y control de trial
    let tipo_plan = null, plan = null, fecha_expiracion = null;
    if (u.cliente_id) {
      try {
        const rp = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${u.cliente_id}&select=tipo_plan,plan,fecha_expiracion&limit=1`, { headers: sh });
        const [cli] = await rp.json();
        tipo_plan = cli?.tipo_plan || null;
        plan = cli?.plan || null;
        fecha_expiracion = cli?.fecha_expiracion || null;
      } catch(_) {}
    }

    // Bloquear acceso si el período de prueba demo expiró
    if (plan === 'demo' && fecha_expiracion) {
      const today = new Date().toISOString().split('T')[0];
      if (fecha_expiracion < today) {
        return res.status(403).json({ ok: false, trial_expired: true, pago_token: firmarTokenPago(u.cliente_id), error: 'Tu período de prueba de 14 días ha terminado.' });
      }
    }

    return res.status(200).json({
      ok: true,
      usuario: u.email || u.username,
      nombre: u.nombre,
      rol: u.rol,
      destino: u.destino,
      cliente_id: u.cliente_id,
      session_token,
      tipo_plan,
      plan,
      fecha_expiracion,
      debe_cambiar: first || false,
    });

  } catch (err) {
    console.error('login error');
    return res.status(500).json({ error: 'Error interno' });
  }
}
