// Regla única de medios de pago de un negocio.
//
// Un medio solo se puede usar (mostrar al paciente, generar link o cobrar) si el
// profesional lo activó Y su configuración propia está completa. Nunca se usan
// credenciales de attempo para cobrar citas, cursos ni nada de un cliente: las
// credenciales de attempo (env) son solo para cobrar los planes de attempo.
//
// Lo usan crear-cita, flow, slots, ai-chat, bot-chat, send-email y cursos.

const txt = v => (typeof v === 'string' ? v.trim() : '');

// ── RUT chileno (módulo 11) ─────────────────────────────────────────────────
export function rutValido(rut) {
  const limpio = txt(rut).replace(/[.\s-]/g, '').toUpperCase();
  if (!/^\d{7,8}[0-9K]$/.test(limpio)) return false;
  const cuerpo = limpio.slice(0, -1), dv = limpio.slice(-1);
  let suma = 0, mul = 2;
  for (let i = cuerpo.length - 1; i >= 0; i--) { suma += Number(cuerpo[i]) * mul; mul = mul === 7 ? 2 : mul + 1; }
  const res = 11 - (suma % 11);
  const esperado = res === 11 ? '0' : res === 10 ? 'K' : String(res);
  return dv === esperado;
}

// Datos bancarios completos: banco, tipo de cuenta, número, RUT válido y titular.
export function faltantesBanco(db) {
  const d = db || {};
  const f = [];
  if (!txt(d.banco))  f.push('banco');
  if (!txt(d.tipo))   f.push('tipo de cuenta');
  if (!txt(d.cuenta) || !/^[0-9-]{4,30}$/.test(txt(d.cuenta).replace(/\s/g, ''))) f.push('número de cuenta');
  if (!rutValido(d.rut)) f.push('RUT del titular (válido)');
  if (!txt(d.nombre)) f.push('nombre del titular');
  if (txt(d.email) && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(txt(d.email))) f.push('email (formato inválido)');
  return f;
}
export const bancoCompleto = db => faltantesBanco(db).length === 0;

// ── Medios realmente habilitados ────────────────────────────────────────────
export function mediosHabilitados(metodos_pago, datos_banco) {
  const mp = metodos_pago || {};
  return {
    transferencia: !!mp.transferencia && bancoCompleto(datos_banco),
    efectivo:      !!mp.efectivo,
    mercadopago:   !!mp.mp_connected && !!txt(mp.mp_access_token),
    klap:          !!txt(mp.klap_api_key),
    flow:          !!mp.flow && !!txt(mp.flow_api_key) && !!txt(mp.flow_secret_key),
    webpay:        !!mp.webpay && !!txt(mp.webpay_commerce_code) && !!txt(mp.webpay_api_key_secret),
  };
}

export function tieneMedioOnline(m) {
  return !!(m.mercadopago || m.klap || m.flow || m.webpay);
}

// Nombres para mostrar al paciente (emails, bot, chat)
export function nombresMedios(m) {
  const out = [];
  if (m.mercadopago)   out.push('Mercado Pago');
  if (m.klap)          out.push('Tarjeta de crédito o débito');
  if (m.flow)          out.push('Flow');
  if (m.webpay)        out.push('Webpay / Transbank');
  if (m.transferencia) out.push('Transferencia bancaria');
  if (m.efectivo)      out.push('Efectivo en el local');
  return out;
}

// Versión segura para el navegador / la página pública: nunca incluye keys ni tokens.
export function mediosPublicos(metodos_pago, datos_banco) {
  const mp = metodos_pago || {};
  const m  = mediosHabilitados(mp, datos_banco);
  const db = datos_banco || {};
  return {
    metodos_pago: {
      transferencia: m.transferencia,
      efectivo:      m.efectivo,
      mp_connected:  m.mercadopago,
      klap:          m.klap,
      flow:          m.flow,
      webpay:        m.webpay,
      deposito_tipo:  mp.deposito_tipo  || 'completo',
      deposito_valor: Number(mp.deposito_valor || 0) || 0,
      aplica_iva:     !!mp.aplica_iva,
    },
    datos_banco: m.transferencia
      ? { banco: txt(db.banco), tipo: txt(db.tipo), cuenta: txt(db.cuenta), rut: txt(db.rut), nombre: txt(db.nombre), email: txt(db.email), telefono: txt(db.telefono) }
      : null,
  };
}

// Valida lo que el profesional quiere activar. Devuelve lista de errores (vacía = ok).
export function validarConfigPagos(mp, db) {
  const errores = [];
  const m = mp || {};
  if (m.transferencia) {
    const f = faltantesBanco(db);
    if (f.length) errores.push(`Para activar la transferencia completa: ${f.join(', ')}.`);
  }
  if (m.flow && (!txt(m.flow_api_key) || !txt(m.flow_secret_key))) errores.push('Para activar Flow ingresa tu API Key y Secret Key de Flow.');
  if (m.webpay && (!txt(m.webpay_commerce_code) || !txt(m.webpay_api_key_secret))) errores.push('Para activar Webpay ingresa tu código de comercio y tu API Key de Transbank.');
  if (txt(m.klap_api_key) && txt(m.klap_api_key).length < 16) errores.push('La API Key de Klap no parece válida.');
  const dt = m.deposito_tipo || 'completo';
  if (!['completo', 'porcentaje', 'monto_fijo', 'sin_anticipo'].includes(dt)) errores.push('Tipo de anticipo inválido.');
  if (dt === 'porcentaje' && !(Number(m.deposito_valor) > 0 && Number(m.deposito_valor) < 100)) errores.push('El porcentaje de anticipo debe estar entre 1 y 99.');
  if (dt === 'monto_fijo' && !(Number(m.deposito_valor) > 0)) errores.push('El monto fijo de anticipo debe ser mayor a 0.');
  return errores;
}
