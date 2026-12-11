// Prueba gratuita: correos de acompañamiento + token para pagar el plan sin sesión.
// Lo usan api/send-email.js (cron diario), api/login.js y api/flow.js.
import crypto from 'crypto';

const SUPABASE_URL = 'https://xztqawulvrtjvtfixofy.supabase.co';
const BASE_URL     = (process.env.BASE_URL || 'https://app.attempo.cl').trim().replace(/\/$/, '');
const WA_ATTEMPO   = 'https://wa.me/56957285407';

// Precios netos (sin IVA). Deben coincidir con _GP_PRECIOS de admin.html.
export const PRECIOS_PLAN = {
  inicio:     { mensual: 24990,  anual: 239900  },
  pro:        { mensual: 44990,  anual: 431900  },
  clinica_ia: { mensual: 119990, anual: 1151900 },
};
export const IVA = 1.19;

export function montoPlanConIva(tipoPlan, periodo) {
  const p = PRECIOS_PLAN[tipoPlan];
  if (!p || !p[periodo]) return null;
  return Math.round(p[periodo] * IVA);
}

// ── Token de pago ───────────────────────────────────────────────────────────
// Solo sirve para generar el link de pago del plan de ESE negocio.
// Se firma con una clave derivada para que nunca valga como token de sesión.
function _clavePago() {
  const s = process.env.SESSION_SECRET;
  return s ? crypto.createHmac('sha256', s).update('attempo:pago-plan:v1').digest() : null;
}

export function firmarTokenPago(clienteId, ttlMs = 2 * 60 * 60 * 1000) {
  const k = _clavePago();
  if (!k || !/^[0-9a-f-]{36}$/i.test(clienteId || '')) return null;
  const exp = Date.now() + ttlMs;
  const sig = crypto.createHmac('sha256', k).update(`${clienteId}.${exp}`).digest('base64url');
  return `${clienteId}.${exp}.${sig}`;
}

export function verificarTokenPago(token) {
  const k = _clavePago();
  if (!k || typeof token !== 'string') return null;
  const [cid, exp, sig] = token.split('.');
  if (!cid || !exp || !sig || !/^[0-9a-f-]{36}$/i.test(cid)) return null;
  if (!(Date.now() < parseInt(exp, 10))) return null;
  const esperado = crypto.createHmac('sha256', k).update(`${cid}.${exp}`).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(esperado);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return cid;
}

export function linkPagoPlan(clienteId, estado = 'vencida') {
  const t = firmarTokenPago(clienteId, 10 * 24 * 60 * 60 * 1000); // 10 días, para links en correos
  return t ? `${BASE_URL}/trial-expirada?estado=${estado}#t=${t}` : `${BASE_URL}/login`;
}

// ── Plantilla de correo ─────────────────────────────────────────────────────
function he(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function boton(href, texto, color = '#6C5CE4') {
  return `<a href="${he(href)}" style="display:inline-block;padding:14px 30px;background:${color};color:#fff;text-decoration:none;border-radius:10px;font-size:15px;font-weight:600">${texto}</a>`;
}

function plantilla({ titulo, cuerpo, cta, ctaSecundario = '' }) {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#f5f3ff;font-family:Inter,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f3ff;padding:40px 20px"><tr><td align="center">
<table width="520" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(108,92,228,0.10)">
<tr><td style="background:#6C5CE4;padding:24px 32px;text-align:center">
  <img src="${BASE_URL}/logo_attempo.png" alt="attempo" height="34" style="display:block;margin:0 auto 6px">
  <p style="margin:0;color:rgba(255,255,255,0.85);font-size:13px">Todo a tu tiempo</p>
</td></tr>
<tr><td style="padding:32px">
  <h2 style="margin:0 0 14px;color:#1a1a2e;font-size:21px;line-height:1.35">${titulo}</h2>
  <div style="color:#4b5563;font-size:15px;line-height:1.65">${cuerpo}</div>
  <div style="text-align:center;margin-top:26px">${cta}</div>
  ${ctaSecundario ? `<div style="text-align:center;margin-top:14px;font-size:13px;color:#6b7280">${ctaSecundario}</div>` : ''}
</td></tr>
<tr><td style="background:#f9f8ff;padding:16px 32px;text-align:center;border-top:1px solid #ede9fe">
  <p style="margin:0;color:#9ca3af;font-size:12px">attempo · <a href="mailto:contacto@attempo.cl" style="color:#9ca3af">contacto@attempo.cl</a></p>
</td></tr>
</table></td></tr></table></body></html>`;
}

function lista(items) {
  return `<ul style="padding-left:20px;margin:12px 0">${items.map(i => `<li style="margin-bottom:6px">${i}</li>`).join('')}</ul>`;
}

const waLink = (txt) => `${WA_ATTEMPO}?text=${encodeURIComponent(txt)}`;
const ADMIN  = `${BASE_URL}/admin`;

// ── Contenido de cada correo ────────────────────────────────────────────────
// ctx: { nombre, negocio, slug, faltantes[], citas, clienteId }
export const CORREOS_TRIAL = {
  dia1: (c) => ({
    asunto: `${c.nombre}, deja attempo listo en 10 minutos`,
    html: plantilla({
      titulo: `¡Bienvenido a attempo, ${he(c.nombre)}! 👋`,
      cuerpo: c.faltantes.length
        ? `<p>Para que tus pacientes puedan reservar solos, te faltan solo estos pasos:</p>${lista(c.faltantes.map(he))}<p>En el panel encontrarás la guía de "Primeros pasos" que te lleva a cada uno.</p>`
        : `<p>Ya tienes todo configurado. 🎉 El siguiente paso es compartir tu link de reservas para recibir tu primera cita.</p>`,
      cta: boton(ADMIN, 'Completar mi configuración →'),
      ctaSecundario: `¿Prefieres que lo hagamos juntos? <a href="${waLink('Hola, quiero ayuda para configurar attempo')}" style="color:#6C5CE4">Agenda 30 min con nosotros</a>`,
    }),
  }),

  dia3: (c) => {
    const link = c.slug ? `${BASE_URL}/${c.slug}` : null;
    return c.citas > 0 ? {
      asunto: `${c.nombre}, ya estás recibiendo reservas 🙌`,
      html: plantilla({
        titulo: `Vas muy bien, ${he(c.nombre)}`,
        cuerpo: `<p>Ya tienes <strong>${c.citas} ${c.citas === 1 ? 'cita' : 'citas'}</strong> en attempo. Para sacarle aún más provecho:</p>${lista([
          'Revisa que los <strong>recordatorios automáticos</strong> estén activos (bajan las inasistencias).',
          'Pon tu link de reservas en la bio de Instagram y en tu WhatsApp.',
          'Si cobras por adelantado, configura tus métodos de pago en Configuración → Pagos.',
        ])}`,
        cta: boton(ADMIN, 'Ir a mi panel →'),
      }),
    } : {
      asunto: `${c.nombre}, comparte tu link y recibe tu primera reserva`,
      html: plantilla({
        titulo: 'Tu agenda online ya está lista 📅',
        cuerpo: `<p>Tus pacientes pueden reservar solos, a cualquier hora, desde este link:</p>
          ${link ? `<p style="text-align:center;margin:18px 0"><a href="${he(link)}" style="font-size:16px;font-weight:700;color:#6C5CE4">${he(link.replace(/^https?:\/\//, ''))}</a></p>` : ''}
          <p>Ideas para compartirlo hoy:</p>${lista([
            'En la bio de tu Instagram.',
            'En tu estado de WhatsApp o como respuesta rápida.',
            'Imprime el código QR (Bandeja → Canales) y déjalo en tu consulta.',
          ])}${c.faltantes.length ? `<p style="font-size:13px;color:#6b7280">Antes, recuerda completar: ${c.faltantes.map(he).join(', ')}.</p>` : ''}`,
        cta: boton(link || ADMIN, link ? 'Ver mi página de reservas →' : 'Ir a mi panel →'),
      }),
    };
  },

  dia7: (c) => ({
    asunto: `${c.nombre}, vas en la mitad de tu prueba`,
    html: plantilla({
      titulo: 'Mitad de camino ⏱',
      cuerpo: `<p>Llevas una semana con attempo${c.citas ? ` y ya registraste <strong>${c.citas} ${c.citas === 1 ? 'cita' : 'citas'}</strong>` : ''}.</p>
        <p>Si algo no te ha quedado claro, o quieres conectar tu WhatsApp e Instagram para que el asistente responda y agende por ti, te ayudamos en una videollamada de 30 minutos, sin costo.</p>`,
      cta: boton(waLink('Hola, quiero agendar la sesión de 30 min para configurar attempo'), 'Agendar sesión de 30 min →', '#25D366'),
      ctaSecundario: `<a href="${ADMIN}" style="color:#6C5CE4">Ir a mi panel</a>`,
    }),
  }),

  porVencer: (c) => ({
    asunto: `${c.nombre}, tu prueba de attempo vence en 2 días`,
    html: plantilla({
      titulo: `Tu prueba vence en 2 días`,
      cuerpo: `<p>Elige tu plan ahora para seguir recibiendo reservas sin interrupciones. Tu configuración${c.citas ? ` y tus ${c.citas} citas` : ''} se mantienen tal cual.</p>`,
      cta: boton(linkPagoPlan(c.clienteId, 'por-vencer'), 'Elegir mi plan →'),
      ctaSecundario: `¿Dudas? <a href="${waLink('Hola, tengo dudas sobre los planes de attempo')}" style="color:#6C5CE4">Escríbenos por WhatsApp</a>`,
    }),
  }),

  vencida: (c) => ({
    asunto: `${c.nombre}, tu prueba terminó (tus datos siguen guardados)`,
    html: plantilla({
      titulo: 'Tu prueba gratuita terminó',
      cuerpo: `<p>Tu cuenta y todo lo que configuraste siguen guardados. Activa tu plan y vuelves a usar attempo al instante, en el mismo punto donde quedaste.</p>`,
      cta: boton(linkPagoPlan(c.clienteId, 'vencida'), 'Activar mi plan →'),
      ctaSecundario: `¿Necesitas más tiempo o tienes dudas? <a href="${waLink('Hola, mi prueba de attempo terminó y tengo dudas')}" style="color:#6C5CE4">Escríbenos por WhatsApp</a>`,
    }),
  }),

  primeraReserva: (c) => ({
    asunto: `🎉 ${c.nombre}, ¡recibiste tu primera reserva en attempo!`,
    html: plantilla({
      titulo: '¡Tu primera reserva! 🎉',
      cuerpo: `<p>${he(c.negocio || 'Tu consulta')} ya tiene su primera cita en attempo. Así se ve tu agenda funcionando sola.</p>
        <p>Siguiente paso recomendado: activa los recordatorios automáticos para que tus pacientes no falten.</p>`,
      cta: boton(ADMIN, 'Ver mi agenda →'),
    }),
  }),
};

// ── Proceso diario (cron) ───────────────────────────────────────────────────
function isoDia(offsetDias = 0) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDias);
  return d.toISOString().split('T')[0];
}

function diasEntre(desdeIso, hastaIso) {
  return Math.round((Date.parse(hastaIso + 'T00:00:00Z') - Date.parse(desdeIso + 'T00:00:00Z')) / 86400000);
}

// Devuelve qué correo de calendario le toca hoy a un cliente demo (o null).
export function correoDelDia(cli, hoy = isoDia(0)) {
  const exp = cli.fecha_expiracion;
  if (!exp) return null;
  const inicio = cli.fecha_inicio || isoDia(-14 + diasEntre(hoy, exp)); // fallback: 14 días antes de vencer
  const dia = diasEntre(inicio, hoy);           // 1 = día siguiente al registro
  const restantes = diasEntre(hoy, exp);        // 2 = vence en 2 días, -1 = venció ayer
  if (restantes === -1) return 'vencida';
  if (restantes === 2)  return 'porVencer';
  if (restantes < 2)    return null;
  if (dia === 1) return 'dia1';
  if (dia === 3) return 'dia3';
  if (dia === 7) return 'dia7';
  return null;
}

async function contextoCliente(cli, sh) {
  const [rEsp, rCitas] = await Promise.all([
    fetch(`${SUPABASE_URL}/rest/v1/especialistas?cliente_id=eq.${cli.id}&activo=eq.true&select=id&limit=1`, { headers: sh }),
    fetch(`${SUPABASE_URL}/rest/v1/citas?cliente_id=eq.${cli.id}&select=id&limit=1`, { headers: { ...sh, Prefer: 'count=exact' } }),
  ]);
  const esps  = await rEsp.json().catch(() => []);
  const rango = rCitas.headers.get('content-range') || '';
  const citas = parseInt(rango.split('/')[1], 10) || 0;
  const horario = cli.horario_negocio || {};
  const faltantes = [];
  if (!Array.isArray(esps) || !esps.length)                        faltantes.push('Agregar un profesional');
  if (!Array.isArray(cli.servicios) || !cli.servicios.length)      faltantes.push('Crear tus servicios con precio y duración');
  if (!Object.keys(horario).some(d => horario[d]?.activo))         faltantes.push('Configurar tus horarios de atención');
  const nombre = (cli.contacto_nombre || '').trim().split(' ')[0] || 'Hola';
  return { clienteId: cli.id, nombre, negocio: cli.nombre_negocio, slug: cli.booking_slug, faltantes, citas };
}

// ── Anti-spam ────────────────────────────────────────────────────────────────
// Tres capas para que un correo de la prueba nunca salga repetido:
//  1. Registro en base de datos (tabla email_envios, clave única): se reserva la
//     clave ANTES de enviar; si ya existe, no se envía. Funciona aunque el cron se
//     llame muchas veces, desde varias instancias o con la ventana mal configurada.
//  2. Clave de idempotencia de Resend (24 h), como respaldo si la tabla no existe.
//  3. Freno de emergencia: máximo MAX_TRIAL_POR_CORRIDA correos por ejecución y
//     máximo MAX_TRIAL_POR_DIA a una misma persona en 24 h; si se supera, se
//     detiene y se avisa al equipo.
export const MAX_TRIAL_POR_CORRIDA = 60;
export const MAX_TRIAL_POR_DIA     = 2;

// Reserva la clave. true = reservada (se puede enviar), false = ya existía,
// null = la tabla no está disponible (se sigue solo con la idempotencia de Resend).
async function reservarEnvio(sh, clave, { cliente_id, email, tipo }) {
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/email_envios`, {
      method: 'POST',
      headers: { ...sh, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ clave, cliente_id, email, tipo }),
    });
    if (r.ok) return true;
    if (r.status === 409) return false;
    console.error('email_envios: no se pudo reservar', r.status);
    return null;
  } catch (e) {
    console.error('email_envios: error', e.message);
    return null;
  }
}

async function liberarEnvio(sh, clave) {
  await fetch(`${SUPABASE_URL}/rest/v1/email_envios?clave=eq.${encodeURIComponent(clave)}`, {
    method: 'DELETE', headers: sh,
  }).catch(() => {});
}

// Cuántos correos de la prueba recibió este email en las últimas 24 h (null = desconocido).
async function enviosUltimas24h(sh, email) {
  try {
    const desde = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/email_envios?email=eq.${encodeURIComponent(email)}&tipo=like.trial*&created_at=gte.${desde}&select=clave`,
      { headers: { ...sh, Prefer: 'count=exact', Range: '0-0' } }
    );
    if (!r.ok) return null;
    return parseInt((r.headers.get('content-range') || '').split('/')[1], 10) || 0;
  } catch { return null; }
}

async function alertarEquipo(asunto, detalle) {
  const to = process.env.DEMO_ALERT_EMAIL || 'cesarsalinasmunoz@gmail.com';
  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'attempo <contacto@attempo.cl>', to: [to], subject: `⚠️ ${asunto}`,
      html: `<p style="font-family:Arial,sans-serif;font-size:14px">${detalle}</p>`,
    }),
  }).catch(() => {});
}

async function enviar(to, { asunto, html }, idemKey) {
  const headers = { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' };
  if (idemKey) headers['Idempotency-Key'] = idemKey.slice(0, 256);
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers,
    body: JSON.stringify({ from: 'attempo <contacto@attempo.cl>', to: [to], subject: asunto, html }),
  });
  if (r.status === 409) return false;
  if (!r.ok) throw new Error(`Resend ${r.status}`);
  return true;
}

// Envío protegido por las tres capas. Devuelve 'enviado' | 'duplicado' | 'limite'.
async function enviarUnaVez(sh, cli, tipo, correo, clave) {
  const email = String(cli.email).trim().toLowerCase();
  const n = await enviosUltimas24h(sh, email);
  if (n !== null && n >= MAX_TRIAL_POR_DIA) {
    console.warn('trial_emails: límite diario alcanzado para', cli.id);
    return 'limite';
  }
  const reserva = await reservarEnvio(sh, clave, { cliente_id: cli.id, email, tipo: `trial:${tipo}` });
  if (reserva === false) return 'duplicado';
  try {
    const ok = await enviar(cli.email, correo, clave);
    return ok ? 'enviado' : 'duplicado';
  } catch (e) {
    if (reserva) await liberarEnvio(sh, clave);   // falló el envío: se puede reintentar
    throw e;
  }
}

// Ventana de envío en UTC: 11:00–11:59 (8:00–8:59 en Santiago). El cron de Vercel
// corre a las 11:00 UTC; fuera de esta ventana no se envía aunque alguien llame al cron.
export const VENTANA_TRIAL_UTC = { desde: 11, hasta: 12 };

// Corre en el cron de la mañana. Cada correo depende del día exacto de la prueba y
// se envía con una clave de idempotencia por cliente + correo + día, así que sale
// una sola vez aunque el cron se llame cada hora.
export async function procesarCorreosTrial(sh, { ahora = new Date() } = {}) {
  const enviados = [];
  if (!process.env.RESEND_API_KEY) return { enviados, omitido: 'sin RESEND_API_KEY' };
  if (process.env.TRIAL_EMAILS_OFF === '1') return { enviados, omitido: 'TRIAL_EMAILS_OFF' };
  // El cron corre a las 11:00 y 23:00 UTC: solo enviamos en la ventana de la mañana.
  const h = ahora.getUTCHours();
  if (h < VENTANA_TRIAL_UTC.desde || h >= VENTANA_TRIAL_UTC.hasta) return { enviados, omitido: 'fuera de ventana' };

  const hoy = ahora.toISOString().split('T')[0];
  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/clientes_sistema?plan=eq.demo&activo=eq.true&email=not.is.null` +
    `&fecha_expiracion=gte.${isoDia(-1)}` +
    `&select=id,email,contacto_nombre,nombre_negocio,booking_slug,fecha_inicio,fecha_expiracion,servicios,horario_negocio`,
    { headers: sh }
  );
  const clientes = await r.json().catch(() => []);
  if (!Array.isArray(clientes)) return { enviados };

  let limiteAlcanzado = false;
  for (const cli of clientes) {
    if (enviados.length >= MAX_TRIAL_POR_CORRIDA) { limiteAlcanzado = true; break; }
    try {
      let tipo  = correoDelDia(cli, hoy);
      const ctx = await contextoCliente(cli, sh);

      // Primera reserva: la cita más antigua del negocio se creó en las últimas 24 h.
      let esPrimera = false;
      if (ctx.citas > 0 && tipo !== 'vencida') {
        const rPri = await fetch(
          `${SUPABASE_URL}/rest/v1/citas?cliente_id=eq.${cli.id}&select=created_at&order=created_at.asc&limit=1`,
          { headers: sh }
        );
        const [pri] = await rPri.json().catch(() => []);
        const creada = pri?.created_at ? Date.parse(pri.created_at) : 0;
        esPrimera = !!creada && ahora.getTime() - creada < 24 * 60 * 60 * 1000;
      }
      // Un solo correo por día: la celebración reemplaza al de los días 1, 3 o 7.
      if (esPrimera && ['dia1', 'dia3', 'dia7'].includes(tipo)) tipo = null;

      if (tipo) {
        if (await enviarUnaVez(sh, cli, tipo, CORREOS_TRIAL[tipo](ctx), `trial/${cli.id}/${tipo}/${hoy}`) === 'enviado')
          enviados.push({ email: cli.email, tipo });
      }
      if (esPrimera) {
        // Sin fecha en la clave: la primera reserva se celebra una sola vez en la vida de la cuenta.
        if (await enviarUnaVez(sh, cli, 'primeraReserva', CORREOS_TRIAL.primeraReserva(ctx), `trial/${cli.id}/primeraReserva`) === 'enviado')
          enviados.push({ email: cli.email, tipo: 'primeraReserva' });
      }
    } catch (e) {
      console.error('trial_emails error:', cli.id, e.message);
    }
  }
  if (limiteAlcanzado) {
    await alertarEquipo(
      'Correos de prueba detenidos por límite de seguridad',
      `El cron de correos de prueba llegó al máximo de ${MAX_TRIAL_POR_CORRIDA} envíos en una sola ejecución y se detuvo. ` +
      `Clientes demo pendientes: ${clientes.length - enviados.length}. Revisa si hay un cron repetido o un error antes de subir el límite.`
    );
  }
  return { enviados, limiteAlcanzado };
}
