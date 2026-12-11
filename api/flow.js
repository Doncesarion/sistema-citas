import { mediosHabilitados } from '../lib/pagos.js';
import { sesionDeCuentaBloqueada, MSG_CUENTA_BLOQUEADA } from '../lib/cuenta.js';
import crypto from 'crypto';
import { verificarTokenPago, montoPlanConIva, PRECIOS_PLAN } from '../lib/trial.js';
import { loadP12, parseCaf, buildDteXml, signDte, wrapEnvioDte, sendToSii } from '../lib/dte.js';

const SUPABASE_URL    = 'https://xztqawulvrtjvtfixofy.supabase.co';
const FLOW_API_URL    = (process.env.FLOW_API_URL || 'https://www.flow.cl/api').trim().replace(/\/$/, '');
const BASE_URL        = (process.env.BASE_URL || 'https://app.attempo.cl').trim().replace(/\/$/, '');
const WEBPAY_INT_URL  = 'https://webpay3gint.transbank.cl/rswebpaytransaction/api/webpay/v1.2';
const WEBPAY_PROD_URL = 'https://webpay3g.transbank.cl/rswebpaytransaction/api/webpay/v1.2';
const KLAP_SAND_URL   = 'https://api-pasarela-sandbox.mcdesaqa.cl';
const KLAP_PROD_URL   = 'https://api.pasarela.multicaja.cl';

function verifySessionToken(token) {
  if (!token) return null;
  const secret = process.env.SESSION_SECRET;
  if (!secret) return null;
  const dot = token.lastIndexOf('.');
  if (dot === -1) return null;
  const payload = token.slice(0, dot);
  const sig     = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  try {
    const sigBuf = Buffer.from(sig, 'hex');
    const expBuf = Buffer.from(expected, 'hex');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  } catch { return null; }
  const parts = payload.split(':');
  if (parts.length < 3) return null;
  const [cliente_id, rol, expires] = parts;
  if (Date.now() > parseInt(expires)) return null;
  return { cliente_id, rol };
}

function verifySaToken(token) {
  if (!token) return false;
  const SA_SECRET = process.env.SA_SECRET;
  if (!SA_SECRET) return false;
  const dot = token.lastIndexOf('.');
  if (dot === -1) return false;
  const payload = token.slice(0, dot);
  const sig     = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', SA_SECRET).update(payload).digest('hex');
  try {
    const sigBuf = Buffer.from(sig, 'hex');
    const expBuf = Buffer.from(expected, 'hex');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return false;
  } catch { return false; }
  if (Date.now() > parseInt(payload)) return false;
  return true;
}

function flowSign(params, secret) {
  const keys = Object.keys(params).sort();
  const str = keys.map(k => k + params[k]).join('');
  return crypto.createHmac('sha256', secret || process.env.FLOW_SECRET_KEY).update(str).digest('hex');
}

function generateManageToken(cita_id) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) return '';
  const exp = Math.floor(Date.now() / 1000) + 90 * 24 * 3600;
  const hmac = crypto.createHmac('sha256', secret).update(`gestionar:${cita_id}:${exp}`).digest('hex').slice(0, 32);
  return `${hmac}.${exp.toString(36)}`;
}

function verifyManageToken(token, cita_id) {
  if (!token) return false;
  const secret = process.env.SESSION_SECRET;
  if (!secret) return false;
  // Formato nuevo: hmac.expiry_base36
  if (token.includes('.')) {
    const dot = token.lastIndexOf('.');
    const hmacPart = token.slice(0, dot);
    const expPart  = token.slice(dot + 1);
    const exp = parseInt(expPart, 36);
    if (isNaN(exp) || Math.floor(Date.now() / 1000) > exp) return false;
    const expected = crypto.createHmac('sha256', secret).update(`gestionar:${cita_id}:${exp}`).digest('hex').slice(0, 32);
    return hmacPart === expected;
  }
  // Formato legacy (sin expiración): aceptar por compatibilidad
  const legacy = crypto.createHmac('sha256', secret).update('gestionar:' + cita_id).digest('hex');
  return token === legacy;
}

function generateSubToken(cid, plan, monto, tipo_plan = '') {
  const secret = process.env.SESSION_SECRET;
  if (!secret) return '';
  const exp = Math.floor(Date.now() / 1000) + 72 * 3600;
  const hmac = crypto.createHmac('sha256', secret).update(`sub:${cid}:${plan}:${monto}:${tipo_plan}:${exp}`).digest('hex').slice(0, 24);
  return `${hmac}.${exp.toString(36)}`;
}

function verifySubToken(t, cid, plan, monto, tipo_plan = '') {
  if (!t) return false;
  const secret = process.env.SESSION_SECRET;
  if (!secret) return true;
  const dot = t.lastIndexOf('.');
  if (dot === -1) return false;
  const hmac = t.slice(0, dot);
  const exp = parseInt(t.slice(dot + 1), 36);
  if (isNaN(exp) || Math.floor(Date.now() / 1000) > exp) return false;
  const expected = crypto.createHmac('sha256', secret).update(`sub:${cid}:${plan}:${monto}:${tipo_plan}:${exp}`).digest('hex').slice(0, 24);
  try {
    const b1 = Buffer.from(hmac, 'hex'), b2 = Buffer.from(expected, 'hex');
    return b1.length === b2.length && crypto.timingSafeEqual(b1, b2);
  } catch { return false; }
}

function generateRecToken(cid, subtipo, codigo, monto) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) return '';
  const exp = Math.floor(Date.now() / 1000) + 72 * 3600;
  const hmac = crypto.createHmac('sha256', secret).update(`rec:${cid}:${subtipo}:${codigo}:${monto}:${exp}`).digest('hex').slice(0, 24);
  return `${hmac}.${exp.toString(36)}`;
}

function verifyRecToken(t, cid, subtipo, codigo, monto) {
  if (!t) return false;
  const secret = process.env.SESSION_SECRET;
  if (!secret) return true;
  const dot = t.lastIndexOf('.');
  if (dot === -1) return false;
  const hmac = t.slice(0, dot);
  const exp = parseInt(t.slice(dot + 1), 36);
  if (isNaN(exp) || Math.floor(Date.now() / 1000) > exp) return false;
  const expected = crypto.createHmac('sha256', secret).update(`rec:${cid}:${subtipo}:${codigo}:${monto}:${exp}`).digest('hex').slice(0, 24);
  try {
    const b1 = Buffer.from(hmac, 'hex'), b2 = Buffer.from(expected, 'hex');
    return b1.length === b2.length && crypto.timingSafeEqual(b1, b2);
  } catch { return false; }
}

function webpayHeaders(code, secret) {
  return { 'Tbk-Api-Key-Id': code, 'Tbk-Api-Key-Secret': secret, 'Content-Type': 'application/json' };
}

const flowWebhookRateLimit = new Map();

function htmlEscape(str) {
  if (!str && str !== 0) return '';
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function validateKlapApikey(headerApikey, order, apikey) {
  if (!apikey) return false;
  if (!headerApikey) return false;
  // Klap envía el API key directamente en el header apikey
  try {
    const a = Buffer.from(headerApikey);
    const b = Buffer.from(apikey);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch { return false; }
}

function emailPendientePagoHtml({ nombre_paciente, nombre_especialista, fechaFmt, hora, servicio, negocio_nombre, precio, payment_url, cita_id }) {
  const np  = htmlEscape(nombre_paciente);
  const ne  = htmlEscape(nombre_especialista || 'Profesional');
  const sv  = htmlEscape(servicio || 'Consulta');
  const nn  = htmlEscape(negocio_nombre || 'la clínica');
  const precioStr = precio
    ? '$' + Number(precio).toLocaleString('es-CL')
    : '';
  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f5f3ff;font-family:Inter,Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f3ff;padding:40px 20px;">
<tr><td align="center">
<table width="520" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(108,92,228,0.10);">
<tr><td style="background:#6C5CE4;padding:28px 32px;text-align:center;">
  <img src="${BASE_URL}/logo_attempo.png" alt="Attempo" height="36" style="display:block;margin:0 auto 8px;">
  <p style="margin:0;color:rgba(255,255,255,0.85);font-size:13px;">Todo a tu tiempo</p>
</td></tr>
<tr><td style="padding:32px;text-align:center;">
  <h2 style="margin:0 0 6px;color:#2d2d2d;font-size:20px;">Completa el pago de tu cita</h2>
  <p style="margin:0 0 24px;color:#6b7280;font-size:14px;">Hola <strong>${np}</strong>, tu hora está reservada. Solo falta el pago para confirmarla.</p>
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f3ff;border-radius:12px;padding:20px;margin-bottom:24px;">
    <tr><td style="padding:6px 0;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Centro</span><br><span style="color:#2d2d2d;font-size:15px;">${nn}</span></td></tr>
    <tr><td style="padding:6px 0;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Profesional</span><br><span style="color:#2d2d2d;font-size:15px;">${ne}</span></td></tr>
    <tr><td style="padding:6px 0;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Fecha</span><br><span style="color:#2d2d2d;font-size:15px;">${htmlEscape(fechaFmt)}</span></td></tr>
    <tr><td style="padding:6px 0;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Hora</span><br><span style="color:#2d2d2d;font-size:15px;">${htmlEscape(hora)}</span></td></tr>
    <tr><td style="padding:6px 0;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Motivo</span><br><span style="color:#2d2d2d;font-size:15px;">${sv}</span></td></tr>
    ${precioStr ? `<tr><td style="padding:10px 0 4px;border-top:1px solid #ede9fe;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Total a pagar</span><br><span style="color:#6C5CE4;font-size:22px;font-weight:700;">${htmlEscape(precioStr)}</span></td></tr>` : ''}
  </table>
  <a href="${htmlEscape(payment_url)}" target="_blank"
     style="display:inline-block;padding:14px 36px;background:#6C5CE4;color:#fff;text-decoration:none;border-radius:10px;font-size:16px;font-weight:700;letter-spacing:0.3px;">
    Pagar ahora
  </a>
  <p style="margin:20px 0 0;color:#9ca3af;font-size:12px;text-align:center;">
    Este enlace es válido por 72 horas. Si no puedes pagar, <a href="${BASE_URL}/gestionar-cita?id=${htmlEscape(cita_id)}&token=${generateManageToken(cita_id)}" style="color:#6C5CE4;text-decoration:none;">cancela tu cita aquí</a>.
  </p>
</td></tr>
<tr><td style="background:#f9f8ff;padding:16px 32px;text-align:center;border-top:1px solid #ede9fe;">
  <p style="margin:0;color:#9ca3af;font-size:12px;">Agendado con <a href="https://attempo.cl" style="color:#6C5CE4;text-decoration:none;">Attempo</a> — Todo a tu tiempo</p>
</td></tr>
</table>
</td></tr>
</table>
</body></html>`;
}

function emailDosPagoHtml({ nombre_paciente, nombre_especialista, fechaFmt, hora, servicio, negocio_nombre, precio, klap_url, mp_url, cita_id }) {
  const np = htmlEscape(nombre_paciente);
  const ne = htmlEscape(nombre_especialista || 'Profesional');
  const sv = htmlEscape(servicio || '');
  const nn = htmlEscape(negocio_nombre || 'la clínica');
  const precioStr = precio ? '$' + Number(precio).toLocaleString('es-CL') : '';
  const cancelUrl = `${BASE_URL}/gestionar-cita?id=${htmlEscape(cita_id)}&token=${generateManageToken(cita_id)}`;

  const klapBtn = klap_url ? `
    <a href="${htmlEscape(klap_url)}" target="_blank" style="display:block;text-align:center;background:#6C5CE4;color:#fff;padding:15px 24px;border-radius:10px;text-decoration:none;font-size:16px;font-weight:700;letter-spacing:0.2px;margin-bottom:6px;">Pagar con Klap</a>
    <p style="margin:0 0 ${mp_url ? '22px' : '0'};font-size:11px;color:#9ca3af;text-align:center;">Tarjeta de débito o crédito · Link válido 20 min</p>` : '';

  const divider = (klap_url && mp_url) ? `
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:20px;">
      <tr>
        <td width="45%" style="border-bottom:1px solid #e5e7eb;line-height:0;">&nbsp;</td>
        <td width="10%" style="text-align:center;font-size:12px;color:#9ca3af;padding:8px 0;white-space:nowrap;">o también</td>
        <td width="45%" style="border-bottom:1px solid #e5e7eb;line-height:0;">&nbsp;</td>
      </tr>
    </table>` : '';

  const mpBtn = mp_url ? `
    <a href="${htmlEscape(mp_url)}" target="_blank" style="display:block;text-align:center;background:#00b1ea;color:#fff;padding:13px 24px;border-radius:10px;text-decoration:none;font-size:14px;font-weight:700;margin-bottom:6px;">Pagar con Mercado Pago</a>
    <p style="margin:0;font-size:11px;color:#9ca3af;text-align:center;">Tarjetas, transferencia y más opciones</p>` : '';

  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f5f3ff;font-family:Inter,Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f3ff;padding:40px 20px;">
<tr><td align="center">
<table width="520" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(108,92,228,0.10);">
<tr><td style="background:#6C5CE4;padding:28px 32px;text-align:center;">
  <img src="${BASE_URL}/logo_attempo.png" alt="Attempo" height="36" style="display:block;margin:0 auto 8px;">
  <p style="margin:0;color:rgba(255,255,255,0.85);font-size:13px;">Todo a tu tiempo</p>
</td></tr>
<tr><td style="padding:32px;">
  <h2 style="margin:0 0 6px;color:#2d2d2d;font-size:20px;text-align:center;">Completa el pago de tu cita</h2>
  <p style="margin:0 0 24px;color:#6b7280;font-size:14px;text-align:center;">Hola <strong>${np}</strong>, tu hora está separada. Completa el pago para confirmarla.</p>
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f3ff;border-radius:12px;margin-bottom:28px;">
  <tr><td style="padding:20px;"><table width="100%" cellpadding="0" cellspacing="0">
    <tr><td style="padding:5px 0;text-align:center;"><span style="color:#6C5CE4;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;">Centro</span><br><span style="color:#2d2d2d;font-size:14px;">${nn}</span></td></tr>
    <tr><td style="padding:5px 0;text-align:center;"><span style="color:#6C5CE4;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;">Profesional</span><br><span style="color:#2d2d2d;font-size:14px;">${ne}</span></td></tr>
    <tr><td style="padding:5px 0;text-align:center;"><span style="color:#6C5CE4;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;">Fecha</span><br><span style="color:#2d2d2d;font-size:14px;">${htmlEscape(fechaFmt)}</span></td></tr>
    <tr><td style="padding:5px 0;text-align:center;"><span style="color:#6C5CE4;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;">Hora</span><br><span style="color:#2d2d2d;font-size:14px;">${htmlEscape(hora)}</span></td></tr>
    ${sv ? `<tr><td style="padding:5px 0;text-align:center;"><span style="color:#6C5CE4;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;">Motivo</span><br><span style="color:#2d2d2d;font-size:14px;">${sv}</span></td></tr>` : ''}
    ${precioStr ? `<tr><td style="padding:12px 0 4px;border-top:1px solid #ede9fe;text-align:center;"><span style="color:#6C5CE4;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.6px;">Total a pagar</span><br><span style="color:#6C5CE4;font-size:26px;font-weight:700;">${htmlEscape(precioStr)}</span></td></tr>` : ''}
  </table></td></tr>
  </table>
  <p style="margin:0 0 18px;font-size:13px;font-weight:600;color:#374151;text-align:center;">Elige cómo quieres pagar</p>
  ${klapBtn}${divider}${mpBtn}
  <p style="margin:24px 0 0;color:#9ca3af;font-size:12px;text-align:center;">Si no puedes asistir, <a href="${cancelUrl}" style="color:#6C5CE4;text-decoration:none;">cancela tu cita aquí</a>.</p>
</td></tr>
<tr><td style="background:#f9f8ff;padding:16px 32px;text-align:center;border-top:1px solid #ede9fe;">
  <p style="margin:0;color:#9ca3af;font-size:12px;">Agendado con <a href="https://attempo.cl" style="color:#6C5CE4;text-decoration:none;">Attempo</a> — Todo a tu tiempo</p>
</td></tr>
</table></td></tr></table></body></html>`;
}

function emailWebpayPendienteHtml({ nombre_paciente, nombre_especialista, fechaFmt, hora, servicio, negocio_nombre, precio, payment_url, cita_id }) {
  const np  = htmlEscape(nombre_paciente);
  const ne  = htmlEscape(nombre_especialista || 'Profesional');
  const sv  = htmlEscape(servicio || 'Consulta');
  const nn  = htmlEscape(negocio_nombre || 'la clínica');
  const precioStr = precio
    ? '$' + Number(precio).toLocaleString('es-CL')
    : '';
  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f5f3ff;font-family:Inter,Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f3ff;padding:40px 20px;">
<tr><td align="center">
<table width="520" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(108,92,228,0.10);">
<tr><td style="background:#6C5CE4;padding:28px 32px;text-align:center;">
  <img src="${BASE_URL}/logo_attempo.png" alt="Attempo" height="36" style="display:block;margin:0 auto 8px;">
  <p style="margin:0;color:rgba(255,255,255,0.85);font-size:13px;">Todo a tu tiempo</p>
</td></tr>
<tr><td style="padding:32px;text-align:center;">
  <h2 style="margin:0 0 6px;color:#2d2d2d;font-size:20px;">Completa el pago de tu cita</h2>
  <p style="margin:0 0 24px;color:#6b7280;font-size:14px;">Hola <strong>${np}</strong>, tu hora está reservada. Solo falta el pago para confirmarla.</p>
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f3ff;border-radius:12px;padding:20px;margin-bottom:24px;">
    <tr><td style="padding:6px 0;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Centro</span><br><span style="color:#2d2d2d;font-size:15px;">${nn}</span></td></tr>
    <tr><td style="padding:6px 0;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Profesional</span><br><span style="color:#2d2d2d;font-size:15px;">${ne}</span></td></tr>
    <tr><td style="padding:6px 0;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Fecha</span><br><span style="color:#2d2d2d;font-size:15px;">${htmlEscape(fechaFmt)}</span></td></tr>
    <tr><td style="padding:6px 0;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Hora</span><br><span style="color:#2d2d2d;font-size:15px;">${htmlEscape(hora)}</span></td></tr>
    <tr><td style="padding:6px 0;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Motivo</span><br><span style="color:#2d2d2d;font-size:15px;">${sv}</span></td></tr>
    ${precioStr ? `<tr><td style="padding:10px 0 4px;border-top:1px solid #ede9fe;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Total a pagar</span><br><span style="color:#6C5CE4;font-size:22px;font-weight:700;">${htmlEscape(precioStr)}</span></td></tr>` : ''}
  </table>
  <a href="${htmlEscape(payment_url)}" target="_blank"
     style="display:inline-block;padding:14px 36px;background:#005BBB;color:#fff;text-decoration:none;border-radius:10px;font-size:16px;font-weight:700;letter-spacing:0.3px;">
    Pagar con Webpay
  </a>
  <p style="margin:20px 0 0;color:#9ca3af;font-size:12px;text-align:center;">
    Si no puedes pagar, <a href="${BASE_URL}/gestionar-cita?id=${htmlEscape(cita_id)}&token=${generateManageToken(cita_id)}" style="color:#6C5CE4;text-decoration:none;">cancela tu cita aquí</a>.
  </p>
</td></tr>
<tr><td style="background:#f9f8ff;padding:16px 32px;text-align:center;border-top:1px solid #ede9fe;">
  <p style="margin:0;color:#9ca3af;font-size:12px;">Agendado con <a href="https://attempo.cl" style="color:#6C5CE4;text-decoration:none;">Attempo</a> — Todo a tu tiempo</p>
</td></tr>
</table>
</td></tr>
</table>
</body></html>`;
}

function emailConfirmadoHtml({ nombre_paciente, nombre_especialista, fechaFmt, hora, servicio, negocio_nombre, precio, direccion, email_negocio, cita_id }) {
  const np  = htmlEscape(nombre_paciente);
  const ne  = htmlEscape(nombre_especialista || 'Profesional');
  const sv  = htmlEscape(servicio || 'Consulta');
  const dir = htmlEscape(direccion);
  const en  = htmlEscape(email_negocio);
  const precioStr = precio ? '$' + Number(precio).toLocaleString('es-CL') : '';
  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f5f3ff;font-family:Inter,Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f3ff;padding:40px 20px;">
<tr><td align="center">
<table width="520" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(108,92,228,0.10);">
<tr><td style="background:#6C5CE4;padding:28px 32px;text-align:center;">
  <img src="${BASE_URL}/logo_attempo.png" alt="Attempo" height="36" style="display:block;margin:0 auto 8px;">
  <p style="margin:0;color:rgba(255,255,255,0.85);font-size:13px;">Todo a tu tiempo</p>
</td></tr>
<tr><td style="padding:32px;text-align:center;">
  <h2 style="margin:0 0 6px;color:#2d2d2d;font-size:20px;">Pago confirmado — cita reservada</h2>
  <p style="margin:0 0 24px;color:#6b7280;font-size:14px;">Hola <strong>${np}</strong>, recibimos tu pago. Tu hora está confirmada.</p>
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f3ff;border-radius:12px;padding:20px;">
    <tr><td style="padding:6px 0;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Profesional</span><br><span style="color:#2d2d2d;font-size:15px;">${ne}</span></td></tr>
    <tr><td style="padding:6px 0;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Fecha</span><br><span style="color:#2d2d2d;font-size:15px;">${htmlEscape(fechaFmt)}</span></td></tr>
    <tr><td style="padding:6px 0;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Hora</span><br><span style="color:#2d2d2d;font-size:15px;">${htmlEscape(hora)}</span></td></tr>
    <tr><td style="padding:6px 0;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Motivo</span><br><span style="color:#2d2d2d;font-size:15px;">${sv}</span></td></tr>
    ${precioStr ? `<tr><td style="padding:10px 0 4px;border-top:1px solid #ede9fe;text-align:center;"><span style="color:#6C5CE4;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Total pagado</span><br><span style="color:#6C5CE4;font-size:18px;font-weight:700;">${htmlEscape(precioStr)}</span></td></tr>` : ''}
  </table>
  ${dir ? `
  <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;">
    <tr><td style="text-align:center;">
      <p style="margin:0 0 10px;color:#6b7280;font-size:13px;">${dir}</p>
      <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(direccion)}" target="_blank"
         style="display:inline-block;padding:10px 22px;background:#6C5CE4;color:#fff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600;">
        Ver en Google Maps
      </a>
    </td></tr>
  </table>` : ''}
  <p style="margin:20px 0 6px;color:#6b7280;font-size:13px;text-align:center;">
    ¿Necesitas cambios? <a href="${BASE_URL}/gestionar-cita?id=${htmlEscape(cita_id)}&token=${generateManageToken(cita_id)}" style="color:#6C5CE4;font-weight:600;text-decoration:none;">Cancelar o reagendar tu cita</a>
  </p>
  ${en ? `<p style="margin:0;color:#9ca3af;font-size:12px;text-align:center;">También puedes enviarnos un mail a <a href="mailto:${en}" style="color:#6C5CE4;text-decoration:none;">${en}</a></p>` : ''}
</td></tr>
<tr><td style="background:#f9f8ff;padding:16px 32px;text-align:center;border-top:1px solid #ede9fe;">
  <p style="margin:0;color:#9ca3af;font-size:12px;">Agendado con <a href="https://attempo.cl" style="color:#6C5CE4;text-decoration:none;">Attempo</a> — Todo a tu tiempo</p>
</td></tr>
</table>
</td></tr>
</table>
</body></html>`;
}

async function handleSubWebhook(commerceOrder, statusData, res) {
  // Formato legado (39): AT{planCode}{uuid32}{4digits}
  // Formato nuevo  (40): AT{planCode}{tipoCode}{uuid32}{4digits}  — incluye tipo_plan
  if (commerceOrder.length < 35) return res.status(200).send('ok');
  const planCode  = commerceOrder[2];
  const plan      = planCode === 'a' ? 'anual' : 'mensual';
  const hasNuevo  = commerceOrder.length >= 40;
  const TIPO_MAP  = { i:'inicio', p:'pro', c:'clinica_ia' };
  const tipo_plan = hasNuevo ? (TIPO_MAP[commerceOrder[3]] || null) : null;
  const uuidClean = hasNuevo ? commerceOrder.slice(4, 36) : commerceOrder.slice(3, 35);
  const cliente_id = `${uuidClean.slice(0,8)}-${uuidClean.slice(8,12)}-${uuidClean.slice(12,16)}-${uuidClean.slice(16,20)}-${uuidClean.slice(20)}`;
  if (!['mensual', 'anual'].includes(plan) || uuidClean.length !== 32) return res.status(200).send('ok');

  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

  const monto = statusData.amount ? Math.round(Number(statusData.amount)) : (plan === 'anual' ? 285900 : 29900);
  const dias  = plan === 'anual' ? 365 : 30;
  const fecha_expiracion = new Date(Date.now() + dias * 86400000).toISOString().split('T')[0];

  const patchData = { activo: true, plan, fecha_expiracion };
  if (tipo_plan) patchData.tipo_plan = tipo_plan;

  await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cliente_id)}`, {
    method: 'PATCH',
    headers: { ...sh, Prefer: 'return=minimal' },
    body: JSON.stringify(patchData)
  }).catch(e => console.error('flow sub webhook: patch error:', e.message));

  const insertRes = await fetch(`${SUPABASE_URL}/rest/v1/pagos`, {
    method: 'POST',
    headers: { ...sh, Prefer: 'return=minimal' },
    body: JSON.stringify({
      cliente_id, plan, monto, plataforma: 'flow',
      referencia: String(statusData.flowOrder || statusData.commerceOrder)
    })
  }).catch(e => { console.error('flow sub webhook: insert pago network error:', e.message); return null; });
  if (insertRes && !insertRes.ok) {
    const errBody = await insertRes.text().catch(() => '');
    console.error('flow sub webhook: insert pago HTTP error:', insertRes.status, errBody);
  }

  console.log('flow sub webhook: suscripcion activada cliente_id=', cliente_id, 'plan=', plan);
  return res.status(200).send('ok');
}

async function handleSubPayment(req, res, clienteIdOverride = null) {
  const { plan } = req.body || {};
  const cliente_id = clienteIdOverride || req.body?.cliente_id;
  if (!cliente_id || !plan) return res.status(400).json({ error: 'Falta cliente_id o plan' });
  if (!['mensual', 'anual'].includes(plan)) return res.status(400).json({ error: 'Plan inválido' });

  const PRECIOS = {
    inicio:    { mensual: 24990,  anual: 239900  },
    pro:       { mensual: 44990,  anual: 431900  },
    clinica_ia:{ mensual: 119990, anual: 1151900 }
  };
  const PLAN_LABELS_SUB = { inicio: 'Plan Inicio', pro: 'Plan Pro', clinica_ia: 'Plan Business' };
  const tipoPlanKey = (req.body?.tipo_plan || 'inicio').toLowerCase().replace(/ /g,'_');
  const montoDefault = (PRECIOS[tipoPlanKey] || PRECIOS.inicio)[plan] || 24990;
  const montoReq = req.body.monto ? parseInt(req.body.monto) : null;
  // Si el propio cliente paga (renovar / prueba vencida), el monto lo fija el servidor:
  // nunca se confía en el monto que manda el navegador. El superadmin sí puede fijar uno.
  let monto;
  if (clienteIdOverride) {
    if (!PRECIOS_PLAN[tipoPlanKey]) return res.status(400).json({ error: 'Tipo de plan inválido' });
    monto = montoPlanConIva(tipoPlanKey, plan);
  } else {
    monto = (montoReq && montoReq > 0) ? montoReq : montoDefault;
  }
  const tipo_plan = req.body?.tipo_plan || '';

  const appToken = process.env.MP_ACCESS_TOKEN;
  if (!appToken) return res.status(503).json({ error: 'Pago no disponible en este momento' });

  const extRef = `SUB-${cliente_id}-${plan}-${tipoPlanKey}`;
  const titulo = `${PLAN_LABELS_SUB[tipoPlanKey] || 'attempo'} ${plan === 'anual' ? 'anual' : 'mensual'}`;
  const planQs = encodeURIComponent(plan);

  const prefBody = {
    items: [{ title: titulo, quantity: 1, unit_price: monto, currency_id: 'CLP' }],
    external_reference: extRef,
    back_urls: {
      success: `${BASE_URL}/pago-exitoso?tipo=plan&resultado=ok&plan=${planQs}`,
      failure: `${BASE_URL}/pago-exitoso?tipo=plan&resultado=cancelado&plan=${planQs}`,
      pending: `${BASE_URL}/pago-exitoso?tipo=plan&resultado=pendiente&plan=${planQs}`
    },
    auto_return: 'approved',
    notification_url: `${BASE_URL}/api/flow?tipo=mp_webhook`
  };

  try {
    const pr = await fetch('https://api.mercadopago.com/checkout/preferences', {
      method: 'POST',
      headers: { Authorization: `Bearer ${appToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(prefBody)
    });
    const prefData = await pr.json();
    if (!pr.ok || !prefData.init_point) {
      console.error('mp_sub_create error:', JSON.stringify(prefData));
      return res.status(502).json({ error: 'Error al iniciar pago: ' + (prefData.message || JSON.stringify(prefData)) });
    }
    return res.json({ ok: true, payment_url: prefData.init_point });
  } catch(e) {
    console.error('mp_sub_create fetch error:', e.message);
    return res.status(500).json({ error: 'No se pudo conectar con Mercado Pago' });
  }
}

// Precios y códigos de recordatorio
const REC_TOPUP   = { A: { cant: 100, monto: 1990 }, B: { cant: 300, monto: 4990 }, C: { cant: 500, monto: 7990 } };
const REC_MENSUAL = { A: { cant: 200, monto: 1990 }, B: { cant: 500, monto: 3990 }, C: { cant: 1000, monto: 6990 } };

async function handleRecPayment(req, res, cliente_id) {
  try {
    const { subtipo, codigo, monto } = req.body || {};

    const mapaValido = subtipo === 'topup' ? REC_TOPUP : subtipo === 'mensual' ? REC_MENSUAL : null;
    if (!mapaValido || !mapaValido[codigo]) return res.status(400).json({ error: 'Opción inválida' });

    const esperado = mapaValido[codigo].monto;
    if (parseInt(monto) !== esperado) return res.status(400).json({ error: `Monto no coincide: recibido ${monto}, esperado ${esperado}` });

    const t = generateRecToken(cliente_id, subtipo, codigo, monto);
    const qs = new URLSearchParams({ cid: cliente_id, subtipo, codigo, monto: String(monto), t });
    const payment_url = `${BASE_URL}/webpay-rec.html?${qs.toString()}`;
    return res.json({ ok: true, payment_url });
  } catch(e) {
    return res.status(500).json({ error: 'Error interno: ' + e.message });
  }
}

async function handleRecWebhook(commerceOrder, res, sh) {
  // Formato: RC{T|M}{A|B|C}{uuid32}{4d} = 40 chars
  if (commerceOrder.length < 40) return res.status(200).send('ok');
  const tipoCode  = commerceOrder[2]; // T=topup, M=mensual
  const codigo    = commerceOrder[3]; // A, B, C
  const uuidClean = commerceOrder.slice(4, 36);
  if (uuidClean.length !== 32) return res.status(200).send('ok');

  const mapa    = tipoCode === 'T' ? REC_TOPUP : tipoCode === 'M' ? REC_MENSUAL : null;
  if (!mapa || !mapa[codigo]) return res.status(200).send('ok');
  const cantidad = mapa[codigo].cant;

  const cliente_id = `${uuidClean.slice(0,8)}-${uuidClean.slice(8,12)}-${uuidClean.slice(12,16)}-${uuidClean.slice(16,20)}-${uuidClean.slice(20)}`;
  const cr = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cliente_id)}&select=rec_mes_limit_extra,rec_limite_extra_mensual,rec_mes_key&limit=1`, { headers: sh });
  const [cli] = await cr.json();

  const mesActual = new Date().toISOString().slice(0, 7);
  let patch;

  if (tipoCode === 'T') {
    const actual = (cli?.rec_mes_key === mesActual ? cli.rec_mes_limit_extra : 0) || 0;
    patch = { rec_mes_limit_extra: actual + cantidad, rec_mes_key: mesActual };
  } else {
    patch = { rec_limite_extra_mensual: (cli?.rec_limite_extra_mensual || 0) + cantidad };
  }

  await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cliente_id)}`, {
    method: 'PATCH', headers: { ...sh, Prefer: 'return=minimal' }, body: JSON.stringify(patch)
  }).catch(e => console.error('flow rec webhook patch error:', e.message));

  console.log(`flow rec webhook: ${tipoCode === 'T' ? 'top-up' : 'mensual'} +${cantidad} cliente=${cliente_id}`);
  return res.status(200).send('ok');
}

async function handleFlowWebhook(req, res) {
  const fwIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || 'unknown';
  const fwNow = Date.now();
  const fwEntry = flowWebhookRateLimit.get(fwIp) || { count: 0, start: fwNow };
  if (fwNow - fwEntry.start > 60000) { fwEntry.count = 0; fwEntry.start = fwNow; }
  fwEntry.count++;
  flowWebhookRateLimit.set(fwIp, fwEntry);
  if (fwEntry.count > 10) return res.status(429).end();

  const token = req.body?.token;
  if (!token) return res.status(200).send('ok');

  // cid presente → pago de cita con credenciales propias del cliente
  const cid = req.query?.cid || null;
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

  let apiKey = process.env.FLOW_API_KEY;
  let secretKey = process.env.FLOW_SECRET_KEY;
  let citaFlowApiUrl = FLOW_API_URL;

  if (cid) {
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cid)}&select=metodos_pago&limit=1`, { headers: sh });
      const data = await r.json();
      const cli = Array.isArray(data) ? data[0] : null;
      apiKey    = cli?.metodos_pago?.flow_api_key;
      secretKey = cli?.metodos_pago?.flow_secret_key;
      citaFlowApiUrl = cli?.metodos_pago?.flow_sandbox ? 'https://sandbox.flow.cl/api' : 'https://www.flow.cl/api';
    } catch(e) {
      console.error('flow webhook: error fetching client creds:', e.message);
      return res.status(200).send('ok');
    }
    if (!apiKey || !secretKey) {
      console.error('flow webhook: missing client credentials for cid:', cid);
      return res.status(200).send('ok');
    }
  }

  let statusData;
  try {
    const params = { apiKey, token };
    params.s = flowSign(params, secretKey);
    const qs = new URLSearchParams(params);
    const statusResp = await fetch(`${citaFlowApiUrl}/payment/getStatus?${qs}`);
    statusData = await statusResp.json();
  } catch(e) {
    console.error('flow webhook: getStatus error:', e.message);
    return res.status(200).send('ok');
  }

  console.log('flow webhook: status =', statusData.status, 'order =', statusData.commerceOrder);

  // Flow estados: 1=pendiente, 2=pagado, 3=rechazado, 4=anulado
  if (statusData.status !== 2) return res.status(200).send('ok');

  const commerceOrder = statusData.commerceOrder;
  if (!commerceOrder) return res.status(200).send('ok');

  // Órdenes de citas solo se procesan con las credenciales del propio negocio (cid).
  // Con credenciales de attempo solo se aceptan planes (AT), créditos (RC) y cotizaciones (CT).
  if (!cid && !/^(AT|RC|CT)/.test(commerceOrder)) {
    console.error('flow webhook: orden de cita sin cid, ignorada', commerceOrder);
    return res.status(200).send('ok');
  }

  // Suscripción attempo (orden empieza con 'AT')
  if (commerceOrder.startsWith('AT')) {
    return handleSubWebhook(commerceOrder, statusData, res);
  }

  // Compra de créditos de recordatorio (orden empieza con 'RC')
  if (commerceOrder.startsWith('RC')) {
    return handleRecWebhook(commerceOrder, res, sh);
  }

  // Pago de cotización (orden empieza con 'CT')
  if (commerceOrder.startsWith('CT')) {
    const uuidClean = commerceOrder.slice(2);
    const cot_id = [uuidClean.slice(0,8), uuidClean.slice(8,12), uuidClean.slice(12,16), uuidClean.slice(16,20), uuidClean.slice(20)].join('-');
    try {
      const rCot = await fetch(`${SUPABASE_URL}/rest/v1/cotizaciones?id=eq.${encodeURIComponent(cot_id)}&limit=1`, { headers: sh });
      const [cot] = await rCot.json();
      if (!cot) { console.error('flow webhook CT: cotizacion no encontrada', cot_id); return res.status(200).send('ok'); }
      if (cot.estado === 'pagada') return res.status(200).send('ok');
      const respMerged = { ...(cot.respuesta || {}), metodo_pago: 'flow' };
      await fetch(`${SUPABASE_URL}/rest/v1/cotizaciones?id=eq.${encodeURIComponent(cot_id)}`, {
        method: 'PATCH', headers: { ...sh, Prefer: 'return=minimal' },
        body: JSON.stringify({ estado: 'pagada', respuesta: respMerged })
      });
      // Email al negocio
      if (process.env.RESEND_API_KEY) {
        const rCli = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cot.cliente_id)}&select=nombre_negocio,email&limit=1`, { headers: sh });
        const [cli] = await rCli.json();
        if (cli?.email) {
          const neto = (cot.items || []).reduce((s, it) => s + (parseFloat(it.precio_unitario)||0)*(parseFloat(it.cantidad)||1)*(1-(parseFloat(it.descuento)||0)/100), 0);
          const total = cot.incluye_iva ? Math.round(neto * 1.19) : Math.round(neto);
          const totalFmt = '$' + total.toLocaleString('es-CL');
          const cliente = cot.datos_destinatario?.nombre || 'el cliente';
          await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              from: 'attempo <contacto@attempo.cl>',
              to: [cli.email],
              subject: `Cotización N° ${cot.numero} — pago recibido ✓`,
              html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:32px 24px"><img src="https://app.attempo.cl/attempo-logo.png" alt="attempo" style="height:32px;margin-bottom:24px"><h2 style="margin:0 0 8px;color:#1e1b3a">Pago recibido</h2><p style="color:#555;font-size:15px;margin:0 0 20px"><strong>${htmlEscape(cliente)}</strong> pagó la Cotización N° <strong>${cot.numero}</strong> por <strong style="color:#6C5CE4">${htmlEscape(totalFmt)}</strong> vía Flow.</p><p style="color:#888;font-size:13px">Ingresa a tu panel para ver los detalles.</p><a href="https://app.attempo.cl" style="display:inline-block;margin-top:16px;padding:11px 24px;background:#6C5CE4;color:#fff;border-radius:8px;text-decoration:none;font-size:14px;font-weight:600">Ver panel →</a><p style="margin-top:32px;color:#bbb;font-size:11px">attempo · contacto@attempo.cl</p></div>`
            })
          }).catch(e => console.error('flow webhook CT: email error:', e.message));
        }
      }
    } catch(e) { console.error('flow webhook CT: error:', e.message); }
    console.log('flow webhook CT: cotizacion pagada id=', cot_id);
    return res.status(200).send('ok');
  }

  const cita_id = commerceOrder;

  const rCheck = await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}&select=estado_pago&limit=1`, { headers: sh });
  const [citaCheck] = await rCheck.json().catch(() => []);
  if (citaCheck?.estado_pago === 'pagado') return res.status(200).send('ok');

  await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}`, {
    method: 'PATCH',
    headers: { ...sh, Prefer: 'return=minimal' },
    body: JSON.stringify({ estado: 'confirmed', estado_pago: 'pagado', metodo_pago: 'flow' })
  }).catch(e => console.error('flow webhook: patch error:', e.message));

  try {
    const cr = await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}&select=*&limit=1`, { headers: sh });
    const [cita] = await cr.json();

    if (!cita?.email_paciente || !process.env.RESEND_API_KEY) return res.status(200).send('ok');

    let nombre_especialista = null;
    if (cita.especialista_id) {
      const re = await fetch(`${SUPABASE_URL}/rest/v1/especialistas?id=eq.${cita.especialista_id}&select=nombre&limit=1`, { headers: sh });
      const [esp] = await re.json();
      nombre_especialista = esp?.nombre || null;
    }

    const rcli = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cita.cliente_id}&select=nombre_negocio,direccion,email&limit=1`, { headers: sh });
    const [cliente] = await rcli.json();

    const fechaFmt = new Date(cita.fecha + 'T12:00:00').toLocaleDateString('es-CL', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
    });

    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Attempo <contacto@attempo.cl>',
        to: [cita.email_paciente],
        subject: `Pago confirmado — tu cita en ${cliente?.nombre_negocio || 'la clínica'} está reservada ✓`,
        headers: {
          'List-Unsubscribe': '<mailto:contacto@attempo.cl?subject=unsubscribe>',
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
        },
        html: emailConfirmadoHtml({
          nombre_paciente:    cita.nombre_paciente,
          nombre_especialista,
          fechaFmt,
          hora:               cita.hora,
          servicio:           cita.servicio,
          negocio_nombre:     cliente?.nombre_negocio || null,
          precio:             cita.precio,
          direccion:          cliente?.direccion || null,
          email_negocio:      cliente?.email || null,
          cita_id:            cita.id
        })
      })
    }).catch(e => console.error('flow webhook: email error:', e.message));
  } catch(e) {
    console.error('flow webhook: post-payment error:', e.message);
  }

  return res.status(200).send('ok');
}

async function handleWebpayInit(req, res, session) {
  const { cita_id } = req.body || {};
  if (!cita_id) return res.status(400).json({ error: 'Falta cita_id' });

  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

  const cr = await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}&select=*&limit=1`, { headers: sh });
  const [cita] = await cr.json();
  if (!cita) return res.status(404).json({ error: 'Cita no encontrada' });

  if (session.rol !== 'superadmin' && cita.cliente_id !== session.cliente_id) {
    return res.status(403).json({ error: 'Sin permiso para esta cita' });
  }

  if (!cita.email_paciente) return res.status(400).json({ error: 'La cita no tiene email del paciente' });
  if (!cita.precio) return res.status(400).json({ error: 'La cita no tiene precio asignado' });

  const rcli = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cita.cliente_id)}&select=nombre_negocio,metodos_pago&limit=1`, { headers: sh });
  const [cli] = await rcli.json();
  const mp = cli?.metodos_pago || {};

  if (!mediosHabilitados(mp).webpay) {
    return res.status(400).json({ error: 'Este negocio no tiene Webpay configurado. Agrega las credenciales en Configuración → Pagos.' });
  }

  let nombre_especialista = null;
  if (cita.especialista_id) {
    try {
      const re = await fetch(`${SUPABASE_URL}/rest/v1/especialistas?id=eq.${cita.especialista_id}&select=nombre&limit=1`, { headers: sh });
      const [esp] = await re.json();
      nombre_especialista = esp?.nombre || null;
    } catch(e) { console.error('webpay_init: especialista error:', e.message); }
  }

  // Update cita to pending_payment with metodo_pago=webpay
  await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}`, {
    method: 'PATCH',
    headers: { ...sh, Prefer: 'return=minimal' },
    body: JSON.stringify({ estado: 'pending_payment', metodo_pago: 'webpay' })
  }).catch(e => console.error('webpay_init: patch error:', e.message));

  const pago_url = `${BASE_URL}/webpay-pagar.html?cita=${encodeURIComponent(cita_id)}&t=${generateManageToken(cita_id)}`;

  let email_ok = false;
  let email_error = null;
  if (process.env.RESEND_API_KEY && cita.email_paciente) {
    const fechaFmt = new Date(cita.fecha + 'T12:00:00').toLocaleDateString('es-CL', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
    });
    try {
      const emailResp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: 'Attempo <contacto@attempo.cl>',
          to: [cita.email_paciente],
          subject: `Pago pendiente — tu cita en ${cli?.nombre_negocio || 'la clínica'}`,
          headers: {
            'List-Unsubscribe': '<mailto:contacto@attempo.cl?subject=unsubscribe>',
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
          },
          html: emailWebpayPendienteHtml({
            nombre_paciente:    cita.nombre_paciente,
            nombre_especialista,
            fechaFmt,
            hora:               cita.hora,
            servicio:           cita.servicio,
            negocio_nombre:     cli?.nombre_negocio || null,
            precio:             cita.precio,
            payment_url:        pago_url,
            cita_id:            cita.id
          })
        })
      });
      if (emailResp.ok) {
        email_ok = true;
      } else {
        const errBody = await emailResp.text().catch(() => '');
        email_error = `Resend ${emailResp.status}: ${errBody}`;
        console.error('webpay_init: email error:', email_error);
      }
    } catch(e) {
      email_error = e.message;
      console.error('webpay_init: email error:', e.message);
    }
  }

  return res.json({ ok: true, pago_url, email_ok, email_error });
}

async function handleWebpayCreate(req, res) {
  const { cita_id, t } = req.body || {};
  if (!cita_id || !t) {
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    return res.status(400).send('<!DOCTYPE html><html><body><p>Parámetros inválidos.</p></body></html>');
  }

  if (!verifyManageToken(t, cita_id)) {
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    return res.status(403).send('<!DOCTYPE html><html><body><p>Token inválido o expirado.</p></body></html>');
  }

  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

  const cr = await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}&select=*&limit=1`, { headers: sh });
  const [cita] = await cr.json();
  if (!cita) {
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    return res.status(404).send('<!DOCTYPE html><html><body><p>Cita no encontrada.</p></body></html>');
  }

  if (cita.estado_pago === 'pagado') {
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    return res.status(400).send('<!DOCTYPE html><html><body><p>Esta cita ya fue pagada.</p></body></html>');
  }

  const rcli = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cita.cliente_id)}&select=metodos_pago&limit=1`, { headers: sh });
  const [cli] = await rcli.json();
  const mp = cli?.metodos_pago || {};

  if (!mediosHabilitados(mp).webpay) {
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    return res.status(400).send('<!DOCTYPE html><html><body><p>Webpay no configurado para este negocio.</p></body></html>');
  }

  const baseUrl = mp.webpay_sandbox ? WEBPAY_INT_URL : WEBPAY_PROD_URL;
  const precio = Math.round(Number(String(cita.precio).replace(/\./g, '').replace(',', '.')));
  const suffix    = String(Date.now() % 100000).padStart(5, '0');
  const buy_order = cita_id.replace(/-/g, '').slice(0, 19) + suffix;
  const return_url = `${BASE_URL}/api/flow?tipo=webpay_return&cid=${encodeURIComponent(cita.cliente_id)}&cita=${encodeURIComponent(cita_id)}`;

  let initData;
  try {
    const initResp = await fetch(`${baseUrl}/transactions`, {
      method: 'POST',
      headers: webpayHeaders(mp.webpay_commerce_code, mp.webpay_api_key_secret),
      body: JSON.stringify({ buy_order, session_id: cita_id, amount: precio, return_url })
    });
    initData = await initResp.json();
    if (!initResp.ok || !initData.token || !initData.url) {
      console.error('webpay_create: init error:', JSON.stringify(initData));
      res.setHeader('Content-Type', 'text/html;charset=utf-8');
      return res.status(502).send(`<!DOCTYPE html><html><body><p>Error al iniciar pago Webpay: ${htmlEscape(JSON.stringify(initData))}</p></body></html>`);
    }
  } catch(e) {
    console.error('webpay_create: fetch error:', e.message);
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    return res.status(502).send('<!DOCTYPE html><html><body><p>No se pudo conectar con Webpay. Intenta nuevamente.</p></body></html>');
  }

  const url = htmlEscape(initData.url);
  const tkn = htmlEscape(initData.token);
  res.setHeader('Content-Type', 'text/html;charset=utf-8');
  return res.status(200).send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Redirigiendo a Webpay...</title></head><body><form id="f" method="POST" action="${url}"><input type="hidden" name="token_ws" value="${tkn}"></form><script>document.getElementById('f').submit();</script></body></html>`);
}

async function handleWebpayReturn(req, res) {
  const cid       = req.query?.cid  || null;
  const cita_id   = req.query?.cita || null;
  const token_ws      = req.body?.token_ws      || req.query?.token_ws      || null;
  const TBK_TOKEN     = req.body?.TBK_TOKEN     || req.query?.TBK_TOKEN     || null;
  const TBK_ID_SESION = req.body?.TBK_ID_SESION || req.query?.TBK_ID_SESION || null;
  console.log(`WP_RET m=${req.method} tk=${token_ws?'Y':'N'} tbk=${TBK_TOKEN?'Y':'N'} ses=${TBK_ID_SESION?'Y':'N'} cid=${cid?'Y':'N'} cita=${cita_id?'Y':'N'}`);

  let clienteSlug = null;
  const redir = (resultado) => {
    let dest = `${BASE_URL}/pago-exitoso?tipo=webpay&resultado=${resultado}`;
    if (resultado === 'ok' && clienteSlug) dest += `&slug=${encodeURIComponent(clienteSlug)}`;
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    return res.status(200).send(`<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0;url=${dest}"></head><body></body></html>`);
  };

  if (TBK_TOKEN && !token_ws) return redir('cancelado');
  if (TBK_TOKEN && token_ws)  return redir('timeout');  // cerró tab y recuperó
  if (!token_ws && TBK_ID_SESION) return redir('timeout'); // expiró 5 min sin token
  if (!token_ws)               return redir('error');
  if (!cid || !cita_id)        return redir('error');

  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

  // Fetch credenciales y slug en paralelo con idempotency check
  let mp = {}, alreadyPaid = false;
  try {
    const [rcli, rCheck] = await Promise.all([
      fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cid)}&select=metodos_pago,booking_slug&limit=1`, { headers: sh, signal: AbortSignal.timeout(8000) }),
      fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}&select=estado_pago&limit=1`, { headers: sh, signal: AbortSignal.timeout(8000) })
    ]);
    const [cli]       = await rcli.json();
    const [citaCheck] = await rCheck.json();
    mp = cli?.metodos_pago || {};
    clienteSlug = cli?.booking_slug || null;
    if (citaCheck?.estado_pago === 'pagado') alreadyPaid = true;
  } catch(e) {
    console.error('webpay_return: error fetching data:', e.message);
    return redir('error');
  }

  if (alreadyPaid) return redir('ok');

  if (!mp.webpay_commerce_code || !mp.webpay_api_key_secret) {
    console.error('webpay_return: missing credentials for cid:', cid);
    return redir('error');
  }

  const baseUrl   = mp.webpay_sandbox ? WEBPAY_INT_URL : WEBPAY_PROD_URL;
  const wbHeaders = webpayHeaders(mp.webpay_commerce_code, mp.webpay_api_key_secret);

  // PUT (commit): confirmar la transacción con Transbank
  let commitData;
  try {
    const commitResp = await fetch(`${baseUrl}/transactions/${encodeURIComponent(token_ws)}`, {
      method: 'PUT', headers: wbHeaders, signal: AbortSignal.timeout(15000)
    });
    commitData = await commitResp.json();
    console.log(`WP_PUT rc=${commitData.response_code??'absent'} st=${commitData.status||'?'} auth=${commitData.authorization_code||'-'}`);
  } catch(e) {
    console.error('webpay_return: PUT error:', e.message);
    return redir('error');
  }

  const rc = Number(commitData.response_code);
  if (isNaN(rc) || rc !== 0) {
    console.log('webpay_return: rechazado rc=', commitData.response_code);
    return redir('rechazado');
  }

  // Update cita
  await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}`, {
    method: 'PATCH',
    headers: { ...sh, Prefer: 'return=minimal' },
    body: JSON.stringify({ estado: 'confirmed', estado_pago: 'pagado', metodo_pago: 'webpay', webpay_voucher: commitData })
  }).catch(e => console.error('webpay_return: patch cita error:', e.message));

  // Fire-and-forget: send confirmation email
  (async () => {
    try {
      const cr2 = await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}&select=*&limit=1`, { headers: sh });
      const [cita] = await cr2.json();
      if (!cita?.email_paciente || !process.env.RESEND_API_KEY) return;

      let nombre_especialista = null;
      if (cita.especialista_id) {
        const re = await fetch(`${SUPABASE_URL}/rest/v1/especialistas?id=eq.${cita.especialista_id}&select=nombre&limit=1`, { headers: sh });
        const [esp] = await re.json();
        nombre_especialista = esp?.nombre || null;
      }

      const rcli2 = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cita.cliente_id}&select=nombre_negocio,direccion,email&limit=1`, { headers: sh });
      const [cliente] = await rcli2.json();

      const fechaFmt = new Date(cita.fecha + 'T12:00:00').toLocaleDateString('es-CL', {
        weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
      });

      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: 'Attempo <contacto@attempo.cl>',
          to: [cita.email_paciente],
          subject: `Pago confirmado — tu cita en ${cliente?.nombre_negocio || 'la clínica'} está reservada ✓`,
          headers: {
            'List-Unsubscribe': '<mailto:contacto@attempo.cl?subject=unsubscribe>',
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
          },
          html: emailConfirmadoHtml({
            nombre_paciente:    cita.nombre_paciente,
            nombre_especialista,
            fechaFmt,
            hora:               cita.hora,
            servicio:           cita.servicio,
            negocio_nombre:     cliente?.nombre_negocio || null,
            precio:             cita.precio,
            direccion:          cliente?.direccion || null,
            email_negocio:      cliente?.email || null,
            cita_id:            cita.id
          })
        })
      }).catch(e => console.error('webpay_return: email error:', e.message));
    } catch(e) { console.error('webpay_return: post-payment email error:', e.message); }
  })();

  return redir('ok');
}

/* ════════════════════════════════════════════
   WEBPAY — Suscripciones y Recordatorios
   ════════════════════════════════════════════ */

async function getAttempoWebpayCredentials() {
  const sandbox = process.env.ATTEMPO_WEBPAY_SANDBOX === 'true';
  return {
    webpay_commerce_code: sandbox ? '597055555532' : process.env.ATTEMPO_WEBPAY_COMMERCE_CODE,
    webpay_api_key_secret: sandbox ? '579B532A7440BB0C9079DED94D31EA1615BACEB56610332264630D42D0A36B1C' : process.env.ATTEMPO_WEBPAY_API_KEY_SECRET,
    webpay_sandbox: sandbox
  };
}

async function handleWebpaySubCreate(req, res) {
  const { cid, plan, monto, tipo_plan = '', t } = req.body || {};
  const errHtml = msg => { res.setHeader('Content-Type','text/html;charset=utf-8'); return res.status(400).send(`<!DOCTYPE html><html><body><p>${htmlEscape(msg)}</p></body></html>`); };
  if (!cid || !plan || !monto || !t) return errHtml('Parámetros inválidos.');
  if (!verifySubToken(t, cid, plan, monto, tipo_plan)) return errHtml('Token inválido o expirado.');

  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  const mp  = await getAttempoWebpayCredentials();
  if (!mp.webpay_commerce_code || !mp.webpay_api_key_secret) return errHtml('Webpay no está configurado en attempo.');

  const baseUrl  = mp.webpay_sandbox ? WEBPAY_INT_URL : WEBPAY_PROD_URL;
  const montoInt = Math.round(Number(monto));
  const TIPO_CODES = { inicio:'i', pro:'p', clinica_ia:'c' };
  const tc       = TIPO_CODES[tipo_plan] || 'x';
  const suffix   = String(Date.now() % 1000000).padStart(6, '0');
  const buy_order = `SUB${plan[0]}${tc}${cid.replace(/-/g,'').slice(0,14)}${suffix}`.slice(0, 26);
  const return_url = `${BASE_URL}/api/flow?tipo=webpay_sub_return&cid=${encodeURIComponent(cid)}&plan=${encodeURIComponent(plan)}&tipo_plan=${encodeURIComponent(tipo_plan)}`;

  let initData;
  try {
    const r = await fetch(`${baseUrl}/transactions`, { method:'POST', headers:webpayHeaders(mp.webpay_commerce_code, mp.webpay_api_key_secret), body:JSON.stringify({ buy_order, session_id:cid, amount:montoInt, return_url }) });
    initData = await r.json();
    if (!r.ok || !initData.token || !initData.url) { console.error('webpay_sub_create error:', JSON.stringify(initData)); return errHtml(`Error al iniciar pago: ${JSON.stringify(initData)}`); }
  } catch(e) { console.error('webpay_sub_create fetch error:', e.message); return errHtml('No se pudo conectar con Webpay. Intenta nuevamente.'); }

  const url = htmlEscape(initData.url); const tkn = htmlEscape(initData.token);
  res.setHeader('Content-Type','text/html;charset=utf-8');
  return res.status(200).send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Redirigiendo...</title></head><body><form id="f" method="POST" action="${url}"><input type="hidden" name="token_ws" value="${tkn}"></form><script>document.getElementById('f').submit();</script></body></html>`);
}

function _decryptP12Password(enc) {
  const key = Buffer.from(process.env.CERT_ENCRYPTION_KEY, 'hex');
  const buf = Buffer.from(enc, 'base64');
  const iv   = buf.subarray(0, 12);
  const tag  = buf.subarray(12, 28);
  const data = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return decipher.update(data, undefined, 'utf8') + decipher.final('utf8');
}

// Emite boleta Tipo 39 automáticamente usando el DTE propio de ATTEMPO SPA.
// Retorna { trackId, folio } o null si no hay CAF/cert configurado.
async function emitirBoletaAttempo(monto, descripcion, receptorNombre) {
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

  try {
    // Config DTE de ATTEMPO SPA
    const cfgR = await fetch(`${SUPABASE_URL}/rest/v1/dte_config?rut=eq.78442211-9&limit=1`, { headers: sh });
    const [cfg] = await cfgR.json().catch(() => []);
    if (!cfg) { console.warn('emitirBoletaAttempo: sin config DTE'); return null; }
    const cid = cfg.cliente_id;

    // CAF activo Tipo 39 (Boleta Electrónica)
    const cafR = await fetch(`${SUPABASE_URL}/rest/v1/dte_cafs?cliente_id=eq.${cid}&tipo_documento=eq.39&activo=eq.true&limit=1`, { headers: sh });
    const [caf] = await cafR.json().catch(() => []);
    if (!caf) { console.warn('emitirBoletaAttempo: sin CAF Tipo 39'); return null; }
    if (caf.folio_siguiente > caf.folio_hasta) { console.warn('emitirBoletaAttempo: CAF Tipo 39 agotado'); return null; }

    // Certificado activo
    const certR = await fetch(`${SUPABASE_URL}/rest/v1/dte_certificados?cliente_id=eq.${cid}&activo=eq.true&order=created_at.desc&limit=1`, { headers: sh });
    const [cert] = await certR.json().catch(() => []);
    if (!cert) { console.warn('emitirBoletaAttempo: sin certificado'); return null; }

    const p12Res = await fetch(`${SUPABASE_URL}/storage/v1/object/dte-certs/${cert.storage_path}`, { headers: sh });
    if (!p12Res.ok) { console.warn('emitirBoletaAttempo: no se pudo cargar .p12'); return null; }
    const p12Buffer = Buffer.from(await p12Res.arrayBuffer());

    const password = _decryptP12Password(cert.password_enc);
    const { privateKeyPem, certPem } = loadP12(p12Buffer, password);
    const { clavePrivadaPem } = parseCaf(caf.xml_caf);

    const folio    = caf.folio_siguiente;
    const montoInt = Math.round(Number(monto));
    const neto     = Math.round(montoInt / 1.19);
    const iva      = montoInt - neto;
    const fechaHoy = new Date().toISOString().slice(0, 10);

    const empresa = {
      rut: cfg.rut, razon_social: cfg.razon_social,
      giro: cfg.giro || 'Servicios de Tecnología',
      direccion: cfg.direccion || 'Santiago', comuna: cfg.comuna || 'Santiago',
      region: cfg.region || 'Santiago', email: cfg.email || '',
      acteco: cfg.acteco || '6209',
      fecha_resolucion: cfg.fecha_resolucion, numero_resolucion: cfg.numero_resolucion,
      ambiente: cfg.ambiente || 'produccion',
    };

    const docObj = {
      tipo_documento: 39, folio, fecha_emision: fechaHoy,
      receptor_rut: '66666666-6', receptor_nombre: receptorNombre || 'Consumidor Final',
      items: [{ descripcion: descripcion || 'Suscripcion attempo', cantidad: 1, precio_unitario: neto, total_linea: neto }],
      neto, iva, exento: 0, total: montoInt,
    };

    const dteXml    = buildDteXml(docObj, empresa);
    const dteFirmado = signDte(dteXml, privateKeyPem, certPem, caf.xml_caf, clavePrivadaPem, {
      tipoDoc: 39, rutEmisor: cfg.rut, folio, fechaEmision: fechaHoy,
      rutReceptor: '66666666-6', montoTotal: montoInt,
    });
    const envioDte = wrapEnvioDte(dteFirmado, empresa, { privateKeyPem, certPem, rutFirmante: cert.rut_firmante });
    const { trackId } = await sendToSii(envioDte, empresa, cert.rut_firmante, privateKeyPem, certPem);

    // Avanzar folio
    await fetch(`${SUPABASE_URL}/rest/v1/dte_cafs?id=eq.${caf.id}&cliente_id=eq.${cid}`, {
      method: 'PATCH', headers: { ...sh, Prefer: 'return=minimal' },
      body: JSON.stringify({ folio_siguiente: folio + 1, updated_at: new Date().toISOString() })
    }).catch(() => {});

    console.log(`emitirBoletaAttempo OK folio=${folio} trackId=${trackId}`);
    return { trackId, folio };
  } catch(e) {
    console.error('emitirBoletaAttempo error:', e.message);
    return null;
  }
}

async function handleWebpaySubReturn(req, res) {
  const cid       = req.query?.cid || null;
  const plan      = req.query?.plan || null;
  const tipo_plan = req.query?.tipo_plan || null;
  const token_ws  = req.body?.token_ws || req.query?.token_ws || null;
  const TBK_TOKEN = req.body?.TBK_TOKEN || req.query?.TBK_TOKEN || null;

  const redir = r => { const dest = `${BASE_URL}/pago-exitoso?tipo=plan&resultado=${r}${plan?'&plan='+encodeURIComponent(plan):''}`;res.setHeader('Content-Type','text/html;charset=utf-8');return res.status(200).send(`<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0;url=${dest}"></head><body></body></html>`); };

  if (TBK_TOKEN && !token_ws) return redir('cancelado');
  if (!token_ws) return redir('error');
  if (!cid || !plan) return redir('error');

  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  const mp  = await getAttempoWebpayCredentials();
  const baseUrl = mp.webpay_sandbox ? WEBPAY_INT_URL : WEBPAY_PROD_URL;

  let commitData;
  try {
    const r = await fetch(`${baseUrl}/transactions/${encodeURIComponent(token_ws)}`, { method:'PUT', headers:webpayHeaders(mp.webpay_commerce_code, mp.webpay_api_key_secret), signal:AbortSignal.timeout(15000) });
    commitData = await r.json();
    console.log(`WP_SUB_RET rc=${commitData.response_code??'absent'} plan=${plan} cid=${cid}`);
  } catch(e) { console.error('webpay_sub_return PUT error:', e.message); return redir('error'); }

  if (Number(commitData.response_code) !== 0) return redir('rechazado');

  const monto = Math.round(Number(commitData.amount || 0));
  const dias  = plan === 'anual' ? 365 : 30;

  // Extender suscripción atómicamente y obtener datos del cliente para email (SECURITY DEFINER)
  const referenciaPago = commitData.buy_order || token_ws || '';
  const rpcBody = { p_cliente_id: cid, p_dias: dias, p_plan: plan, p_tipo_plan: tipo_plan || '', p_monto: monto, p_plataforma: 'webpay', p_referencia: referenciaPago };
  console.log(`WP_SUB_RET rpc sending ${JSON.stringify(rpcBody)}`);
  let cli = null;
  const rpcResp = await fetch(`${SUPABASE_URL}/rest/v1/rpc/extend_suscripcion`, {
    method: 'POST',
    headers: { ...sh, Prefer: 'return=representation' },
    body: JSON.stringify(rpcBody)
  }).catch(e => { console.error('webpay_sub_return rpc error:', e.message); return null; });
  if (rpcResp) {
    const rpcText = await rpcResp.text().catch(() => '?');
    console.log(`WP_SUB_RET rpc status=${rpcResp.status} body=${rpcText.slice(0,200)}`);
    try {
      const rpcData = JSON.parse(rpcText);
      if (rpcData && typeof rpcData === 'object' && !Array.isArray(rpcData) && rpcData.nombre_negocio !== undefined) {
        cli = { nombre_negocio: rpcData.nombre_negocio, email: rpcData.email };
      }
    } catch(e) {}
  }

  const PLAN_LABELS = { inicio:'Agenda Esencial', pro:'Pro', clinica_ia:'Business' };
  const planLabel = `${PLAN_LABELS[tipo_plan] ? PLAN_LABELS[tipo_plan] + ' ' : ''}${plan === 'anual' ? 'Anual' : 'Mensual'}`;
  const dteResult = await emitirBoletaAttempo(monto, `Suscripcion attempo ${planLabel}`, cli?.nombre_negocio).catch(() => null);

  // Notificación interna — se hace con await para que Vercel no corte el proceso
  try {
    if (process.env.RESEND_API_KEY) {
      const fechaHoy  = new Date().toLocaleDateString('es-CL', { weekday:'long', day:'numeric', month:'long', year:'numeric' });
      const montoFmt  = `$${monto.toLocaleString('es-CL')}`;
      const referencia = commitData.buy_order || token_ws || '—';
      const boletaInfo = dteResult
        ? `<p style="font-size:12px;color:#6b7280;margin:16px 0 0">Boleta electrónica emitida al SII — Folio N° ${dteResult.folio} · Track ${dteResult.trackId}</p>`
        : `<p style="font-size:12px;color:#e57373;margin:16px 0 0">⚠ Boleta pendiente de emitir (CAF Tipo 39 no cargado).</p>`;

      const html = `<div style="font-family:Inter,sans-serif;max-width:560px;margin:auto;padding:32px 24px">
        <img src="${BASE_URL}/logo_attempo.png" alt="attempo" style="height:32px;margin-bottom:24px">
        <h2 style="font-size:18px;font-weight:700;color:#1a1a2e;margin:0 0 6px">Nuevo pago de suscripción recibido</h2>
        <p style="font-size:13px;color:#6b7280;margin:0 0 24px">${fechaHoy}</p>
        <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:24px">
          <tr style="border-bottom:1px solid #e5e7eb"><td style="padding:10px 0;color:#6b7280;width:40%">Negocio</td><td style="padding:10px 0;font-weight:600;color:#1a1a2e">${cli?.nombre_negocio || '—'}</td></tr>
          <tr style="border-bottom:1px solid #e5e7eb"><td style="padding:10px 0;color:#6b7280">Email cliente</td><td style="padding:10px 0;color:#1a1a2e">${cli?.email || '—'}</td></tr>
          ${cli?.rut ? `<tr style="border-bottom:1px solid #e5e7eb"><td style="padding:10px 0;color:#6b7280">RUT</td><td style="padding:10px 0;color:#1a1a2e">${cli.rut}</td></tr>` : ''}
          <tr style="border-bottom:1px solid #e5e7eb"><td style="padding:10px 0;color:#6b7280">Plan</td><td style="padding:10px 0;font-weight:600;color:#6C5CE4">${planLabel}</td></tr>
          <tr style="border-bottom:1px solid #e5e7eb"><td style="padding:10px 0;color:#6b7280">Monto</td><td style="padding:10px 0;font-weight:700;font-size:18px;color:#1a1a2e">${montoFmt}</td></tr>
          <tr style="border-bottom:1px solid #e5e7eb"><td style="padding:10px 0;color:#6b7280">Plataforma</td><td style="padding:10px 0;color:#1a1a2e">Webpay (Transbank)</td></tr>
          <tr><td style="padding:10px 0;color:#6b7280">Referencia</td><td style="padding:10px 0;font-size:12px;color:#6b7280;font-family:monospace">${referencia}</td></tr>
        </table>
        ${boletaInfo}
      </div>`;

      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: 'attempo <noreply@attempo.cl>', to: ['contacto@attempo.cl'], subject: `Nuevo pago — ${cli?.nombre_negocio || cid} (${planLabel} ${montoFmt})`, html })
      });

      if (cli?.email) {
        const boletaCliente = dteResult
          ? `<p style="font-size:13px;color:#6b7280;margin:0 0 24px">Tu boleta electrónica fue emitida al SII — Folio N° <strong>${dteResult.folio}</strong>.</p>`
          : '';
        const htmlCliente = `<div style="font-family:Inter,sans-serif;max-width:560px;margin:auto;padding:32px 24px">
          <img src="${BASE_URL}/logo_attempo.png" alt="attempo" style="height:32px;margin-bottom:24px">
          <h2 style="font-size:18px;font-weight:700;color:#1a1a2e;margin:0 0 8px">¡Tu pago fue recibido!</h2>
          <p style="font-size:14px;color:#374151;margin:0 0 8px">Hola <strong>${cli.nombre_negocio}</strong>, tu suscripción <strong>${planLabel}</strong> por <strong>${montoFmt}</strong> fue procesada exitosamente.</p>
          <p style="font-size:14px;color:#374151;margin:0 0 24px">Tu cuenta está activa y puedes acceder a todas las funcionalidades de tu plan.</p>
          ${boletaCliente}
          <a href="https://app.attempo.cl/admin" target="_blank" style="display:inline-block;background:#f5f3ff;color:#6C5CE4;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:700;font-size:14px;border:1.5px solid #c4b5fd">Ir al panel →</a>
          <p style="font-size:12px;color:#9ca3af;margin-top:24px">attempo · <a href="https://attempo.cl" style="color:#6C5CE4;text-decoration:none">attempo.cl</a> · contacto@attempo.cl</p>
        </div>`;
        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: 'attempo <noreply@attempo.cl>', to: [cli.email], subject: `Tu suscripción attempo está activa — ${planLabel}`, html: htmlCliente })
        }).catch(e => console.error('webpay_sub_return email cliente error:', e.message));
      }
    }
  } catch(e) { console.error('webpay_sub_return email notif error:', e.message); }

  console.log('webpay_sub_return: plan activado cliente_id=', cid, 'plan=', plan);
  return redir('ok');
}

async function handleWebpayRecCreate(req, res) {
  const { cid, subtipo, codigo, monto, t } = req.body || {};
  const errHtml = msg => { res.setHeader('Content-Type','text/html;charset=utf-8'); return res.status(400).send(`<!DOCTYPE html><html><body><p>${htmlEscape(msg)}</p></body></html>`); };
  if (!cid || !subtipo || !codigo || !monto || !t) return errHtml('Parámetros inválidos.');
  if (!verifyRecToken(t, cid, subtipo, codigo, monto)) return errHtml('Token inválido o expirado.');

  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  const mp  = await getAttempoWebpayCredentials();
  if (!mp.webpay_commerce_code || !mp.webpay_api_key_secret) return errHtml('Webpay no está configurado en attempo.');

  const baseUrl  = mp.webpay_sandbox ? WEBPAY_INT_URL : WEBPAY_PROD_URL;
  const montoInt = Math.round(Number(monto));
  const tc       = subtipo === 'topup' ? 'T' : 'M';
  const suffix   = String(Date.now() % 1000000).padStart(6, '0');
  const buy_order = `REC${tc}${codigo}${cid.replace(/-/g,'').slice(0,13)}${suffix}`.slice(0, 26);
  const return_url = `${BASE_URL}/api/flow?tipo=webpay_rec_return&cid=${encodeURIComponent(cid)}&subtipo=${encodeURIComponent(subtipo)}&codigo=${encodeURIComponent(codigo)}`;

  let initData;
  try {
    const r = await fetch(`${baseUrl}/transactions`, { method:'POST', headers:webpayHeaders(mp.webpay_commerce_code, mp.webpay_api_key_secret), body:JSON.stringify({ buy_order, session_id:cid, amount:montoInt, return_url }) });
    initData = await r.json();
    if (!r.ok || !initData.token || !initData.url) { console.error('webpay_rec_create error:', JSON.stringify(initData)); return errHtml(`Error al iniciar pago: ${JSON.stringify(initData)}`); }
  } catch(e) { console.error('webpay_rec_create fetch error:', e.message); return errHtml('No se pudo conectar con Webpay. Intenta nuevamente.'); }

  const url = htmlEscape(initData.url); const tkn = htmlEscape(initData.token);
  res.setHeader('Content-Type','text/html;charset=utf-8');
  return res.status(200).send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Redirigiendo...</title></head><body><form id="f" method="POST" action="${url}"><input type="hidden" name="token_ws" value="${tkn}"></form><script>document.getElementById('f').submit();</script></body></html>`);
}

async function handleWebpayRecReturn(req, res) {
  const cid     = req.query?.cid || null;
  const subtipo = req.query?.subtipo || null;
  const codigo  = req.query?.codigo || null;
  const token_ws  = req.body?.token_ws || req.query?.token_ws || null;
  const TBK_TOKEN = req.body?.TBK_TOKEN || req.query?.TBK_TOKEN || null;

  const redir = r => { const dest = r === 'ok' ? `${BASE_URL}/admin.html?rec_ok=1` : `${BASE_URL}/admin.html?rec_error=${r}`;res.setHeader('Content-Type','text/html;charset=utf-8');return res.status(200).send(`<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0;url=${dest}"></head><body></body></html>`); };

  if (TBK_TOKEN && !token_ws) return redir('cancelado');
  if (!token_ws) return redir('error');
  if (!cid || !subtipo || !codigo) return redir('error');

  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  const mp  = await getAttempoWebpayCredentials();
  const baseUrl = mp.webpay_sandbox ? WEBPAY_INT_URL : WEBPAY_PROD_URL;

  let commitData;
  try {
    const r = await fetch(`${baseUrl}/transactions/${encodeURIComponent(token_ws)}`, { method:'PUT', headers:webpayHeaders(mp.webpay_commerce_code, mp.webpay_api_key_secret), signal:AbortSignal.timeout(15000) });
    commitData = await r.json();
  } catch(e) { console.error('webpay_rec_return PUT error:', e.message); return redir('error'); }

  if (Number(commitData.response_code) !== 0) return redir('rechazado');

  const mapa = subtipo === 'topup' ? REC_TOPUP : subtipo === 'mensual' ? REC_MENSUAL : null;
  if (!mapa || !mapa[codigo]) return redir('error');
  const cantidad = mapa[codigo].cant;

  const cr = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cid)}&select=rec_mes_limit_extra,rec_limite_extra_mensual,rec_mes_key,nombre_negocio,email&limit=1`, { headers: sh });
  const [cli] = await cr.json();
  const mesActual = new Date().toISOString().slice(0, 7);
  const monto = mapa[codigo].monto;
  const patch = subtipo === 'topup'
    ? { rec_mes_limit_extra: ((cli?.rec_mes_key === mesActual ? cli.rec_mes_limit_extra : 0) || 0) + cantidad, rec_mes_key: mesActual }
    : { rec_limite_extra_mensual: (cli?.rec_limite_extra_mensual || 0) + cantidad };

  await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cid)}`, { method:'PATCH', headers:{...sh,Prefer:'return=minimal'}, body:JSON.stringify(patch) }).catch(e => console.error('webpay_rec_return patch error:', e.message));

  const dteDescRec = `Pack recordatorios attempo ${cantidad} recordatorios (${subtipo})`;
  const dteResultRec = await emitirBoletaAttempo(monto, dteDescRec, cli?.nombre_negocio).catch(() => null);

  try {
    if (process.env.RESEND_API_KEY) {
      const montoFmt = `$${monto.toLocaleString('es-CL')}`;
      const boletaRec = dteResultRec
        ? `<p style="font-size:12px;color:#6b7280;margin:16px 0 0">Boleta emitida al SII — Folio N° ${dteResultRec.folio} · Track ${dteResultRec.trackId}</p>`
        : `<p style="font-size:12px;color:#e57373;margin:16px 0 0">⚠ Boleta pendiente (CAF Tipo 39 no cargado).</p>`;
      const htmlRec = `<div style="font-family:Inter,sans-serif;max-width:560px;margin:auto;padding:32px 24px">
        <img src="${BASE_URL}/logo_attempo.png" alt="attempo" style="height:32px;margin-bottom:24px">
        <h2 style="font-size:18px;font-weight:700;color:#1a1a2e;margin:0 0 6px">Nuevo pago de pack recibido</h2>
        <table style="width:100%;border-collapse:collapse;font-size:14px;margin-bottom:24px">
          <tr style="border-bottom:1px solid #e5e7eb"><td style="padding:10px 0;color:#6b7280;width:40%">Negocio</td><td style="padding:10px 0;font-weight:600;color:#1a1a2e">${cli?.nombre_negocio || '—'}</td></tr>
          <tr style="border-bottom:1px solid #e5e7eb"><td style="padding:10px 0;color:#6b7280">Pack</td><td style="padding:10px 0;color:#1a1a2e">${cantidad} recordatorios (${subtipo})</td></tr>
          <tr style="border-bottom:1px solid #e5e7eb"><td style="padding:10px 0;color:#6b7280">Monto</td><td style="padding:10px 0;font-weight:700;font-size:18px;color:#1a1a2e">${montoFmt}</td></tr>
          <tr><td style="padding:10px 0;color:#6b7280">Plataforma</td><td style="padding:10px 0;color:#1a1a2e">Webpay (Transbank)</td></tr>
        </table>
        ${boletaRec}
      </div>`;
      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: 'attempo <noreply@attempo.cl>', to: ['contacto@attempo.cl'], subject: `Nuevo pack — ${cli?.nombre_negocio || cid} (${cantidad} recordatorios ${montoFmt})`, html: htmlRec })
      });
    }
  } catch(e) { console.error('webpay_rec_return email error:', e.message); }

  console.log(`webpay_rec_return: +${cantidad} recordatorios (${subtipo}) cliente=${cid}`);
  return redir('ok');
}

/* ════════════════════════════════════════════
   WEBPAY — COTIZACIONES (pago de cotización por cliente)
   ════════════════════════════════════════════ */

async function handleWebpayCotCreate(req, res) {
  const cot_token = req.query.cot_token;
  const errHtml = msg => { res.setHeader('Content-Type','text/html;charset=utf-8'); return res.status(400).send(`<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body style="font-family:sans-serif;padding:40px;color:#dc2626"><p>${htmlEscape(msg)}</p></body></html>`); };
  if (!cot_token) return errHtml('Token inválido.');

  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}` };

  const rCot = await fetch(`${SUPABASE_URL}/rest/v1/cotizaciones?token_respuesta=eq.${encodeURIComponent(cot_token)}&limit=1`, { headers: sh });
  const cot  = (await rCot.json())[0];
  if (!cot) return errHtml('Cotización no encontrada.');

  const rCli = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cot.cliente_id}&select=metodos_pago&limit=1`, { headers: sh });
  const mp   = (await rCli.json())[0]?.metodos_pago || {};
  if (!mediosHabilitados(mp).webpay) return errHtml('Webpay no está configurado para este negocio.');

  const neto  = (cot.items || []).reduce((s, it) => s + (parseFloat(it.precio_unitario)||0)*(parseFloat(it.cantidad)||1)*(1-(parseFloat(it.descuento)||0)/100), 0);
  const total = cot.incluye_iva ? Math.round(neto * 1.19) : Math.round(neto);
  if (total <= 0) return errHtml('El monto de la cotización no es válido.');

  const baseUrl    = mp.webpay_sandbox ? WEBPAY_INT_URL : WEBPAY_PROD_URL;
  const suffix     = String(Date.now() % 1000000).padStart(6, '0');
  const buy_order  = `COT${cot.id.replace(/-/g,'').slice(0,18)}${suffix}`.slice(0, 26);
  const return_url = `${BASE_URL}/api/flow?tipo=webpay_cot_return&cot_token=${encodeURIComponent(cot_token)}`;

  let initData;
  try {
    const r = await fetch(`${baseUrl}/transactions`, { method:'POST', headers:webpayHeaders(mp.webpay_commerce_code, mp.webpay_api_key_secret), body:JSON.stringify({ buy_order, session_id:cot.id, amount:total, return_url }) });
    initData = await r.json();
    if (!r.ok || !initData.token || !initData.url) { console.error('webpay_cot_create error:', JSON.stringify(initData)); return errHtml(`Error al iniciar pago Webpay.`); }
  } catch(e) { console.error('webpay_cot_create fetch error:', e.message); return errHtml('No se pudo conectar con Webpay. Intenta nuevamente.'); }

  const url = htmlEscape(initData.url); const tkn = htmlEscape(initData.token);
  res.setHeader('Content-Type','text/html;charset=utf-8');
  return res.status(200).send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Redirigiendo...</title></head><body><form id="f" method="POST" action="${url}"><input type="hidden" name="token_ws" value="${tkn}"></form><script>document.getElementById('f').submit();</script></body></html>`);
}

async function handleWebpayCotReturn(req, res) {
  const cot_token = req.query.cot_token;
  const token_ws  = req.body?.token_ws || req.query.token_ws;
  const redir = (status) => res.redirect(`${BASE_URL}/cotizacion?token=${encodeURIComponent(cot_token || '')}&pago=${status}`);
  if (!cot_token || !token_ws) return redir('error');

  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}` };
  const shJ = { ...sh, 'Content-Type': 'application/json' };

  const rCot = await fetch(`${SUPABASE_URL}/rest/v1/cotizaciones?token_respuesta=eq.${encodeURIComponent(cot_token)}&limit=1`, { headers: sh });
  const cot  = (await rCot.json())[0];
  if (!cot) return redir('error');

  const rCli = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cot.cliente_id}&select=metodos_pago&limit=1`, { headers: sh });
  const mp   = (await rCli.json())[0]?.metodos_pago || {};
  if (!mp.webpay_commerce_code || !mp.webpay_api_key_secret) return redir('error');

  const baseUrl = mp.webpay_sandbox ? WEBPAY_INT_URL : WEBPAY_PROD_URL;
  try {
    const r    = await fetch(`${baseUrl}/transactions/${token_ws}`, { method:'PUT', headers:webpayHeaders(mp.webpay_commerce_code, mp.webpay_api_key_secret) });
    const data = await r.json();
    console.log('webpay_cot_return: status=', data.status, 'response_code=', data.response_code);
    if (data.status === 'AUTHORIZED' && data.response_code === 0) {
      await fetch(`${SUPABASE_URL}/rest/v1/cotizaciones?token_respuesta=eq.${encodeURIComponent(cot_token)}`, {
        method:'PATCH', headers:{ ...shJ, Prefer:'return=minimal' },
        body: JSON.stringify({ estado:'pagada', respuesta:{ ...(cot.respuesta||{}), pago:{ metodo:'webpay', monto:data.amount, fecha:new Date().toISOString(), order:data.buy_order } } })
      });
      return redir('ok');
    }
    return redir('cancelado');
  } catch(e) { console.error('webpay_cot_return error:', e.message); return redir('error'); }
}

/* ════════════════════════════════════════════
   MERCADO PAGO — OAuth + Pagos
   ════════════════════════════════════════════ */

async function refreshMPToken(cid, mp, sh) {
  if (!mp.mp_refresh_token) return null;
  try {
    const tr = await fetch('https://api.mercadopago.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ grant_type: 'refresh_token', client_id: process.env.MP_CLIENT_ID, client_secret: process.env.MP_CLIENT_SECRET, refresh_token: mp.mp_refresh_token })
    });
    const td = await tr.json();
    if (!td.access_token) { console.error('refreshMPToken: no access_token', JSON.stringify(td)); return null; }
    mp.mp_access_token  = td.access_token;
    mp.mp_refresh_token = td.refresh_token || mp.mp_refresh_token;
    await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cid)}`, {
      method: 'PATCH', headers: { ...sh, Prefer: 'return=minimal' },
      body: JSON.stringify({ metodos_pago: mp })
    });
    return td.access_token;
  } catch(e) { console.error('refreshMPToken error:', e.message); return null; }
}

async function handleMPConnect(req, res) {
  const cid = req.query.cid;
  if (!cid) return res.status(400).send('Missing cid');
  const state = Buffer.from(JSON.stringify({ cid })).toString('base64url');
  const redirectUri = process.env.MP_REDIRECT_URI || `${BASE_URL}/api/flow?tipo=mp_callback`;
  const url = `https://auth.mercadopago.com/authorization?client_id=${process.env.MP_CLIENT_ID}&response_type=code&platform_id=mp&state=${state}&redirect_uri=${encodeURIComponent(redirectUri)}`;
  return res.redirect(302, url);
}

async function handleMPCallback(req, res) {
  const { code, state, error } = req.query;
  if (error || !code) {
    console.error('mp_callback error:', error || 'no code');
    return res.redirect(302, '/admin.html?mp_error=1');
  }
  let cid;
  try { cid = JSON.parse(Buffer.from(state, 'base64url').toString()).cid; }
  catch(e) { return res.status(400).send('Invalid state'); }

  const redirectUri = process.env.MP_REDIRECT_URI || `${BASE_URL}/api/flow?tipo=mp_callback`;
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

  let tokenData;
  try {
    const tr = await fetch('https://api.mercadopago.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ client_id: process.env.MP_CLIENT_ID, client_secret: process.env.MP_CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: redirectUri })
    });
    tokenData = await tr.json();
  } catch(e) { console.error('mp_callback token exchange:', e.message); return res.redirect(302, '/admin.html?mp_error=1'); }

  if (!tokenData.access_token) { console.error('mp_callback: no token', JSON.stringify(tokenData)); return res.redirect(302, '/admin.html?mp_error=1'); }

  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cid)}&select=metodos_pago&limit=1`, { headers: sh });
    const [cli] = await r.json();
    const mp = cli?.metodos_pago || {};
    mp.mp_connected    = true;
    mp.mp_access_token = tokenData.access_token;
    mp.mp_refresh_token= tokenData.refresh_token || null;
    mp.mp_user_id      = String(tokenData.user_id || '');
    mp.mp_public_key   = tokenData.public_key || null;
    mp.mp_sandbox      = false;
    await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cid)}`, { method:'PATCH', headers:{...sh,Prefer:'return=minimal'}, body:JSON.stringify({metodos_pago:mp}) });
  } catch(e) { console.error('mp_callback: save token:', e.message); return res.redirect(302, '/admin.html?mp_error=1'); }

  return res.redirect(302, '/admin.html?mp_connected=1');
}

async function handleMPDisconnect(req, res) {
  const session = verifySessionToken(req.headers['x-session-token']);
  if (!session) return res.status(401).json({ error: 'No autorizado' });
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  const cid = session.cliente_id;
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cid)}&select=metodos_pago&limit=1`, { headers: sh });
    const [cli] = await r.json();
    const mp = cli?.metodos_pago || {};
    delete mp.mp_connected; delete mp.mp_access_token; delete mp.mp_refresh_token; delete mp.mp_user_id; delete mp.mp_public_key;
    await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cid)}`, { method:'PATCH', headers:{...sh,Prefer:'return=minimal'}, body:JSON.stringify({metodos_pago:mp}) });
    return res.json({ ok: true });
  } catch(e) { return res.status(500).json({ error: e.message }); }
}

async function confirmMPSubPayment(paymentId, extRef) {
  // extRef: "SUB-{cid}-{plan}-{tipo_plan}"
  const parts = extRef.split('-');
  if (parts.length < 4) { console.error('mp_sub_confirm: extRef inválido', extRef); return; }
  // cid es un UUID (5 partes separadas por guión), reconstruir
  // handleSubPayment arma "SUB-{cid}-{plan}-{tipo_plan}" (plan = penúltimo).
  // Se acepta también el orden inverso por compatibilidad.
  const _ult = parts[parts.length - 1], _pen = parts[parts.length - 2];
  const plan      = ['mensual','anual'].includes(_pen) ? _pen : _ult;
  const tipo_plan = ['mensual','anual'].includes(_pen) ? _ult : _pen;
  const cid       = parts.slice(1, parts.length - 2).join('-');
  if (!['mensual','anual'].includes(plan)) { console.error('mp_sub_confirm: plan inválido', plan); return; }

  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

  // Obtener monto desde MP
  let monto = 0;
  try {
    const appToken = process.env.MP_ACCESS_TOKEN;
    const pr = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
      headers: { Authorization: `Bearer ${appToken}`, Accept: 'application/json' }
    });
    const pd = await pr.json();
    monto = pd.transaction_amount || 0;
  } catch(e) { console.error('mp_sub_confirm: fetch payment error', e.message); }

  const dias = plan === 'anual' ? 365 : 30;
  const rpcBody = { p_cliente_id: cid, p_dias: dias, p_plan: plan, p_tipo_plan: tipo_plan, p_monto: monto, p_plataforma: 'mercadopago', p_referencia: String(paymentId) };
  let cli = null;
  try {
    const rpcResp = await fetch(`${SUPABASE_URL}/rest/v1/rpc/extend_suscripcion`, {
      method: 'POST',
      headers: { ...sh, Prefer: 'return=representation' },
      body: JSON.stringify(rpcBody)
    });
    const rpcText = await rpcResp.text();
    console.log(`mp_sub_confirm rpc status=${rpcResp.status} body=${rpcText.slice(0,200)}`);
    const rpcData = JSON.parse(rpcText);
    if (rpcData && typeof rpcData === 'object' && !Array.isArray(rpcData) && rpcData.nombre_negocio !== undefined) {
      cli = { nombre_negocio: rpcData.nombre_negocio, email: rpcData.email };
    }
  } catch(e) { console.error('mp_sub_confirm rpc error:', e.message); return; }

  const PLAN_LABELS_SUB = { inicio: 'Plan Inicio', pro: 'Plan Pro', clinica_ia: 'Plan Business' };
  const planLabel = (PLAN_LABELS_SUB[tipo_plan] || 'attempo') + ' ' + (plan === 'anual' ? 'anual' : 'mensual');
  const montoFmt  = '$' + Math.round(monto).toLocaleString('es-CL');

  // Emitir boleta electrónica automáticamente
  const dteResult = await emitirBoletaAttempo(monto, `Suscripcion attempo ${planLabel}`, cli?.nombre_negocio).catch(() => null);

  if (cli?.email && process.env.RESEND_API_KEY) {
    const boletaCliente = dteResult
      ? `<p style="font-size:13px;color:#6b7280;margin:16px 0 0">Tu boleta electrónica fue emitida al SII — Folio N° <strong>${dteResult.folio}</strong>.</p>`
      : '';
    const boletaInterno = dteResult
      ? `<p style="font-size:12px;color:#6b7280;margin:16px 0 0">Boleta emitida — Folio N° ${dteResult.folio} · Track ${dteResult.trackId}</p>`
      : `<p style="font-size:12px;color:#e57373;margin:16px 0 0">⚠ Boleta pendiente (CAF Tipo 39 no cargado).</p>`;
    const htmlCliente = `<div style="font-family:Inter,sans-serif;max-width:520px;margin:auto;padding:32px 24px"><img src="${BASE_URL}/logo_attempo.png" alt="attempo" style="height:36px;margin-bottom:28px"><h2 style="font-size:20px;font-weight:700;color:#1a1a2e;margin:0 0 8px">¡Pago recibido!</h2><p style="font-size:14px;color:#6b7280;margin:0 0 24px">Hola ${htmlEscape(cli.nombre_negocio)}, tu suscripción <strong>${htmlEscape(planLabel)}</strong> fue activada por <strong style="color:#6C5CE4">${montoFmt}</strong>.</p>${boletaCliente}<a href="${BASE_URL}/admin.html" style="display:inline-block;margin-top:24px;padding:11px 24px;background:#6C5CE4;color:#fff;border-radius:8px;text-decoration:none;font-size:14px;font-weight:600">Ir a mi panel →</a><p style="margin-top:32px;color:#bbb;font-size:11px">attempo · contacto@attempo.cl</p></div>`;
    const htmlInterno = `<div style="font-family:Inter,sans-serif;max-width:520px;margin:auto;padding:32px 24px"><h2 style="font-size:18px;font-weight:700;color:#1a1a2e;margin:0 0 8px">Nuevo pago MP — ${htmlEscape(cli.nombre_negocio)}</h2><p style="font-size:14px;color:#6b7280;margin:0 0 8px">${htmlEscape(planLabel)} · ${montoFmt} · PaymentID: ${paymentId}</p>${boletaInterno}</div>`;
    fetch('https://api.resend.com/emails', { method:'POST', headers:{Authorization:`Bearer ${process.env.RESEND_API_KEY}`,'Content-Type':'application/json'}, body:JSON.stringify({ from:'attempo <noreply@attempo.cl>', to:[cli.email], subject:`Suscripción activada — ${planLabel}`, html:htmlCliente }) }).catch(() => {});
    fetch('https://api.resend.com/emails', { method:'POST', headers:{Authorization:`Bearer ${process.env.RESEND_API_KEY}`,'Content-Type':'application/json'}, body:JSON.stringify({ from:'attempo <noreply@attempo.cl>', to:['contacto@attempo.cl'], subject:`Nuevo pago MP — ${cli.nombre_negocio} (${planLabel} ${montoFmt})`, html:htmlInterno }) }).catch(() => {});
  }
}

async function confirmMPPayment(paymentId, cita_id) {
  // Las preferencias de citas usan external_reference 'CITA-<uuid>'.
  cita_id = String(cita_id || '').replace(/^CITA-/, '');
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

  const cr = await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}&select=*&limit=1`, { headers: sh });
  const [cita] = await cr.json();
  if (!cita || cita.estado_pago === 'pagado') return;

  // Get seller token to fetch payment details
  const rcli = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cita.cliente_id)}&select=nombre_negocio,metodos_pago&limit=1`, { headers: sh });
  const [cli] = await rcli.json();
  let sellerToken = cli?.metodos_pago?.mp_access_token;
  if (!sellerToken) { console.error('confirmMPPayment: negocio sin token MP propio, cita', cita_id); return; }

  // Fetch payment details for voucher
  let mp_voucher = { payment_id: String(paymentId) };
  let pdRef = null;
  try {
    let pr = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`, {
      headers: { Authorization: `Bearer ${sellerToken}`, Accept: 'application/json' }
    });
    if (pr.status === 401 && cli?.metodos_pago?.mp_refresh_token) {
      const mp = cli.metodos_pago;
      const newToken = await refreshMPToken(cita.cliente_id, mp, sh);
      if (newToken) {
        sellerToken = newToken;
        pr = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
          headers: { Authorization: `Bearer ${sellerToken}`, Accept: 'application/json' }
        });
      }
    }
    const pd = await pr.json();
    pdRef = pd.external_reference || null;
    if (pd.status === 'approved') {
      mp_voucher = {
        payment_id:   String(pd.id),
        amount:       pd.transaction_amount,
        date:         pd.date_approved || pd.date_created,
        card_last4:   pd.card?.last_four_digits || null,
        card_brand:   pd.payment_method_id || null,
        installments: pd.installments || 1,
        payer_email:  pd.payer?.email || null,
        status:       pd.status
      };
    }
  } catch(e) { console.error('mp_confirm fetch payment:', e.message); }

  // Solo se marca pagada si Mercado Pago confirma un pago APROBADO de ESTA cita.
  if (mp_voucher.status !== 'approved') { console.warn('mp_confirm: pago no aprobado o no verificable', paymentId, cita_id); return; }
  const ref = String(pdRef || '').replace(/^CITA-/, '');
  if (ref !== cita_id) { console.warn('mp_confirm: external_reference no coincide', paymentId, cita_id); return; }

  await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}&estado_pago=neq.pagado`, {
    method: 'PATCH', headers: { ...sh, Prefer: 'return=minimal' },
    body: JSON.stringify({ estado: 'confirmed', estado_pago: 'pagado', metodo_pago: 'mercadopago', mp_payment_id: String(paymentId), mp_voucher })
  });

  if (cita.email_paciente) {
    try {
      const fechaFmt = cita.fecha ? new Date(cita.fecha+'T12:00:00').toLocaleDateString('es-CL',{weekday:'long',day:'numeric',month:'long'}) : '';
      const emailHtml = `<div style="font-family:Inter,sans-serif;max-width:520px;margin:auto;padding:32px 24px"><img src="${BASE_URL}/logo_attempo.png" alt="attempo" style="height:36px;margin-bottom:28px"><h2 style="font-size:20px;font-weight:700;color:#1a1a2e;margin:0 0 8px">¡Pago confirmado!</h2><p style="font-size:14px;color:#6b7280;margin:0 0 24px">Hola ${cita.nombre_paciente||''}, tu pago fue procesado correctamente. Tu cita${fechaFmt?' del '+fechaFmt:''} en <strong>${cli?.nombre_negocio||'attempo'}</strong> está confirmada.</p><div style="background:#f0fdf4;border-radius:12px;padding:20px;margin-bottom:24px;border:1.5px solid #22c55e"><div style="font-size:13px;color:#15803d;margin-bottom:4px">Total pagado</div><div style="font-size:28px;font-weight:700;color:#1a1a2e">$${Number(cita.precio||0).toLocaleString('es-CL')}</div><div style="font-size:12px;color:#6b7280;margin-top:4px">N° operación: ${paymentId}</div></div><p style="font-size:12px;color:#9ca3af;text-align:center">Pago procesado por Mercado Pago</p></div>`;
      await fetch('https://api.resend.com/emails', { method:'POST', headers:{Authorization:`Bearer ${process.env.RESEND_API_KEY}`,'Content-Type':'application/json'}, body:JSON.stringify({ from:'attempo <noreply@attempo.cl>', to:[cita.email_paciente], subject:`Pago confirmado — ${cli?.nombre_negocio||'attempo'}`, html:emailHtml }) });
    } catch(e) { console.error('mp_confirm email:', e.message); }
  }
}

async function confirmMPPaymentCot(paymentId, cotId) {
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  const cr = await fetch(`${SUPABASE_URL}/rest/v1/cotizaciones?id=eq.${encodeURIComponent(cotId)}&select=*&limit=1`, { headers: sh });
  const [cot] = await cr.json();
  if (!cot || cot.estado === 'pagada') return;
  await fetch(`${SUPABASE_URL}/rest/v1/cotizaciones?id=eq.${encodeURIComponent(cotId)}`, {
    method: 'PATCH', headers: { ...sh, Prefer: 'return=minimal' },
    body: JSON.stringify({ estado: 'pagada', mp_payment_id: String(paymentId) })
  });
  const emailDest = cot.datos_destinatario?.email;
  if (emailDest) {
    try {
      const rcli = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cot.cliente_id)}&select=nombre_negocio&limit=1`, { headers: sh });
      const [cli] = await rcli.json();
      const emailHtml = `<div style="font-family:Inter,sans-serif;max-width:520px;margin:auto;padding:32px 24px"><img src="${BASE_URL}/logo_attempo.png" alt="attempo" style="height:36px;margin-bottom:28px"><h2 style="font-size:20px;font-weight:700;color:#1a1a2e;margin:0 0 8px">¡Pago recibido!</h2><p style="font-size:14px;color:#6b7280;margin:0 0 24px">Tu cotización N° ${cot.numero || ''} de <strong>${cli?.nombre_negocio || 'attempo'}</strong> ha sido pagada exitosamente.</p><div style="background:#f0fdf4;border-radius:12px;padding:20px;margin-bottom:24px;border:1.5px solid #22c55e"><div style="font-size:13px;color:#15803d;margin-bottom:4px">N° operación</div><div style="font-size:20px;font-weight:700;color:#1a1a2e">${paymentId}</div></div><p style="font-size:12px;color:#9ca3af;text-align:center">Pago procesado por Mercado Pago</p></div>`;
      await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: 'attempo <noreply@attempo.cl>', to: [emailDest], subject: `Pago confirmado — Cotización N° ${cot.numero || ''}`, html: emailHtml }) });
    } catch(e) { console.error('mp_cot confirm email:', e.message); }
  }
}

async function handleMPWebhook(req, res) {
  const paymentId = req.query.id || req.query['data.id'] || req.body?.data?.id;
  const topic = req.query.topic || req.query.type || req.body?.type;

  // Verificar firma x-signature si MP_WEBHOOK_SECRET está configurado
  const mpWebhookSecret = process.env.MP_WEBHOOK_SECRET;
  if (mpWebhookSecret) {
    const xSig = req.headers['x-signature'] || '';
    const xReqId = req.headers['x-request-id'] || '';
    const tsMatch = xSig.match(/ts=([^,]+)/);
    const v1Match = xSig.match(/v1=([^,]+)/);
    if (!tsMatch || !v1Match) { res.status(200).end(); return; }
    const ts = tsMatch[1], v1 = v1Match[1];
    const manifest = `id:${paymentId || ''};request-id:${xReqId};ts:${ts};`;
    const expected = crypto.createHmac('sha256', mpWebhookSecret).update(manifest).digest('hex');
    try {
      const b1 = Buffer.from(v1, 'hex'), b2 = Buffer.from(expected, 'hex');
      if (b1.length !== b2.length || !crypto.timingSafeEqual(b1, b2)) { res.status(200).end(); return; }
    } catch { res.status(200).end(); return; }
  }

  res.status(200).end();
  if ((topic !== 'payment' && topic !== 'payments') || !paymentId) return;
  try {
    const appToken = process.env.MP_ACCESS_TOKEN;
    if (!appToken) return;
    const pr = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
      headers: { Authorization: `Bearer ${appToken}`, Accept: 'application/json' }
    });
    const payment = await pr.json();
    if (payment.status !== 'approved' || !payment.external_reference) return;
    const extRef = payment.external_reference;
    if (extRef.startsWith('SUB-')) {
      await confirmMPSubPayment(paymentId, extRef);
    } else if (extRef.startsWith('COT-')) {
      await confirmMPPaymentCot(paymentId, extRef.slice(4));
    } else {
      await confirmMPPayment(paymentId, extRef);
    }
  } catch(e) { console.error('mp_webhook error:', e.message); }
}

async function handleMPConfirm(req, res) {
  const { payment_id, cita_id, collection_status } = req.query;
  if (!payment_id || !cita_id || collection_status !== 'approved') return res.status(400).json({ error: 'Datos inválidos' });
  try {
    await confirmMPPayment(payment_id, cita_id);
    return res.json({ ok: true });
  } catch(e) { return res.status(500).json({ error: e.message }); }
}

async function handleMPCreate(req, res, session) {
  const { cita_id } = req.body || {};
  if (!cita_id) return res.status(400).json({ error: 'Falta cita_id' });
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

  const cr = await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}&select=*&limit=1`, { headers: sh });
  const [cita] = await cr.json();
  if (!cita) return res.status(404).json({ error: 'Cita no encontrada' });
  if (session.rol !== 'superadmin' && cita.cliente_id !== session.cliente_id) return res.status(403).json({ error: 'Sin permiso' });
  if (!cita.email_paciente) return res.status(400).json({ error: 'La cita no tiene email del paciente' });
  if (!cita.precio)         return res.status(400).json({ error: 'La cita no tiene precio asignado' });

  const rcli = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cita.cliente_id)}&select=nombre_negocio,metodos_pago&limit=1`, { headers: sh });
  const [cli] = await rcli.json();
  if (!mediosHabilitados(cli?.metodos_pago).mercadopago) return res.status(400).json({ error: 'Mercado Pago no está conectado. Ve a Configuración → Pagos.' });
  const mpToken = cli.metodos_pago.mp_access_token.trim();

  let nombre_especialista = null;
  if (cita.especialista_id) { try { const re = await fetch(`${SUPABASE_URL}/rest/v1/especialistas?id=eq.${cita.especialista_id}&select=nombre&limit=1`,{headers:sh}); const [e]=await re.json(); nombre_especialista=e?.nombre||null; } catch(_){} }

  const fechaFmt = cita.fecha ? new Date(cita.fecha+'T12:00:00').toLocaleDateString('es-CL',{weekday:'long',day:'numeric',month:'long'}) : '';
  const preference = {
    items:[{ id:cita_id, title:`${cita.servicio||'Consulta'}${fechaFmt?' — '+fechaFmt:''}`, quantity:1, currency_id:'CLP', unit_price:Number(cita.precio) }],
    payer:{ name:(cita.nombre_paciente||'').split(' ')[0]||'', email:cita.email_paciente },
    back_urls:{ success:`${BASE_URL}/pago-mp.html?cita=${cita_id}&status=success`, failure:`${BASE_URL}/pago-mp.html?cita=${cita_id}&status=failure`, pending:`${BASE_URL}/pago-mp.html?cita=${cita_id}&status=pending` },
    auto_return:'approved', external_reference:cita_id, marketplace:process.env.MP_CLIENT_ID, marketplace_fee:0,
    notification_url:`${BASE_URL}/api/flow?tipo=mp_webhook`
  };

  let prefResp = await fetch('https://api.mercadopago.com/checkout/preferences', {
    method:'POST', headers:{'Content-Type':'application/json',Accept:'application/json',Authorization:`Bearer ${mpToken}`}, body:JSON.stringify(preference)
  });
  let prefData = await prefResp.json();
  if (prefResp.status === 401 || prefData?.error === 'invalid_token') {
    const mp = cli?.metodos_pago || {};
    const newToken = await refreshMPToken(cita.cliente_id, mp, sh);
    if (!newToken) return res.status(400).json({ error: 'El token de Mercado Pago expiró. El profesional debe reconectar su cuenta en Configuración → Pagos.' });
    prefResp = await fetch('https://api.mercadopago.com/checkout/preferences', {
      method:'POST', headers:{'Content-Type':'application/json',Accept:'application/json',Authorization:`Bearer ${newToken}`}, body:JSON.stringify(preference)
    });
    prefData = await prefResp.json();
  }
  if (!prefData.init_point) { console.error('mp_create error:', JSON.stringify(prefData)); return res.status(500).json({ error: prefData.message||'Error al crear preferencia MP' }); }

  await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}`,{ method:'PATCH', headers:{...sh,Prefer:'return=minimal'}, body:JSON.stringify({estado:'pending_payment',metodo_pago:'mercadopago'}) }).catch(()=>{});

  const isSandbox = !!cli?.metodos_pago?.mp_sandbox;
  const pago_url = isSandbox ? prefData.sandbox_init_point : prefData.init_point;
  const emailHtml = `<div style="font-family:Inter,sans-serif;max-width:520px;margin:auto;padding:32px 24px"><img src="${BASE_URL}/logo_attempo.png" alt="attempo" style="height:36px;margin-bottom:28px"><h2 style="font-size:20px;font-weight:700;color:#1a1a2e;margin:0 0 8px">Tienes un pago pendiente</h2><p style="font-size:14px;color:#6b7280;margin:0 0 24px">Hola ${cita.nombre_paciente||''}, te enviamos el link de pago para tu cita${fechaFmt?' del '+fechaFmt:''} en <strong>${cli?.nombre_negocio||'attempo'}</strong>.</p><div style="background:#f5f3ff;border-radius:12px;padding:20px;margin-bottom:24px"><div style="font-size:13px;color:#6b7280;margin-bottom:4px">Total a pagar</div><div style="font-size:28px;font-weight:700;color:#1a1a2e">$${Number(cita.precio).toLocaleString('es-CL')}</div>${nombre_especialista?`<div style="font-size:12px;color:#6b7280;margin-top:4px">Con ${nombre_especialista}</div>`:''}</div><a href="${pago_url}" style="display:block;text-align:center;background:#009ee3;color:#fff;padding:14px 24px;border-radius:10px;text-decoration:none;font-size:15px;font-weight:700;margin-bottom:16px">Pagar con Mercado Pago →</a><p style="font-size:12px;color:#9ca3af;text-align:center">Pago seguro procesado por Mercado Pago</p></div>`;

  let email_error = null;
  try {
    const er = await fetch('https://api.resend.com/emails',{ method:'POST', headers:{Authorization:`Bearer ${process.env.RESEND_API_KEY}`,'Content-Type':'application/json'}, body:JSON.stringify({ from:'attempo <noreply@attempo.cl>', to:[cita.email_paciente], subject:`Pago de tu cita — ${cli?.nombre_negocio||'attempo'}`, html:emailHtml }) });
    if (!er.ok) { const ed=await er.json(); email_error=ed?.message||'Error email'; console.error('mp_create email:',email_error); }
  } catch(e) { email_error=e.message; }

  return res.json({ ok:true, url:pago_url, email_error:email_error||null });
}

export default async function handler(req, res) {
  // Sesión de una cuenta dada de baja o con prueba vencida → sin acceso (superadmin exento)
  const _pagoPlan = ['suscripcion', 'renovar_trial', 'renovar'].includes(req.body?.tipo);
  if (!_pagoPlan && await sesionDeCuentaBloqueada(req)) return res.status(403).json({ error: MSG_CUENTA_BLOQUEADA, cuenta_inactiva: true });
  // Flow redirige el browser aquí después del pago (puede ser iframe o navegación directa)
  if (req.query?.ret === '1') {
    const dest = req.query.tipo === 'cita'
      ? `${BASE_URL}/pago-exitoso?tipo=cita${req.query.slug ? '&slug=' + encodeURIComponent(req.query.slug) : ''}`
      : req.query.tipo === 'rec'
        ? `${BASE_URL}/agenda?rec_ok=1`
        : `${BASE_URL}/pago-exitoso${req.query.plan ? '?plan=' + encodeURIComponent(req.query.plan) : ''}`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(200).send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><meta http-equiv="refresh" content="0;url=${dest}"><script>try{window.top.location.replace(${JSON.stringify(dest)})}catch(e){window.location.replace(${JSON.stringify(dest)})}</script></head><body></body></html>`);
  }

  if (req.query?.tipo === 'webpay_return')     return handleWebpayReturn(req, res);
  if (req.query?.tipo === 'webpay_sub_return') return handleWebpaySubReturn(req, res);
  if (req.query?.tipo === 'webpay_rec_return') return handleWebpayRecReturn(req, res);
  if (req.query?.tipo === 'webpay_cot_create') return handleWebpayCotCreate(req, res);
  if (req.query?.tipo === 'webpay_cot_return') return handleWebpayCotReturn(req, res);

  if (req.query?.tipo === 'mp_connect')   return handleMPConnect(req, res);
  if (req.query?.tipo === 'mp_callback')  return handleMPCallback(req, res);
  if (req.query?.tipo === 'mp_disconnect') return handleMPDisconnect(req, res);
  if (req.query?.tipo === 'mp_webhook')   return handleMPWebhook(req, res);
  if (req.query?.tipo === 'mp_confirm')   return handleMPConfirm(req, res);

  // — Limpieza automática de citas MP no pagadas (llamado por cron-job.org cada 5 min) —
  if (req.query?.tipo === 'limpiar_pendientes') {
    const cronKey = req.headers['x-cron-key'] || req.query.key || '';
    const KEY = process.env.SUPABASE_SERVICE_KEY || '';
    const CRON_KEY = process.env.CRON_SECRET || 'attempo-limpiar-2026';
    if (!cronKey || cronKey !== CRON_KEY) {
      return res.status(401).json({ error: 'No autorizado' });
    }
    try {
      const cutoffMp   = new Date(Date.now() - 15 * 60 * 1000).toISOString();
      const cutoffKlap = new Date(Date.now() - 20 * 60 * 1000).toISOString();
      const sh = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
      const [rMp, rKlap] = await Promise.all([
        fetch(`${SUPABASE_URL}/rest/v1/citas?estado=eq.pending_payment&metodo_pago=eq.mercadopago&created_at=lt.${encodeURIComponent(cutoffMp)}`,
          { method: 'DELETE', headers: { ...sh, Prefer: 'return=representation' } }),
        fetch(`${SUPABASE_URL}/rest/v1/citas?estado=eq.pending_payment&metodo_pago=eq.klap&created_at=lt.${encodeURIComponent(cutoffKlap)}`,
          { method: 'DELETE', headers: { ...sh, Prefer: 'return=representation' } })
      ]);
      const [elimMp, elimKlap] = await Promise.all([rMp.json().catch(() => []), rKlap.json().catch(() => [])]);
      const nMp   = Array.isArray(elimMp)   ? elimMp.length   : 0;
      const nKlap = Array.isArray(elimKlap) ? elimKlap.length : 0;
      if (nMp > 0)   console.log(`limpiar_pendientes: ${nMp} cita(s) MP eliminadas`);
      if (nKlap > 0) console.log(`limpiar_pendientes: ${nKlap} cita(s) Klap eliminadas`);
      return res.status(200).json({ ok: true, eliminadas: nMp + nKlap, mp: nMp, klap: nKlap });
    } catch(e) {
      console.error('limpiar_pendientes error:', e.message);
      return res.status(500).json({ error: 'Error interno' });
    }
  }

  // Klap webhooks (POST público, sin sesión)
  if (req.query?.tipo === 'klap_validate') return handleKlapValidate(req, res);
  if (req.query?.tipo === 'klap_confirm')  return handleKlapConfirm(req, res);
  if (req.query?.tipo === 'klap_reject')   return handleKlapReject(req, res);

  if (req.method !== 'POST') return res.status(405).end();

  if (req.query?.tipo === 'webpay_create')     return handleWebpayCreate(req, res);
  if (req.query?.tipo === 'webpay_sub_create') return handleWebpaySubCreate(req, res);
  if (req.query?.tipo === 'webpay_rec_create') return handleWebpayRecCreate(req, res);

  // — Webhook de Flow: confirmación de pago (sin sesión, con token en body) —
  if (req.body?.token && !req.body.cita_id && !req.body.tipo) {
    return handleFlowWebhook(req, res);
  }

  // — Pago de suscripción (superadmin genera link para que el cliente pague) —
  if (req.body?.tipo === 'suscripcion') {
    if (!verifySaToken(req.headers['x-sa-token'])) {
      return res.status(401).json({ error: 'No autorizado' });
    }
    return handleSubPayment(req, res);
  }

  // — Pago del plan con la prueba vencida (sin sesión, con token de pago firmado) —
  if (req.body?.tipo === 'renovar_trial') {
    const cid = verificarTokenPago(req.body.t);
    if (!cid) return res.status(401).json({ error: 'El link de pago expiró. Inicia sesión de nuevo para generar otro.' });
    return handleSubPayment(req, res, cid);
  }

  // — Auto-renovación (admin renueva su propio plan desde "Gestionar plan") —
  if (req.body?.tipo === 'renovar') {
    const session = verifySessionToken(req.headers['x-session-token']);
    if (!session) return res.status(401).json({ error: 'No autorizado' });
    return handleSubPayment(req, res, session.cliente_id);
  }

  // — Compra de créditos de recordatorio —
  if (req.body?.tipo === 'rec_credito') {
    const session = verifySessionToken(req.headers['x-session-token']);
    if (!session) return res.status(401).json({ error: 'No autorizado' });
    return handleRecPayment(req, res, session.cliente_id);
  }

  const session = verifySessionToken(req.headers['x-session-token']);
  if (!session) return res.status(401).json({ error: 'No autorizado' });

  if (req.body?.tipo === 'webpay_init')      return handleWebpayInit(req, res, session);
  if (req.body?.tipo === 'mp_create')        return handleMPCreate(req, res, session);
  if (req.body?.tipo === 'enviar_link_pago') return handleEnviarLinkPago(req, res, session);
  if (req.query?.tipo === 'klap_init')       return handleKlapInit(req, res, session);

  const { cita_id, enviar_email = true } = req.body || {};
  if (!cita_id) return res.status(400).json({ error: 'Falta cita_id' });

  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

  // Obtener cita
  const cr = await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}&select=*&limit=1`, { headers: sh });
  const [cita] = await cr.json();
  if (!cita) return res.status(404).json({ error: 'Cita no encontrada' });

  // Verificar que la cita pertenece al cliente de la sesión (a menos que sea superadmin)
  if (session.rol !== 'superadmin' && cita.cliente_id !== session.cliente_id) {
    return res.status(403).json({ error: 'Sin permiso para esta cita' });
  }

  if (!cita.email_paciente) return res.status(400).json({ error: 'La cita no tiene email del paciente' });
  if (!cita.precio) return res.status(400).json({ error: 'La cita no tiene precio asignado' });

  const precio = Math.round(Number(String(cita.precio).replace(/\./g, '').replace(',', '.')));
  if (!precio || precio <= 0) return res.status(400).json({ error: 'Precio inválido' });

  // Obtener credenciales Flow del cliente y datos adicionales
  let negocio_nombre = null, nombre_especialista = null, clientFlowApiKey = null, clientFlowSecretKey = null, clientFlowApiUrl = FLOW_API_URL, bookingSlug = null, precioFlow = precio;
  try {
    const rcli = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cita.cliente_id}&select=nombre_negocio,metodos_pago,booking_slug&limit=1`, { headers: sh });
    const [cli] = await rcli.json();
    negocio_nombre = cli?.nombre_negocio || null;
    bookingSlug    = cli?.booking_slug   || null;
    const mp = cli?.metodos_pago || {};
    clientFlowApiKey    = mp.flow_api_key    || null;
    clientFlowSecretKey = mp.flow_secret_key || null;
    if (mp.flow_sandbox) clientFlowApiUrl = 'https://sandbox.flow.cl/api';
    if (mp.aplica_iva) precioFlow = Math.round(precio * 1.19);
  } catch(e) { console.error('flow: clientes_sistema error:', e.message); }

  if (!clientFlowApiKey || !clientFlowSecretKey || !String(clientFlowApiKey).trim() || !String(clientFlowSecretKey).trim()) {
    return res.status(400).json({ error: 'Este negocio no tiene Flow configurado. Agrega las credenciales en Configuración → Pagos.' });
  }

  if (cita.especialista_id) {
    try {
      const re = await fetch(`${SUPABASE_URL}/rest/v1/especialistas?id=eq.${cita.especialista_id}&select=nombre&limit=1`, { headers: sh });
      const [esp] = await re.json();
      nombre_especialista = esp?.nombre || null;
    } catch(e) { console.error('flow: especialista error:', e.message); }
  }

  // Crear orden en Flow usando credenciales del cliente
  const params = {
    apiKey:          clientFlowApiKey,
    commerceOrder:   String(cita.id),
    subject:         `Cita ${cita.servicio || 'médica'}${negocio_nombre ? ' — ' + negocio_nombre : ''}`.slice(0, 255),
    currency:        'CLP',
    amount:          String(precioFlow),
    email:           cita.email_paciente,
    urlConfirmation: `${BASE_URL}/api/flow-confirm?cid=${cita.cliente_id}`,
    urlReturn:       `${BASE_URL}/api/flow-return?tipo=cita${bookingSlug ? '&slug=' + encodeURIComponent(bookingSlug) : ''}`
  };
  params.s = flowSign(params, clientFlowSecretKey);

  let flowResp, flowData;
  try {
    flowResp = await fetch(`${clientFlowApiUrl}/payment/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params)
    });
    flowData = await flowResp.json();
  } catch(e) {
    console.error('flow: create request error:', e.message);
    return res.status(502).json({ error: 'No se pudo conectar con Flow' });
  }

  if (!flowResp.ok || flowData.code) {
    console.error('flow: create error:', JSON.stringify(flowData));
    return res.status(502).json({ error: flowData.message || `Error Flow [${flowData.code}]` });
  }

  const payment_url = `${flowData.url}?token=${flowData.token}`;

  // Actualizar cita a pending_payment
  await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita.id)}`, {
    method: 'PATCH',
    headers: { ...sh, Prefer: 'return=minimal' },
    body: JSON.stringify({ estado: 'pending_payment' })
  }).catch(e => console.error('flow: patch estado error:', e.message));

  // Enviar email de pago pendiente
  let email_ok = false;
  let email_error = null;
  if (enviar_email && process.env.RESEND_API_KEY && cita.email_paciente) {
    const fechaFmt = new Date(cita.fecha + 'T12:00:00').toLocaleDateString('es-CL', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
    });
    try {
      const emailResp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: 'Attempo <contacto@attempo.cl>',
          to: [cita.email_paciente],
          subject: `Pago pendiente — tu cita en ${negocio_nombre || 'la clínica'}`,
          headers: {
            'List-Unsubscribe': '<mailto:contacto@attempo.cl?subject=unsubscribe>',
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
          },
          html: emailPendientePagoHtml({
            nombre_paciente: cita.nombre_paciente,
            nombre_especialista,
            fechaFmt,
            hora: cita.hora,
            servicio: cita.servicio,
            negocio_nombre,
            precio: cita.precio,
            payment_url,
            cita_id: cita.id
          })
        })
      });
      if (emailResp.ok) {
        email_ok = true;
      } else {
        const errBody = await emailResp.text().catch(() => '');
        email_error = `Resend ${emailResp.status}: ${errBody}`;
        console.error('flow: email error:', email_error);
      }
    } catch(e) {
      email_error = e.message;
      console.error('flow: email error:', e.message);
    }
  } else if (enviar_email && !cita.email_paciente) {
    email_error = 'La cita no tiene email del paciente';
  } else if (enviar_email && !process.env.RESEND_API_KEY) {
    email_error = 'RESEND_API_KEY no configurado';
  }

  return res.json({ ok: true, payment_url, email_ok, email_error });
}

// ── Klap / Multicaja ─────────────────────────────────────────────────────────

async function handleKlapInit(req, res, session) {
  const { cita_id } = req.body || {};
  if (!cita_id) return res.status(400).json({ error: 'Falta cita_id' });
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  const rCita = await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}&select=*&limit=1`, { headers: sh }).then(r => r.json()).catch(() => null);
  const cita  = Array.isArray(rCita) ? rCita[0] : null;
  if (!cita) return res.status(404).json({ error: 'Cita no encontrada' });
  if (cita.cliente_id !== session.cliente_id && session.rol !== 'superadmin') return res.status(403).json({ error: 'Sin acceso' });
  if (cita.estado_pago === 'pagado') return res.status(409).json({ error: 'La cita ya fue pagada' });
  const rCli  = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cita.cliente_id)}&select=nombre_negocio,email,metodos_pago,booking_slug&limit=1`, { headers: sh }).then(r => r.json()).catch(() => null);
  const cli   = Array.isArray(rCli) ? rCli[0] : null;
  const mp    = cli?.metodos_pago || {};
  if (!mediosHabilitados(mp).klap) return res.status(400).json({ error: 'No hay credenciales Klap configuradas' });
  const apiKey   = mp.klap_api_key.trim();
  const klapBase = mp.klap_sandbox === false ? KLAP_PROD_URL : KLAP_SAND_URL;
  const precio = cita.precio || cita.monto;
  if (!precio || Number(precio) < 50) return res.status(400).json({ error: 'Monto inválido (mínimo $50)' });
  const klapSlug = cli?.booking_slug || null;
  let nombre_especialista = '';
  if (cita.especialista_id) {
    const rE = await fetch(`${SUPABASE_URL}/rest/v1/especialistas?id=eq.${encodeURIComponent(cita.especialista_id)}&select=nombre&limit=1`, { headers: sh }).then(r => r.json()).catch(() => null);
    nombre_especialista = (Array.isArray(rE) ? rE[0]?.nombre : null) || '';
  }
  let klapOrder;
  try {
    const kr = await fetch(`${klapBase}/payment-gateway/v1/orders`, {
      method: 'POST',
      headers: { apikey: apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reference_id: cita_id,
        amount: { currency: 'CLP', total: Math.round(Number(precio)) },
        description: `Pago de cita${cita.servicio ? ' — ' + cita.servicio : ''}`,
        methods: ['tarjetas'],
        user: { email: cita.email_paciente || undefined, first_name: (cita.nombre_paciente || '').split(' ')[0] || undefined, last_name: (cita.nombre_paciente || '').split(' ').slice(1).join(' ') || undefined, phone: (cita.tel_paciente || '').replace(/^\+/, '') || undefined },
        customs: [{ key: 'tarjetas_expiration_minutes', value: '20' }, { key: 'tarjetas_payment_indicator', value: 'typed' }, { key: 'notify_payment_user', value: 'true' }],
        urls: { return_url: `${BASE_URL}/pago-exitoso?tipo=cita${klapSlug ? '&slug=' + encodeURIComponent(klapSlug) : ''}`, cancel_url: `${BASE_URL}/gestionar-cita?id=${encodeURIComponent(cita_id)}&token=${generateManageToken(cita_id)}` },
        webhooks: { webhook_validation: `${BASE_URL}/api/flow?tipo=klap_validate`, webhook_confirm: `${BASE_URL}/api/flow?tipo=klap_confirm`, webhook_reject: `${BASE_URL}/api/flow?tipo=klap_reject` }
      }),
      signal: AbortSignal.timeout(15000)
    });
    klapOrder = await kr.json();
    if (!kr.ok || !klapOrder?.redirect_url) { console.error('klap_init: API error', kr.status, JSON.stringify(klapOrder)); return res.status(502).json({ error: 'Error al crear orden en Klap', detail: klapOrder }); }
  } catch(e) { console.error('klap_init: fetch error', e.message); return res.status(502).json({ error: 'No se pudo conectar con Klap' }); }
  await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}`, { method: 'PATCH', headers: { ...sh, Prefer: 'return=minimal' }, body: JSON.stringify({ estado: 'pending_payment', metodo_pago: 'klap', klap_order_id: klapOrder.order_id }) }).catch(e => console.error('klap_init: patch error', e.message));
  let email_ok = false;
  if (cita.email_paciente && process.env.RESEND_API_KEY) {
    try {
      const fechaFmt = cita.fecha ? new Date(cita.fecha + 'T12:00:00').toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' }) : '';
      const er = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: 'Attempo <contacto@attempo.cl>', to: [cita.email_paciente], subject: 'Completa el pago de tu cita', html: emailPendientePagoHtml({ nombre_paciente: cita.nombre_paciente || 'Paciente', nombre_especialista, fechaFmt, hora: cita.hora || '', servicio: cita.servicio || '', negocio_nombre: cli?.nombre_negocio || '', precio, payment_url: klapOrder.redirect_url, cita_id }) }) });
      email_ok = er.ok;
      if (!er.ok) console.error('klap_init: email error', er.status);
    } catch(e) { console.error('klap_init: email error', e.message); }
  }
  return res.status(200).json({ ok: true, redirect_url: klapOrder.redirect_url, order_id: klapOrder.order_id, email_ok });
}

async function handleEnviarLinkPago(req, res, session) {
  const { cita_id } = req.body || {};
  if (!cita_id) return res.status(400).json({ error: 'Falta cita_id' });
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };

  const [cita] = await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}&select=*&limit=1`, { headers: sh }).then(r => r.json());
  if (!cita) return res.status(404).json({ error: 'Cita no encontrada' });
  if (session.rol !== 'superadmin' && cita.cliente_id !== session.cliente_id) return res.status(403).json({ error: 'Sin permiso' });
  if (!cita.email_paciente) return res.status(400).json({ error: 'La cita no tiene email del paciente' });
  if (!cita.precio) return res.status(400).json({ error: 'La cita no tiene precio asignado' });
  if (cita.estado_pago === 'pagado') return res.status(409).json({ error: 'La cita ya fue pagada' });

  const [cli] = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cita.cliente_id)}&select=nombre_negocio,email,metodos_pago,booking_slug&limit=1`, { headers: sh }).then(r => r.json());
  const mp = cli?.metodos_pago || {};
  const envioSlug = cli?.booking_slug || null;

  let nombre_especialista = '';
  if (cita.especialista_id) {
    try { const [e] = await fetch(`${SUPABASE_URL}/rest/v1/especialistas?id=eq.${encodeURIComponent(cita.especialista_id)}&select=nombre&limit=1`, { headers: sh }).then(r => r.json()); nombre_especialista = e?.nombre || ''; } catch(_) {}
  }
  const fechaFmt = cita.fecha ? new Date(cita.fecha + 'T12:00:00').toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' }) : '';
  const precio = cita.precio || cita.monto;

  const [klapResult, mpResult] = await Promise.allSettled([
    // Klap
    (async () => {
      if (!mediosHabilitados(mp).klap) throw new Error('no_klap_key');
      const apiKey  = mp.klap_api_key.trim();
      const klapBase = mp.klap_sandbox === false ? KLAP_PROD_URL : KLAP_SAND_URL;
      const kr = await fetch(`${klapBase}/payment-gateway/v1/orders`, { method: 'POST', headers: { apikey: apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ reference_id: cita_id, amount: { currency: 'CLP', total: Math.round(Number(precio)) }, description: `Pago de cita${cita.servicio ? ' — ' + cita.servicio : ''}`, methods: ['tarjetas'], user: { email: cita.email_paciente || undefined, first_name: (cita.nombre_paciente || '').split(' ')[0] || undefined, last_name: (cita.nombre_paciente || '').split(' ').slice(1).join(' ') || undefined, phone: (cita.tel_paciente || '').replace(/^\+/, '') || undefined }, customs: [{ key: 'tarjetas_expiration_minutes', value: '20' }, { key: 'tarjetas_payment_indicator', value: 'typed' }, { key: 'notify_payment_user', value: 'true' }], urls: { return_url: `${BASE_URL}/pago-exitoso?tipo=cita${envioSlug ? '&slug=' + encodeURIComponent(envioSlug) : ''}`, cancel_url: `${BASE_URL}/gestionar-cita?id=${encodeURIComponent(cita_id)}&token=${generateManageToken(cita_id)}` }, webhooks: { webhook_validation: `${BASE_URL}/api/flow?tipo=klap_validate`, webhook_confirm: `${BASE_URL}/api/flow?tipo=klap_confirm`, webhook_reject: `${BASE_URL}/api/flow?tipo=klap_reject` } }), signal: AbortSignal.timeout(15000) });
      const order = await kr.json();
      if (!kr.ok || !order?.redirect_url) throw new Error('klap_api_error');
      return order;
    })(),
    // Mercado Pago
    (async () => {
      if (!mediosHabilitados(mp).mercadopago) throw new Error('no_mp_token');
      const mpToken = mp.mp_access_token.trim();
      const preference = { items: [{ id: cita_id, title: `${cita.servicio || 'Consulta'}${fechaFmt ? ' — ' + fechaFmt : ''}`, quantity: 1, currency_id: 'CLP', unit_price: Number(precio) }], payer: { name: (cita.nombre_paciente || '').split(' ')[0] || '', email: cita.email_paciente }, back_urls: { success: `${BASE_URL}/pago-mp.html?cita=${cita_id}&status=success`, failure: `${BASE_URL}/pago-mp.html?cita=${cita_id}&status=failure`, pending: `${BASE_URL}/pago-mp.html?cita=${cita_id}&status=pending` }, auto_return: 'approved', external_reference: cita_id, marketplace: process.env.MP_CLIENT_ID, marketplace_fee: 0, notification_url: `${BASE_URL}/api/flow?tipo=mp_webhook` };
      let prefResp = await fetch('https://api.mercadopago.com/checkout/preferences', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${mpToken}` }, body: JSON.stringify(preference) });
      let prefData = await prefResp.json();
      if (prefResp.status === 401 || prefData?.error === 'invalid_token') {
        const newToken = await refreshMPToken(cita.cliente_id, mp, sh);
        if (!newToken) throw new Error('mp_token_expired');
        prefResp = await fetch('https://api.mercadopago.com/checkout/preferences', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${newToken}` }, body: JSON.stringify(preference) });
        prefData = await prefResp.json();
      }
      if (!prefData.init_point) throw new Error('mp_no_init_point');
      return { init_point: mp.mp_sandbox ? prefData.sandbox_init_point : prefData.init_point };
    })()
  ]);

  const klap_url      = klapResult.status  === 'fulfilled' ? klapResult.value.redirect_url : null;
  const klap_order_id = klapResult.status  === 'fulfilled' ? klapResult.value.order_id     : null;
  const mp_url        = mpResult.status    === 'fulfilled' ? mpResult.value.init_point      : null;
  if (!klap_url && !mp_url) return res.status(400).json({ error: 'No se pudo generar ningún link de pago. Verifica la configuración de Klap y Mercado Pago en Ajustes.' });

  const patch = { estado: 'pending_payment' };
  if (klap_order_id) patch.klap_order_id = klap_order_id;
  await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}`, { method: 'PATCH', headers: { ...sh, Prefer: 'return=minimal' }, body: JSON.stringify(patch) }).catch(() => {});

  let email_error = null;
  if (process.env.RESEND_API_KEY) {
    try {
      const html = emailDosPagoHtml({ nombre_paciente: cita.nombre_paciente || 'Paciente', nombre_especialista, fechaFmt, hora: (cita.hora || '').slice(0, 5), servicio: cita.servicio || '', negocio_nombre: cli?.nombre_negocio || '', precio, klap_url, mp_url, cita_id });
      const er = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: 'Attempo <contacto@attempo.cl>', to: [cita.email_paciente], subject: `Link de pago${cita.servicio ? ' ' + cita.servicio : ''} — ${cli?.nombre_negocio || 'attempo'}`, html }) });
      if (!er.ok) { const ed = await er.json(); email_error = ed?.message; console.error('enviar_link_pago email:', email_error); }
    } catch(e) { email_error = e.message; }
  }
  return res.json({ ok: true, klap_url, mp_url, email_error: email_error || null });
}

async function handleKlapValidate(req, res) {
  const order = req.body || {};
  console.log('klap_validate: reference_id', order.reference_id);
  return res.status(200).json(order);
}

async function handleKlapConfirm(req, res) {
  const order        = req.body || {};
  const headerApikey = req.headers['apikey'] || req.headers['Apikey'];
  const cita_id      = order.reference_id;
  console.log('klap_confirm: recibido cita_id=' + cita_id + ' order_id=' + order.order_id + ' apikey_header_len=' + (headerApikey?.length ?? 'null') + ' body_keys=' + Object.keys(order).join(','));
  if (!cita_id) { console.error('klap_confirm: falta reference_id'); return res.status(200).json({ status: 'ok' }); }
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  const rCita = await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}&select=cliente_id,estado_pago,email_paciente,nombre_paciente,especialista_id,fecha,hora,servicio,precio,monto&limit=1`, { headers: sh }).then(r => r.json()).catch(() => null);
  const cita  = Array.isArray(rCita) ? rCita[0] : null;
  if (!cita) { console.error('klap_confirm: cita no encontrada', cita_id); return res.status(200).json({ status: 'ok' }); }
  const rCli  = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cita.cliente_id)}&select=nombre_negocio,email,metodos_pago&limit=1`, { headers: sh }).then(r => r.json()).catch(() => null);
  const cli   = Array.isArray(rCli) ? rCli[0] : null;
  const apiKey = cli?.metodos_pago?.klap_api_key;
  const isSandbox = cli?.metodos_pago?.klap_sandbox !== false;
  const apikeyValida = validateKlapApikey(headerApikey, order, apiKey);
  console.log('klap_confirm: apikey_valida=' + apikeyValida + ' sandbox=' + isSandbox + ' apikey_stored_len=' + (apiKey?.length ?? 'null'));
  if (!apikeyValida) {
    if (!isSandbox) { console.error('klap_confirm: Apikey inválida producción', cita_id); return res.status(200).json({ status: 'ok' }); }
    console.warn('klap_confirm: Apikey inválida sandbox — procesando igual para pruebas', cita_id);
  }
  if (cita.estado_pago === 'pagado') return res.status(200).json({ status: 'ok' });
  await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}`, { method: 'PATCH', headers: { ...sh, Prefer: 'return=minimal' }, body: JSON.stringify({ estado: 'confirmed', estado_pago: 'pagado', metodo_pago: 'klap' }) }).catch(e => console.error('klap_confirm: patch error', e.message));
  console.log('klap_confirm: cita pagada', cita_id);
  if (cita.email_paciente && process.env.RESEND_API_KEY) {
    try {
      let nombre_especialista = '';
      if (cita.especialista_id) { const rE = await fetch(`${SUPABASE_URL}/rest/v1/especialistas?id=eq.${encodeURIComponent(cita.especialista_id)}&select=nombre&limit=1`, { headers: sh }).then(r => r.json()).catch(() => null); nombre_especialista = (Array.isArray(rE) ? rE[0]?.nombre : null) || ''; }
      const fechaFmt = cita.fecha ? new Date(cita.fecha + 'T12:00:00').toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' }) : '';
      const er = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: 'Attempo <contacto@attempo.cl>', to: [cita.email_paciente], subject: `Pago confirmado — tu cita en ${cli?.nombre_negocio || 'la clínica'} está reservada ✓`, html: emailConfirmadoHtml({ nombre_paciente: cita.nombre_paciente || 'Paciente', nombre_especialista, fechaFmt, hora: cita.hora || '', servicio: cita.servicio || '', negocio_nombre: cli?.nombre_negocio || '', precio: cita.precio || cita.monto, direccion: null, email_negocio: cli?.email || null, cita_id }) }) });
      if (!er.ok) console.error('klap_confirm: email error', er.status);
    } catch(e) { console.error('klap_confirm: email error', e.message); }
  }
  return res.status(200).json({ status: 'ok' });
}

async function handleKlapReject(req, res) {
  const order        = req.body || {};
  const headerApikey = req.headers['apikey'] || req.headers['Apikey'];
  const cita_id      = order.reference_id;
  if (!cita_id) return res.status(200).json({ status: 'ok' });
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
  const rCita = await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}&select=cliente_id&limit=1`, { headers: sh }).then(r => r.json()).catch(() => null);
  const cita  = Array.isArray(rCita) ? rCita[0] : null;
  if (!cita) return res.status(200).json({ status: 'ok' });
  const rCli = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cita.cliente_id)}&select=metodos_pago&limit=1`, { headers: sh }).then(r => r.json()).catch(() => null);
  const apiKey = rCli?.[0]?.metodos_pago?.klap_api_key;
  if (!validateKlapApikey(headerApikey, order, apiKey)) { console.error('klap_reject: Apikey inválida', cita_id); return res.status(200).json({ status: 'ok' }); }
  await fetch(`${SUPABASE_URL}/rest/v1/citas?id=eq.${encodeURIComponent(cita_id)}`, { method: 'PATCH', headers: { ...sh, Prefer: 'return=minimal' }, body: JSON.stringify({ estado: 'pending', estado_pago: 'rechazado', metodo_pago: 'klap' }) }).catch(e => console.error('klap_reject: patch error', e.message));
  console.log('klap_reject: pago rechazado cita', cita_id);
  return res.status(200).json({ status: 'ok' });
}
