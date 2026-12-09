// ════════════════════════════════════════════════════════════════════
// MÓDULO CURSOS — add-on de pago de attempo
//
// Se sirve por /api/cursos (rewrite a /api/ai-chat?modulo=cursos) para no
// sumar funciones serverless (Vercel Hobby: tope 12).
//
// Todo pasa por el servidor con la service key: las tablas cursos_* tienen
// RLS sin políticas, así que la llave pública de Supabase no ve nada.
//
// Acciones (?accion=...):
//   Panel del profesional (x-session-token):
//     estado, solicitar, listar, curso, guardar_curso, eliminar_curso,
//     guardar_leccion, eliminar_leccion, reordenar, ia_estructura,
//     ia_leccion, alumno_manual, reenviar_acceso
//   Superadmin (x-sa-token):  sa_listar, sa_toggle
//   Público (sin sesión):     publico, comprar, confirmar, mp_webhook,
//                             alumno_acceso, alumno_progreso, recuperar_acceso
// ════════════════════════════════════════════════════════════════════
import { cuentaBloqueada } from './cuenta.js';
import { mediosHabilitados } from './pagos.js';
import crypto from 'crypto';
import Anthropic from '@anthropic-ai/sdk';

const SUPABASE_URL = 'https://xztqawulvrtjvtfixofy.supabase.co';
const BASE_URL     = (process.env.BASE_URL || 'https://app.attempo.cl').trim().replace(/\/$/, '');
const AI_MODEL     = 'claude-opus-5-5';

function sh(extra = {}) {
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  return { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...extra };
}
async function db(path, opts = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...opts, headers: sh(opts.headers || {}) });
  const txt = await r.text();
  let data = null;
  try { data = txt ? JSON.parse(txt) : null; } catch { data = txt; }
  if (!r.ok) { const e = new Error(`db ${r.status}: ${typeof data === 'string' ? data : JSON.stringify(data)}`); e.status = r.status; throw e; }
  return data;
}
const enc = encodeURIComponent;

// ── Auth ──────────────────────────────────────────────────────────────
function hmacOk(secret, payload, sig) {
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  try {
    const a = Buffer.from(sig, 'hex'), b = Buffer.from(expected, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch { return false; }
}
function verifySession(token) {
  const secret = process.env.SESSION_SECRET;
  if (!token || !secret) return null;
  const dot = token.lastIndexOf('.');
  if (dot === -1) return null;
  const payload = token.slice(0, dot), sig = token.slice(dot + 1);
  if (!hmacOk(secret, payload, sig)) return null;
  const [cliente_id, rol, expires] = payload.split(':');
  if (!cliente_id || !expires || Date.now() > parseInt(expires)) return null;
  return { cliente_id, rol };
}
function verifySa(token) {
  const secret = process.env.SA_SECRET;
  if (!token || !secret) return false;
  const dot = token.lastIndexOf('.');
  if (dot === -1) return false;
  const payload = token.slice(0, dot), sig = token.slice(dot + 1);
  if (!hmacOk(secret, payload, sig)) return false;
  return Date.now() <= parseInt(payload);
}
// Sesión del negocio. El superadmin puede operar sobre un cliente con x-override-cliente-id.
function sesionNegocio(req) {
  const ov = req.headers['x-override-cliente-id'];
  if (ov && verifySa(req.headers['x-sa-token'])) return { cliente_id: String(ov), rol: 'superadmin' };
  const s = verifySession(req.headers['x-session-token']);
  if (!s || s.rol === 'bot' || s.cliente_id === 'sa') return null;
  return s;
}

// ── Utilidades ────────────────────────────────────────────────────────
const isUuid = v => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
const str = (v, max = 500) => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim().slice(0, max);
const he = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const emailOk = e => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
function slugify(s) {
  return str(s, 120).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'curso';
}
function videoOk(u) {
  u = str(u, 500);
  if (!u) return '';
  try { const x = new URL(u); return x.protocol === 'https:' ? x.toString() : ''; } catch { return ''; }
}
const clp = n => '$' + Number(n || 0).toLocaleString('es-CL');

const INSIGNIAS_DEF = [
  { id: 'primer_paso', emoji: '🌱', nombre: 'Primer paso',      desc: 'Completaste tu primera lección' },
  { id: 'mitad',       emoji: '⭐', nombre: 'Mitad del camino', desc: 'Llevas el 50% completado' },
  { id: 'recta_final', emoji: '🔥', nombre: 'Recta final',      desc: 'Ya llevas el 75% del curso' },
  { id: 'graduado',    emoji: '🏆', nombre: 'Graduado',         desc: '¡Completaste el 100% del curso!' },
];

// Rate limit en memoria (por instancia): suficiente para frenar abuso básico.
const rl = new Map();
function limitar(clave, max, ventanaMs) {
  const now = Date.now();
  const arr = (rl.get(clave) || []).filter(t => now - t < ventanaMs);
  if (arr.length >= max) { rl.set(clave, arr); return false; }
  arr.push(now); rl.set(clave, arr);
  if (rl.size > 5000) rl.clear();
  return true;
}
function ipDe(req) { return String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'x'; }

async function moduloActivo(cliente_id) {
  const rows = await db(`cursos_modulo?cliente_id=eq.${enc(cliente_id)}&select=activo,solicitado_at,activado_at&limit=1`);
  return rows?.[0] || { activo: false, solicitado_at: null };
}
async function negocio(cliente_id, extra = '') {
  const rows = await db(`clientes_sistema?id=eq.${enc(cliente_id)}&select=id,nombre_negocio,booking_slug,email${extra}&limit=1`);
  return rows?.[0] || null;
}

async function enviarEmail({ to, subject, html, fromNombre }) {
  if (!process.env.RESEND_API_KEY) return false;
  const nombre = str(fromNombre || 'attempo', 60).replace(/[<>"\r\n]/g, '');
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `${nombre} <noreply@attempo.cl>`, to: Array.isArray(to) ? to : [to], subject, html })
    });
    if (!r.ok) console.error('cursos email:', r.status, await r.text());
    return r.ok;
  } catch (e) { console.error('cursos email:', e.message); return false; }
}

function emailAcceso({ nombre, negocioNombre, cursoTitulo, link }) {
  return `<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:auto;padding:32px 24px">
<h2 style="font-size:20px;font-weight:700;color:#1a1a2e;margin:0 0 8px">¡Ya tienes acceso a tu curso!</h2>
<p style="font-size:14px;color:#6b7280;margin:0 0 20px">Hola ${he(nombre)}, aquí está tu acceso a <strong>${he(cursoTitulo)}</strong> de ${he(negocioNombre)}.</p>
<a href="${he(link)}" style="display:block;text-align:center;background:#6C5CE4;color:#fff;padding:14px 24px;border-radius:10px;text-decoration:none;font-size:15px;font-weight:700;margin-bottom:16px">Entrar al curso →</a>
<p style="font-size:12px;color:#9ca3af">Guarda este correo: el botón es tu llave personal al curso. No lo compartas.</p>
<p style="margin-top:28px;color:#bbb;font-size:11px">Cursos con <a href="https://attempo.cl" style="color:#6C5CE4;text-decoration:none">attempo</a></p></div>`;
}

function emailProgresoHtml({ nombre, cursoTitulo, pct, negocioNombre, link }) {
  return {
    asunto: `¡Oye ${nombre}, te echamos de menos en ${cursoTitulo}!`,
    html: `<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:auto;padding:32px 24px">
<h2 style="font-size:20px;font-weight:700;color:#1a1a2e;margin:0 0 8px">¿Cómo vas con tu curso?</h2>
<p style="font-size:14px;color:#6b7280;margin:0 0 20px">Hola <strong>${he(nombre)}</strong>, llevas el <strong>${pct}%</strong> de <strong>${he(cursoTitulo)}</strong>. ¡Tu avance sigue ahí esperándote, puedes retomar cuando quieras!</p>
<a href="${he(link)}" style="display:block;text-align:center;background:#6C5CE4;color:#fff;padding:14px 24px;border-radius:10px;text-decoration:none;font-size:15px;font-weight:700;margin-bottom:16px">Continuar mi curso →</a>
<p style="font-size:12px;color:#9ca3af">Este link es personal, no lo compartas. Te da acceso directo al curso donde lo dejaste.</p>
<p style="margin-top:28px;color:#bbb;font-size:11px">Cursos con <a href="https://attempo.cl" style="color:#6C5CE4;text-decoration:none">attempo</a></p></div>`
  };
}

async function emitirRecordatorio({ compra, curso, neg, pct }) {
  const token = crypto.randomBytes(24).toString('hex');
  await db(`curso_compras?id=eq.${enc(compra.id)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ token_hash: sha(token) }) });
  const link = `${BASE_URL}/mi-curso?t=${token}`;
  const { asunto, html } = emailProgresoHtml({ nombre: compra.nombre, cursoTitulo: curso.titulo, pct, negocioNombre: neg?.nombre_negocio || '', link });
  const ok = await enviarEmail({ to: compra.email, subject: asunto, html, fromNombre: neg?.nombre_negocio || 'attempo' });
  return { ok };
}

// Genera un link de acceso nuevo para una compra (rota el anterior) y lo envía por correo.
async function emitirAcceso(compra, curso, neg) {
  const token = crypto.randomBytes(24).toString('hex');
  await db(`curso_compras?id=eq.${enc(compra.id)}`, {
    method: 'PATCH', headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ token_hash: sha(token) })
  });
  const link = `${BASE_URL}/mi-curso?t=${token}`;
  const ok = await enviarEmail({
    to: compra.email,
    subject: `Tu acceso a ${curso.titulo}`,
    fromNombre: neg?.nombre_negocio || 'attempo',
    html: emailAcceso({ nombre: compra.nombre, negocioNombre: neg?.nombre_negocio || '', cursoTitulo: curso.titulo, link })
  });
  return { ok, link };
}

// ── Mercado Pago (cuenta del profesional, misma conexión OAuth de citas) ──
async function refreshMP(cliente_id, mp) {
  if (!mp?.mp_refresh_token) return null;
  try {
    const r = await fetch('https://api.mercadopago.com/oauth/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ grant_type: 'refresh_token', client_id: process.env.MP_CLIENT_ID, client_secret: process.env.MP_CLIENT_SECRET, refresh_token: mp.mp_refresh_token })
    });
    const d = await r.json();
    if (!d.access_token) return null;
    mp.mp_access_token = d.access_token;
    mp.mp_refresh_token = d.refresh_token || mp.mp_refresh_token;
    await db(`clientes_sistema?id=eq.${enc(cliente_id)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ metodos_pago: mp }) });
    return d.access_token;
  } catch (e) { console.error('cursos refreshMP:', e.message); return null; }
}
async function mpFetch(cliente_id, mp, url, opts = {}) {
  let token = mp?.mp_access_token;
  if (!token) throw new Error('mp_no_conectado');
  const go = t => fetch(url, { ...opts, headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(opts.headers || {}), Authorization: `Bearer ${t}` } });
  let r = await go(token);
  if (r.status === 401) {
    const nt = await refreshMP(cliente_id, mp);
    if (!nt) throw new Error('mp_token_expirado');
    r = await go(nt);
  }
  return r;
}

// Verifica un pago contra Mercado Pago y, si corresponde, activa la compra y envía el acceso.
async function confirmarPago(compraId, paymentId) {
  if (!isUuid(compraId) || !/^\d{1,20}$/.test(String(paymentId || ''))) return { ok: false, error: 'datos' };
  const [compra] = await db(`curso_compras?id=eq.${enc(compraId)}&select=*&limit=1`) || [];
  if (!compra) return { ok: false, error: 'compra' };
  if (compra.estado === 'pagado' || compra.estado === 'manual') return { ok: true, ya: true };

  const neg = await negocio(compra.cliente_id, ',metodos_pago');
  const r = await mpFetch(compra.cliente_id, neg?.metodos_pago || {}, `https://api.mercadopago.com/v1/payments/${enc(paymentId)}`);
  const p = await r.json();
  if (p.status !== 'approved') return { ok: false, error: 'no_aprobado', status: p.status };
  if (p.external_reference !== `CUR-${compra.id}`) return { ok: false, error: 'referencia' };
  if (Number(p.transaction_amount) + 0.5 < Number(compra.monto)) return { ok: false, error: 'monto' };

  // Marca pagada solo si seguía pendiente (evita doble email si webhook y retorno llegan juntos).
  const upd = await db(`curso_compras?id=eq.${enc(compra.id)}&estado=eq.pendiente`, {
    method: 'PATCH', headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ estado: 'pagado', mp_payment_id: String(p.id), pagado_at: new Date().toISOString() })
  });
  if (!upd?.length) return { ok: true, ya: true };

  const [curso] = await db(`cursos?id=eq.${enc(compra.curso_id)}&select=id,titulo&limit=1`) || [];
  await emitirAcceso(compra, curso || { titulo: 'tu curso' }, neg);
  if (neg?.email) {
    enviarEmail({
      to: neg.email, subject: `Nueva venta: ${curso?.titulo || 'curso'} (${clp(compra.monto)})`,
      html: `<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:auto;padding:24px"><h2 style="font-size:18px;color:#1a1a2e">¡Vendiste un curso! 🎉</h2><p style="font-size:14px;color:#6b7280"><strong>${he(compra.nombre)}</strong> (${he(compra.email)}) compró <strong>${he(curso?.titulo || '')}</strong> por <strong>${clp(compra.monto)}</strong>. Ya recibió su acceso por correo.</p><a href="${BASE_URL}/cursos" style="color:#6C5CE4">Ver mis cursos →</a></div>`
    }).catch(() => {});
  }
  return { ok: true };
}

// ── IA (Claude) ───────────────────────────────────────────────────────
const IA_SISTEMA = `Eres el asistente de cursos de attempo. Ayudas a profesionales de salud, bienestar y belleza en Chile (psicólogos, nutricionistas, kinesiólogos, dentistas, terapeutas, entrenadores, esteticistas, etc.) a crear cursos online para vender a sus pacientes y seguidores.

Reglas:
- Escribe en español neutro-chileno, cercano y profesional. Tutea al alumno.
- Contenido práctico, concreto y accionable. Nada de relleno.
- No prometas curas, resultados garantizados ni reemplazar una consulta profesional. Cuando el tema lo requiera, recuerda consultar con un profesional de la salud.
- No inventes estudios, cifras ni citas. Si mencionas evidencia, hazlo en términos generales.
- El profesional revisará y editará todo antes de publicar.`;

const ESQUEMA_ESTRUCTURA = {
  type: 'object',
  additionalProperties: false,
  required: ['titulo', 'subtitulo', 'descripcion', 'para_quien', 'beneficios', 'precio_sugerido', 'lecciones'],
  properties: {
    titulo:          { type: 'string', description: 'Título vendedor, máx. 70 caracteres' },
    subtitulo:       { type: 'string', description: 'Promesa principal en una frase' },
    descripcion:     { type: 'string', description: 'Texto de venta de 2 a 3 párrafos cortos separados por \\n\\n' },
    para_quien:      { type: 'string', description: 'A quién está dirigido, 1 o 2 frases' },
    beneficios:      { type: 'array', items: { type: 'string' }, description: '4 a 6 beneficios concretos' },
    precio_sugerido: { type: 'integer', description: 'Precio sugerido en pesos chilenos (CLP)' },
    lecciones: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['titulo', 'resumen', 'duracion_min'],
        properties: {
          titulo:       { type: 'string' },
          resumen:      { type: 'string', description: 'Qué aprenderá el alumno, 1 o 2 frases' },
          duracion_min: { type: 'integer' }
        }
      }
    }
  }
};

// Si el modelo principal declina por sus filtros de seguridad, la API reintenta sola con otro modelo.
const FALLBACK = { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' };

let _anthropic = null;
function claude() {
  if (!_anthropic) _anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 55_000, maxRetries: 1 });
  return _anthropic;
}
function textoDe(resp) {
  if (resp.stop_reason === 'refusal') { const e = new Error('ia_rechazo'); e.code = 'refusal'; throw e; }
  return resp.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
}

async function iaEstructura(input) {
  const prompt = `Crea la propuesta de un curso online.

Tema: ${input.tema}
Público: ${input.publico || 'pacientes y seguidores del profesional'}
Profesión de quien lo dicta: ${input.profesion || 'profesional de salud/bienestar'}
Nivel: ${input.nivel || 'principiante'}
Número de lecciones: ${input.n_lecciones}
Tono: ${input.tono || 'cercano y motivador'}
${input.notas ? 'Notas del profesional: ' + input.notas : ''}

Devuelve título, subtítulo, texto de venta, a quién va dirigido, beneficios, un precio sugerido razonable para Chile y exactamente ${input.n_lecciones} lecciones en orden lógico.`;
  const resp = await claude().beta.messages.create({
    ...FALLBACK,
    model: AI_MODEL,
    max_tokens: 6000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: ESQUEMA_ESTRUCTURA } },
    system: IA_SISTEMA,
    messages: [{ role: 'user', content: prompt }]
  });
  return JSON.parse(textoDe(resp));
}

async function iaLeccion({ curso, leccion, otras, instruccion }) {
  const prompt = `Curso: "${curso.titulo}"${curso.subtitulo ? ' — ' + curso.subtitulo : ''}
Dirigido a: ${curso.para_quien || 'pacientes y seguidores'}
Temario completo: ${otras.map((l, i) => `${i + 1}. ${l.titulo}`).join(' | ')}

Escribe el contenido de la lección "${leccion.titulo}".${leccion.resumen ? ' Objetivo: ' + leccion.resumen : ''}
${instruccion ? 'Indicaciones del profesional: ' + instruccion : ''}

Formato (markdown simple, sin tablas ni HTML):
- Empieza directo con una introducción breve (sin repetir el título).
- Usa subtítulos con "## ", listas con "- " y **negritas** para ideas clave.
- Incluye un ejercicio o tarea práctica al final bajo "## Para practicar".
- Extensión: 400 a 800 palabras.`;
  const resp = await claude().beta.messages.create({
    ...FALLBACK,
    model: AI_MODEL,
    max_tokens: 6000,
    output_config: { effort: 'low' },
    system: IA_SISTEMA,
    messages: [{ role: 'user', content: prompt }]
  });
  return textoDe(resp);
}

// ── Campos permitidos ─────────────────────────────────────────────────
function limpiarCurso(c) {
  const out = {
    titulo: str(c.titulo, 120),
    subtitulo: str(c.subtitulo, 240),
    descripcion: str(c.descripcion, 6000),
    para_quien: str(c.para_quien, 1000),
    beneficios: Array.isArray(c.beneficios) ? c.beneficios.map(b => str(b, 240)).filter(Boolean).slice(0, 12) : [],
    precio: Math.max(0, Math.min(10_000_000, parseInt(c.precio) || 0)),
    certificado_activo: !!c.certificado_activo,
    certificado_texto: str(c.certificado_texto, 1000),
  };
  if (['borrador', 'publicado', 'archivado'].includes(c.estado)) out.estado = c.estado;
  return out;
}
function limpiarLeccion(l) {
  const out = {
    titulo: str(l.titulo, 200) || 'Lección',
    resumen: str(l.resumen, 1000),
    contenido: str(l.contenido, 60000),
    video_url: videoOk(l.video_url),
    duracion_min: Math.max(0, Math.min(600, parseInt(l.duracion_min) || 0)),
    es_preview: !!l.es_preview,
  };
  if (Array.isArray(l.archivos)) {
    out.archivos = l.archivos.slice(0, 20).map(a => ({
      nombre: str(a.nombre, 200),
      url: str(a.url, 2000),
      tipo: str(a.tipo, 100),
      bytes: Math.max(0, parseInt(a.bytes) || 0)
    })).filter(a => a.nombre && a.url);
  }
  return out;
}
async function cursoPropio(id, cliente_id) {
  if (!isUuid(id)) return null;
  const rows = await db(`cursos?id=eq.${enc(id)}&cliente_id=eq.${enc(cliente_id)}&select=*&limit=1`);
  return rows?.[0] || null;
}
async function slugLibre(cliente_id, base, exceptoId) {
  let slug = slugify(base), i = 1;
  for (;;) {
    const rows = await db(`cursos?cliente_id=eq.${enc(cliente_id)}&slug=eq.${enc(slug)}&select=id&limit=1`);
    if (!rows.length || rows[0].id === exceptoId) return slug;
    slug = `${slugify(base).slice(0, 55)}-${++i}`;
  }
}
async function compraPorToken(token) {
  if (!/^[a-f0-9]{48}$/.test(String(token || ''))) return null;
  const rows = await db(`curso_compras?token_hash=eq.${sha(token)}&estado=in.(pagado,manual)&select=*&limit=1`);
  return rows?.[0] || null;
}

// ══════════════════════════════════════════════════════════════════════
export default async function cursosHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const accion = String(req.query?.accion || '');
  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  if (!process.env.SUPABASE_SERVICE_KEY) return res.status(500).json({ error: 'Servidor sin configurar' });

  try {
    // ───────────── PÚBLICO ─────────────
    if (accion === 'mp_webhook') {
      // MP_WEBHOOK_SECRET: misma verificación de firma que /api/flow?tipo=mp_webhook
      const paymentId = req.query['data.id'] || req.query.id || body?.data?.id;
      const topic = req.query.type || req.query.topic || body?.type;
      const secret = process.env.MP_WEBHOOK_SECRET;
      if (secret) {
        const xs = String(req.headers['x-signature'] || '');
        const ts = xs.match(/ts=([^,]+)/)?.[1], v1 = xs.match(/v1=([^,]+)/)?.[1];
        const manifest = `id:${paymentId || ''};request-id:${req.headers['x-request-id'] || ''};ts:${ts};`;
        if (!ts || !v1 || !hmacOk(secret, manifest, v1)) return res.status(200).end();
      }
      if ((topic === 'payment' || topic === 'payments') && paymentId && req.query.compra) {
        try { await confirmarPago(String(req.query.compra), String(paymentId)); }
        catch (e) { console.error('cursos mp_webhook:', e.message); }
      }
      return res.status(200).end();
    }

    if (accion === 'confirmar') {
      // Retorno desde Mercado Pago. La verificación real se hace contra la API de MP.
      const compra = String(req.query.compra || '');
      const pid = String(req.query.payment_id || req.query.collection_id || '');
      if (!pid) return res.json({ ok: false, estado: 'pendiente' });
      const r = await confirmarPago(compra, pid);
      return res.json({ ok: r.ok, estado: r.ok ? 'pagado' : (r.status || 'pendiente') });
    }

    if (accion === 'publico') {
      const negSlug = str(req.query.negocio, 120), cSlug = str(req.query.curso, 120);
      if (!negSlug || !cSlug) return res.status(400).json({ error: 'Faltan datos' });
      const [neg] = await db(`clientes_sistema?booking_slug=eq.${enc(negSlug)}&select=id,nombre_negocio,booking_slug,metodos_pago,activo,plan,fecha_expiracion&limit=1`) || [];
      if (!neg || cuentaBloqueada(neg)) return res.status(404).json({ error: 'No encontrado' });
      const mod = await moduloActivo(neg.id);
      if (!mod.activo) return res.status(404).json({ error: 'No encontrado' });
      const [curso] = await db(`cursos?cliente_id=eq.${enc(neg.id)}&slug=eq.${enc(cSlug)}&estado=eq.publicado&select=id,slug,titulo,subtitulo,descripcion,para_quien,beneficios,precio&limit=1`) || [];
      if (!curso) return res.status(404).json({ error: 'No encontrado' });
      const lecs = await db(`curso_lecciones?curso_id=eq.${enc(curso.id)}&select=id,orden,titulo,resumen,duracion_min,es_preview,contenido,video_url&order=orden.asc`);
      return res.json({
        negocio: { nombre: neg.nombre_negocio, slug: neg.booking_slug },
        curso: { ...curso, id: undefined, puede_pagar: curso.precio === 0 || mediosHabilitados(neg.metodos_pago).mercadopago },
        lecciones: lecs.map(l => ({
          titulo: l.titulo, resumen: l.resumen, duracion_min: l.duracion_min, es_preview: l.es_preview,
          ...(l.es_preview ? { contenido: l.contenido, video_url: l.video_url } : {})
        }))
      });
    }

    if (accion === 'comprar') {
      if (req.method !== 'POST') return res.status(405).end();
      if (!limitar('comprar:' + ipDe(req), 10, 10 * 60_000)) return res.status(429).json({ error: 'Demasiados intentos, espera unos minutos.' });
      const nombre = str(body.nombre, 120), email = str(body.email, 200).toLowerCase(), telefono = str(body.telefono, 30);
      if (!nombre || !emailOk(email)) return res.status(400).json({ error: 'Ingresa tu nombre y un correo válido.' });
      const [neg] = await db(`clientes_sistema?booking_slug=eq.${enc(str(body.negocio, 120))}&select=id,nombre_negocio,booking_slug,metodos_pago,activo,plan,fecha_expiracion&limit=1`) || [];
      if (!neg || cuentaBloqueada(neg) || !(await moduloActivo(neg.id)).activo) return res.status(404).json({ error: 'Curso no disponible' });
      const [curso] = await db(`cursos?cliente_id=eq.${enc(neg.id)}&slug=eq.${enc(str(body.curso, 120))}&estado=eq.publicado&select=id,titulo,precio,slug&limit=1`) || [];
      if (!curso) return res.status(404).json({ error: 'Curso no disponible' });

      const [compra] = await db('curso_compras', {
        method: 'POST', headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ curso_id: curso.id, cliente_id: neg.id, nombre, email, telefono, monto: curso.precio, estado: curso.precio === 0 ? 'manual' : 'pendiente' })
      });

      if (curso.precio === 0) {           // curso gratuito (imán de prospectos)
        await emitirAcceso(compra, curso, neg);
        return res.json({ ok: true, gratis: true });
      }

      const mp = neg.metodos_pago || {};
      if (!mediosHabilitados(mp).mercadopago) return res.status(400).json({ error: 'Este curso aún no tiene pagos habilitados. Contacta al profesional.' });
      const volver = `${BASE_URL}/curso/${enc(neg.booking_slug)}/${enc(curso.slug)}?compra=${compra.id}`;
      const pref = {
        items: [{ id: curso.id, title: curso.titulo.slice(0, 250), quantity: 1, currency_id: 'CLP', unit_price: Number(curso.precio) }],
        payer: { name: nombre.split(' ')[0], email },
        back_urls: { success: volver, failure: volver + '&fallo=1', pending: volver },
        auto_return: 'approved',
        external_reference: `CUR-${compra.id}`,
        notification_url: `${BASE_URL}/api/cursos?accion=mp_webhook&compra=${compra.id}`,
        statement_descriptor: str(neg.nombre_negocio, 22),
      };
      if (process.env.MP_CLIENT_ID) { pref.marketplace = process.env.MP_CLIENT_ID; pref.marketplace_fee = 0; }
      let r;
      try { r = await mpFetch(neg.id, mp, 'https://api.mercadopago.com/checkout/preferences', { method: 'POST', body: JSON.stringify(pref) }); }
      catch (e) { return res.status(400).json({ error: 'No pudimos conectar con Mercado Pago del profesional. Intenta más tarde.' }); }
      const d = await r.json();
      const url = mp.mp_sandbox ? d.sandbox_init_point : d.init_point;
      if (!url) { console.error('cursos pref MP:', JSON.stringify(d)); return res.status(502).json({ error: 'No se pudo iniciar el pago.' }); }
      return res.json({ ok: true, url });
    }

    if (accion === 'alumno_acceso' || accion === 'alumno_progreso') {
      if (req.method !== 'POST') return res.status(405).end();
      if (!limitar('alumno:' + ipDe(req), 120, 60_000)) return res.status(429).json({ error: 'Espera un momento' });
      const compra = await compraPorToken(body.t);
      if (!compra) return res.status(401).json({ error: 'Link de acceso inválido o vencido' });
      const [curso] = await db(`cursos?id=eq.${enc(compra.curso_id)}&select=id,titulo,subtitulo,cliente_id,estado,certificado_activo,certificado_texto&limit=1`) || [];
      if (!curso) return res.status(404).json({ error: 'Curso no disponible' });

      if (accion === 'alumno_progreso') {
        const lid = String(body.leccion_id || '');
        if (!isUuid(lid)) return res.status(400).json({ error: 'Lección inválida' });
        const set = new Set(Array.isArray(compra.completadas) ? compra.completadas : []);
        body.completada === false ? set.delete(lid) : set.add(lid);
        const completadas = [...set].slice(0, 500);

        // Check for new badges (only when marking complete)
        let nuevas = [];
        if (body.completada !== false) {
          const totalLecs = await db(`curso_lecciones?curso_id=eq.${enc(compra.curso_id)}&select=id`);
          const total = totalLecs.length;
          const pct = total > 0 ? completadas.length / total : 0;
          const yaIns = new Set((compra.insignias || []).map(i => i.id));
          nuevas = INSIGNIAS_DEF.filter(ins => {
            if (yaIns.has(ins.id)) return false;
            if (ins.id === 'primer_paso') return completadas.length >= 1;
            if (ins.id === 'mitad')       return pct >= 0.50 && total >= 2;
            if (ins.id === 'recta_final') return pct >= 0.75 && total >= 2;
            if (ins.id === 'graduado')    return pct >= 1.0  && total > 0;
            return false;
          });
        }

        const ahora = new Date().toISOString();
        const patch = { completadas, ultimo_acceso: ahora };
        if (nuevas.length) patch.insignias = [...(compra.insignias || []), ...nuevas.map(i => ({ id: i.id, ganada_at: ahora }))];
        await db(`curso_compras?id=eq.${enc(compra.id)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(patch) });
        return res.json({ ok: true, completadas, nuevas_insignias: nuevas.map(i => ({ id: i.id, emoji: i.emoji, nombre: i.nombre, desc: i.desc })) });
      }

      const neg = await negocio(curso.cliente_id);
      const lecs = await db(`curso_lecciones?curso_id=eq.${enc(curso.id)}&select=id,orden,titulo,resumen,contenido,video_url,duracion_min,archivos&order=orden.asc`);
      db(`curso_compras?id=eq.${enc(compra.id)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ ultimo_acceso: new Date().toISOString() }) }).catch(() => {});
      return res.json({
        alumno: { nombre: compra.nombre, email: compra.email },
        negocio: { nombre: neg?.nombre_negocio || '', slug: neg?.booking_slug || '' },
        curso: { titulo: curso.titulo, subtitulo: curso.subtitulo, certificado_activo: !!curso.certificado_activo, certificado_texto: curso.certificado_texto || '' },
        lecciones: lecs,
        completadas: compra.completadas || [],
        insignias: compra.insignias || [],
        insignias_def: INSIGNIAS_DEF.map(i => ({ id: i.id, emoji: i.emoji, nombre: i.nombre, desc: i.desc })),
      });
    }

    if (accion === 'recuperar_acceso') {
      if (req.method !== 'POST') return res.status(405).end();
      const email = str(body.email, 200).toLowerCase();
      if (!emailOk(email)) return res.status(400).json({ error: 'Correo inválido' });
      if (!limitar('recuperar:' + ipDe(req), 5, 30 * 60_000) || !limitar('recuperar:' + email, 3, 30 * 60_000)) return res.json({ ok: true });
      const [neg] = await db(`clientes_sistema?booking_slug=eq.${enc(str(body.negocio, 120))}&select=id,nombre_negocio,booking_slug&limit=1`) || [];
      if (neg) {
        const [curso] = await db(`cursos?cliente_id=eq.${enc(neg.id)}&slug=eq.${enc(str(body.curso, 120))}&select=id,titulo&limit=1`) || [];
        if (curso) {
          const [compra] = await db(`curso_compras?curso_id=eq.${enc(curso.id)}&email=eq.${enc(email)}&estado=in.(pagado,manual)&select=*&order=created_at.desc&limit=1`) || [];
          if (compra) await emitirAcceso(compra, curso, neg);
        }
      }
      return res.json({ ok: true }); // misma respuesta exista o no (no revela compras)
    }

    // ───────────── SUPERADMIN ─────────────
    if (accion === 'sa_listar' || accion === 'sa_toggle') {
      if (!verifySa(req.headers['x-sa-token'])) return res.status(401).json({ error: 'No autorizado' });
      if (accion === 'sa_listar') {
        const [mods, clis] = await Promise.all([
          db('cursos_modulo?select=cliente_id,activo,solicitado_at,activado_at'),
          db('clientes_sistema?select=id,nombre_negocio,email,plan&order=nombre_negocio.asc'),
        ]);
        const porId = Object.fromEntries(mods.map(m => [m.cliente_id, m]));
        return res.json({ clientes: clis.map(c => ({ id: c.id, nombre: c.nombre_negocio, email: c.email, plan: c.plan, ...(porId[c.id] || { activo: false }) })) });
      }
      const cid = String(body.cliente_id || '');
      if (!isUuid(cid)) return res.status(400).json({ error: 'cliente_id inválido' });
      const activo = !!body.activo;
      await db('cursos_modulo?on_conflict=cliente_id', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ cliente_id: cid, activo, ...(activo ? { activado_at: new Date().toISOString() } : {}), updated_at: new Date().toISOString() })
      });
      if (activo) {
        const neg = await negocio(cid);
        if (neg?.email) enviarEmail({
          to: neg.email, subject: 'Tu módulo de Cursos está activo',
          html: `<div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:auto;padding:24px"><h2 style="font-size:18px;color:#1a1a2e">¡Ya puedes crear y vender cursos!</h2><p style="font-size:14px;color:#6b7280">Hola ${he(neg.nombre_negocio)}, activamos el módulo de Cursos en tu cuenta. Crea tu primer curso con ayuda de la IA en minutos.</p><a href="${BASE_URL}/cursos" style="display:inline-block;padding:11px 24px;background:#6C5CE4;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">Crear mi primer curso →</a></div>`
        }).catch(() => {});
      }
      return res.json({ ok: true, activo });
    }

    // ───────────── PANEL DEL PROFESIONAL ─────────────
    const ses = sesionNegocio(req);
    if (!ses) return res.status(401).json({ error: 'Sesión expirada' });
    const cid = ses.cliente_id;
    const mod = await moduloActivo(cid);

    if (accion === 'estado') {
      const neg = await negocio(cid, ',metodos_pago');
      return res.json({ activo: !!mod.activo, solicitado_at: mod.solicitado_at || null, booking_slug: neg?.booking_slug || '', mp_conectado: !!neg?.metodos_pago?.mp_access_token, negocio: neg?.nombre_negocio || '' });
    }

    if (accion === 'solicitar') {
      if (req.method !== 'POST') return res.status(405).end();
      if (mod.activo) return res.json({ ok: true, activo: true });
      await db('cursos_modulo?on_conflict=cliente_id', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ cliente_id: cid, solicitado_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      });
      if (!mod.solicitado_at) {
        const neg = await negocio(cid);
        await enviarEmail({
          to: 'contacto@attempo.cl', subject: `Solicitud módulo Cursos — ${neg?.nombre_negocio || cid}`,
          html: `<div style="font-family:Inter,Arial,sans-serif;padding:24px"><h2 style="font-size:18px">Un cliente quiere el módulo de Cursos</h2><p>${he(neg?.nombre_negocio || '')} (${he(neg?.email || '')})<br>cliente_id: ${he(cid)}</p><p>Actívalo desde el superadmin → Cursos.</p></div>`
        });
      }
      return res.json({ ok: true, solicitado: true });
    }

    if (!mod.activo) return res.status(402).json({ error: 'El módulo de Cursos no está activo en tu plan.', modulo_inactivo: true });

    if (accion === 'listar') {
      const cursos = await db(`cursos?cliente_id=eq.${enc(cid)}&estado=neq.archivado&select=id,slug,titulo,subtitulo,precio,estado,updated_at&order=updated_at.desc`);
      const compras = cursos.length ? await db(`curso_compras?cliente_id=eq.${enc(cid)}&estado=in.(pagado,manual)&select=curso_id,monto,estado`) : [];
      const lecs = cursos.length ? await db(`curso_lecciones?cliente_id=eq.${enc(cid)}&select=curso_id`) : [];
      return res.json({
        cursos: cursos.map(c => {
          const cc = compras.filter(x => x.curso_id === c.id);
          return { ...c, lecciones: lecs.filter(l => l.curso_id === c.id).length, alumnos: cc.length, ingresos: cc.filter(x => x.estado === 'pagado').reduce((s, x) => s + (x.monto || 0), 0) };
        })
      });
    }

    if (accion === 'curso') {
      const curso = await cursoPropio(String(req.query.id || ''), cid);
      if (!curso) return res.status(404).json({ error: 'Curso no encontrado' });
      const lecciones = await db(`curso_lecciones?curso_id=eq.${enc(curso.id)}&select=*&order=orden.asc`);
      const alumnos = await db(`curso_compras?curso_id=eq.${enc(curso.id)}&estado=in.(pagado,manual)&select=id,nombre,email,telefono,monto,estado,completadas,insignias,ultimo_acceso,created_at&order=created_at.desc`);
      return res.json({ curso, lecciones, alumnos });
    }

    if (accion === 'guardar_curso') {
      if (req.method !== 'POST') return res.status(405).end();
      const datos = limpiarCurso(body.curso || {});
      if (!datos.titulo) return res.status(400).json({ error: 'El curso necesita un título' });
      let curso;
      if (body.curso?.id) {
        const actual = await cursoPropio(String(body.curso.id), cid);
        if (!actual) return res.status(404).json({ error: 'Curso no encontrado' });
        if (body.curso.slug != null) datos.slug = await slugLibre(cid, body.curso.slug || datos.titulo, actual.id);
        [curso] = await db(`cursos?id=eq.${enc(actual.id)}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ ...datos, updated_at: new Date().toISOString() }) });
      } else {
        datos.slug = await slugLibre(cid, datos.titulo);
        [curso] = await db('cursos', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ ...datos, cliente_id: cid }) });
        // Lecciones iniciales (p. ej. temario generado por IA)
        if (Array.isArray(body.lecciones) && body.lecciones.length) {
          const filas = body.lecciones.slice(0, 60).map((l, i) => ({ ...limpiarLeccion(l), es_preview: i === 0, curso_id: curso.id, cliente_id: cid, orden: i }));
          await db('curso_lecciones', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(filas) });
        }
      }
      return res.json({ ok: true, curso });
    }

    if (accion === 'eliminar_curso') {
      if (req.method !== 'POST') return res.status(405).end();
      const curso = await cursoPropio(String(body.id || ''), cid);
      if (!curso) return res.status(404).json({ error: 'Curso no encontrado' });
      const ventas = await db(`curso_compras?curso_id=eq.${enc(curso.id)}&estado=in.(pagado,manual)&select=id&limit=1`);
      if (ventas.length) {
        // Con alumnos: se archiva (deja de venderse) pero los alumnos mantienen su acceso.
        await db(`cursos?id=eq.${enc(curso.id)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ estado: 'archivado', updated_at: new Date().toISOString() }) });
        return res.json({ ok: true, archivado: true });
      }
      await db(`cursos?id=eq.${enc(curso.id)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
      return res.json({ ok: true, eliminado: true });
    }

    if (accion === 'guardar_leccion') {
      if (req.method !== 'POST') return res.status(405).end();
      const l = body.leccion || {};
      const curso = await cursoPropio(String(l.curso_id || ''), cid);
      if (!curso) return res.status(404).json({ error: 'Curso no encontrado' });
      const datos = limpiarLeccion(l);
      let leccion;
      if (l.id) {
        if (!isUuid(String(l.id))) return res.status(400).json({ error: 'Lección inválida' });
        [leccion] = await db(`curso_lecciones?id=eq.${enc(l.id)}&curso_id=eq.${enc(curso.id)}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ ...datos, updated_at: new Date().toISOString() }) });
        if (!leccion) return res.status(404).json({ error: 'Lección no encontrada' });
      } else {
        const ult = await db(`curso_lecciones?curso_id=eq.${enc(curso.id)}&select=orden&order=orden.desc&limit=1`);
        [leccion] = await db('curso_lecciones', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ ...datos, curso_id: curso.id, cliente_id: cid, orden: (ult[0]?.orden ?? -1) + 1 }) });
      }
      db(`cursos?id=eq.${enc(curso.id)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ updated_at: new Date().toISOString() }) }).catch(() => {});
      return res.json({ ok: true, leccion });
    }

    if (accion === 'eliminar_leccion') {
      if (req.method !== 'POST') return res.status(405).end();
      if (!isUuid(String(body.id || ''))) return res.status(400).json({ error: 'Lección inválida' });
      await db(`curso_lecciones?id=eq.${enc(body.id)}&cliente_id=eq.${enc(cid)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
      return res.json({ ok: true });
    }

    if (accion === 'reordenar') {
      if (req.method !== 'POST') return res.status(405).end();
      const curso = await cursoPropio(String(body.curso_id || ''), cid);
      if (!curso) return res.status(404).json({ error: 'Curso no encontrado' });
      const ids = (Array.isArray(body.orden) ? body.orden : []).filter(isUuid).slice(0, 100);
      await Promise.all(ids.map((id, i) => db(`curso_lecciones?id=eq.${enc(id)}&curso_id=eq.${enc(curso.id)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ orden: i }) })));
      return res.json({ ok: true });
    }

    if (accion === 'ia_estructura' || accion === 'ia_leccion') {
      if (req.method !== 'POST') return res.status(405).end();
      if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'IA no configurada' });
      if (!limitar('ia:' + cid, 40, 60 * 60_000)) return res.status(429).json({ error: 'Llegaste al límite de generaciones por hora. Intenta en un rato.' });
      try {
        if (accion === 'ia_estructura') {
          const tema = str(body.tema, 500);
          if (tema.length < 4) return res.status(400).json({ error: 'Cuéntale a la IA de qué trata tu curso' });
          const propuesta = await iaEstructura({
            tema, publico: str(body.publico, 300), profesion: str(body.profesion, 120), nivel: str(body.nivel, 40),
            tono: str(body.tono, 80), notas: str(body.notas, 1000),
            n_lecciones: Math.max(3, Math.min(12, parseInt(body.n_lecciones) || 6)),
          });
          return res.json({ ok: true, propuesta });
        }
        const curso = await cursoPropio(String(body.curso_id || ''), cid);
        if (!curso) return res.status(404).json({ error: 'Curso no encontrado' });
        const otras = await db(`curso_lecciones?curso_id=eq.${enc(curso.id)}&select=id,titulo&order=orden.asc`);
        const contenido = await iaLeccion({
          curso, otras,
          leccion: { titulo: str(body.titulo, 200), resumen: str(body.resumen, 1000) },
          instruccion: str(body.instruccion, 600),
        });
        return res.json({ ok: true, contenido });
      } catch (e) {
        if (e.code === 'refusal') return res.status(422).json({ error: 'La IA no pudo generar este contenido. Prueba reformulando el tema.' });
        console.error('cursos IA:', e?.status, e?.message);
        return res.status(502).json({ error: 'La IA no respondió a tiempo. Intenta de nuevo.' });
      }
    }

    if (accion === 'url_subida') {
      if (req.method !== 'POST') return res.status(405).end();
      const leccionId = str(body.leccion_id, 36);
      const nombre = str(body.nombre, 200).replace(/[^a-zA-Z0-9.\-_áéíóúüñÁÉÍÓÚÜÑ ]/g, '').trim().replace(/\s+/g, '_') || 'archivo';
      if (!isUuid(leccionId) || !nombre) return res.status(400).json({ error: 'Datos inválidos' });
      const rows = await db(`curso_lecciones?id=eq.${enc(leccionId)}&cliente_id=eq.${enc(cid)}&select=id&limit=1`);
      if (!rows?.length) return res.status(404).json({ error: 'Lección no encontrada' });
      const BUCKET = 'cursos-archivos';
      const KEY = process.env.SUPABASE_SERVICE_KEY;
      // Crear bucket si no existe (409 = ya existe, se ignora)
      await fetch(`${SUPABASE_URL}/storage/v1/bucket`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: BUCKET, name: BUCKET, public: true })
      }).catch(() => {});
      const path = `${cid}/${leccionId}/${Date.now()}-${encodeURIComponent(nombre)}`;
      const signR = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/upload/${BUCKET}/${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }
      });
      if (!signR.ok) { console.error('cursos url_subida', signR.status, await signR.text()); return res.status(502).json({ error: 'No se pudo preparar la subida del archivo' }); }
      const { url } = await signR.json();
      return res.json({ ok: true, upload_url: `${SUPABASE_URL}${url}`, url_publica: `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${path}` });
    }

    if (accion === 'alumno_manual' || accion === 'reenviar_acceso') {
      if (req.method !== 'POST') return res.status(405).end();
      const neg = await negocio(cid);
      if (accion === 'alumno_manual') {
        const curso = await cursoPropio(String(body.curso_id || ''), cid);
        if (!curso) return res.status(404).json({ error: 'Curso no encontrado' });
        const nombre = str(body.nombre, 120), email = str(body.email, 200).toLowerCase();
        if (!nombre || !emailOk(email)) return res.status(400).json({ error: 'Nombre y correo válido son obligatorios' });
        const [compra] = await db('curso_compras', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ curso_id: curso.id, cliente_id: cid, nombre, email, telefono: str(body.telefono, 30), monto: 0, estado: 'manual' }) });
        const r = await emitirAcceso(compra, curso, neg);
        return res.json({ ok: true, email_enviado: r.ok, link: r.link });
      }
      if (!isUuid(String(body.compra_id || ''))) return res.status(400).json({ error: 'Alumno inválido' });
      const [compra] = await db(`curso_compras?id=eq.${enc(body.compra_id)}&cliente_id=eq.${enc(cid)}&estado=in.(pagado,manual)&select=*&limit=1`) || [];
      if (!compra) return res.status(404).json({ error: 'Alumno no encontrado' });
      const [curso] = await db(`cursos?id=eq.${enc(compra.curso_id)}&select=id,titulo&limit=1`);
      const r = await emitirAcceso(compra, curso, neg);
      return res.json({ ok: true, email_enviado: r.ok, link: r.link });
    }

    if (accion === 'enviar_recordatorio') {
      if (req.method !== 'POST') return res.status(405).end();
      if (!isUuid(String(body.compra_id || ''))) return res.status(400).json({ error: 'Alumno inválido' });
      const [compra] = await db(`curso_compras?id=eq.${enc(body.compra_id)}&cliente_id=eq.${enc(cid)}&estado=in.(pagado,manual)&select=*&limit=1`) || [];
      if (!compra) return res.status(404).json({ error: 'Alumno no encontrado' });
      const [cursoBus] = await db(`cursos?id=eq.${enc(compra.curso_id)}&select=id,titulo&limit=1`) || [];
      if (!cursoBus) return res.status(404).json({ error: 'Curso no encontrado' });
      const totalLecs = await db(`curso_lecciones?curso_id=eq.${enc(compra.curso_id)}&select=id`);
      const total = totalLecs.length;
      const pct = total > 0 ? Math.round((compra.completadas || []).length / total * 100) : 0;
      const neg = await negocio(cid);
      const r = await emitirRecordatorio({ compra, curso: cursoBus, neg, pct });
      if (r.ok) {
        const ep = [...(compra.emails_progreso || []), { tipo: 'manual', enviado_at: new Date().toISOString() }];
        db(`curso_compras?id=eq.${enc(compra.id)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ emails_progreso: ep }) }).catch(() => {});
      }
      return res.json({ ok: r.ok, email_enviado: r.ok });
    }

    return res.status(400).json({ error: 'Acción no válida' });
  } catch (e) {
    console.error('cursos error:', accion, e.message);
    return res.status(500).json({ error: 'Error interno' });
  }
}

export async function procesarCorreosCursos() {
  const enviados = [];
  const ahora = Date.now();
  try {
    const mods = await db('cursos_modulo?activo=eq.true&select=cliente_id');
    for (const mod of mods) {
      try {
        const cid = mod.cliente_id;
        const [cliEst] = await db(`clientes_sistema?id=eq.${enc(cid)}&select=activo,plan,fecha_expiracion&limit=1`) || [];
        if (!cliEst || cuentaBloqueada(cliEst)) continue;
        const cursosList = await db(`cursos?cliente_id=eq.${enc(cid)}&estado=eq.publicado&select=id,titulo`);
        if (!cursosList.length) continue;
        const neg = await negocio(cid);
        for (const curso of cursosList) {
          const totalLecs = await db(`curso_lecciones?curso_id=eq.${enc(curso.id)}&select=id`);
          const total = totalLecs.length;
          if (!total) continue;
          const alumnos = await db(`curso_compras?curso_id=eq.${enc(curso.id)}&estado=in.(pagado,manual)&select=id,nombre,email,completadas,ultimo_acceso,emails_progreso,created_at&limit=100`);
          for (const a of alumnos) {
            if (enviados.length >= 50) break;
            const pctN = (a.completadas || []).length / total;
            if (pctN >= 1) continue;
            const ultimoTs = a.ultimo_acceso ? new Date(a.ultimo_acceso).getTime() : new Date(a.created_at).getTime();
            const diasInactivo = (ahora - ultimoTs) / 86_400_000;
            if (diasInactivo < 7 || diasInactivo > 30) continue;
            const eps = a.emails_progreso || [];
            const ultimo = eps.filter(e => e.tipo === 'cron').sort((x, y) => y.enviado_at.localeCompare(x.enviado_at))[0];
            if (ultimo && (ahora - new Date(ultimo.enviado_at).getTime()) / 86_400_000 < 10) continue;
            const pct = Math.round(pctN * 100);
            const r = await emitirRecordatorio({ compra: a, curso, neg, pct });
            if (r.ok) {
              const ep = [...eps, { tipo: 'cron', enviado_at: new Date().toISOString() }];
              db(`curso_compras?id=eq.${enc(a.id)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ emails_progreso: ep }) }).catch(() => {});
              enviados.push({ email: a.email, curso: curso.titulo });
            }
          }
        }
      } catch (e) { console.error('procesarCorreosCursos cliente:', e.message); }
    }
  } catch (e) { console.error('procesarCorreosCursos error:', e.message); }
  return { enviados };
}
