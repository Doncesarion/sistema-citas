// Utilidades compartidas de WhatsApp Cloud API para attempo.
// Vive en /lib (no en /api) para no sumar funciones serverless en Vercel.

export const SUPABASE_URL = 'https://xztqawulvrtjvtfixofy.supabase.co';

export const GRAPH_VERSION = (process.env.WA_GRAPH_VERSION || 'v25.0').trim();

// Configuración del número de WhatsApp propio de attempo (número compartido).
// Se usa para enviar confirmaciones de cita en nombre de los clientes.
export function sharedWaConfig() {
  const phoneId = (process.env.ATTEMPO_WA_PHONE_ID || '').trim();
  const token   = (process.env.ATTEMPO_WA_TOKEN || '').trim();
  return {
    phoneId,
    token,
    wabaId:   (process.env.ATTEMPO_WABA_ID || '').trim(),
    template: (process.env.WA_TEMPLATE_CONFIRMACION || 'confirmacion_cita').trim(),
    lang:     (process.env.WA_TEMPLATE_LANG || 'es').trim(),
    ready:    !!(phoneId && token)
  };
}

// Normaliza un teléfono chileno al formato que usa WhatsApp (solo dígitos, con 56).
export function normalizarTelefono(tel) {
  if (!tel) return null;
  const d = String(tel).replace(/\D/g, '');
  if (d.length === 8) return '569' + d;
  if (d.length === 9 && d.startsWith('9')) return '56' + d;
  if (d.length >= 10) return d;
  return null;
}

// Últimos 8 dígitos: sirven para comparar teléfonos guardados con formatos distintos
// ("+56 9 1234 5678", "912345678", "56912345678").
export function ultimos8(tel) {
  const d = String(tel || '').replace(/\D/g, '');
  return d.length >= 8 ? d.slice(-8) : null;
}

export const ACCIONES_BOTON = ['CONFIRMAR', 'REAGENDAR', 'CANCELAR'];

// Interpreta la respuesta de un botón. Acepta payload "CONFIRMAR:<cita_id>" o solo el texto del botón.
export function parsearBoton(payload, texto) {
  const p = String(payload || '').trim();
  const m = p.match(/^(CONFIRMAR|REAGENDAR|CANCELAR):([0-9a-f-]{36})$/i);
  if (m) return { accion: m[1].toUpperCase(), cita_id: m[2].toLowerCase() };
  const t = (String(texto || p)).trim().toLowerCase();
  if (t.startsWith('confirm')) return { accion: 'CONFIRMAR', cita_id: null };
  if (t.startsWith('reagend') || t.startsWith('cambiar')) return { accion: 'REAGENDAR', cita_id: null };
  if (t.startsWith('cancel')) return { accion: 'CANCELAR', cita_id: null };
  return null;
}

export function fechaLarga(fechaISO) {
  if (!fechaISO) return '';
  return new Date(fechaISO + 'T12:00:00').toLocaleDateString('es-CL', {
    weekday: 'long', day: 'numeric', month: 'long'
  });
}

async function graphPost(phoneId, token, payload) {
  const r = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...payload })
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    return { ok: false, status: r.status, error: data?.error?.message || `HTTP ${r.status}`, code: data?.error?.code };
  }
  return { ok: true, wamid: data?.messages?.[0]?.id || null };
}

export function enviarTexto({ phoneId, token, to, texto }) {
  return graphPost(phoneId, token, { to, type: 'text', text: { body: texto } });
}

// Envía la plantilla de confirmación aprobada en Meta.
// Cuerpo esperado de la plantilla (5 variables):
//   Hola {{1}}, te escribimos de {{2}} para confirmar tu cita del {{3}} a las {{4}} con {{5}}.
// Botones de respuesta rápida, en este orden: Confirmar · Reagendar · Cancelar
export function enviarPlantillaConfirmacion({ phoneId, token, template, lang, to, cita, negocio, profesional }) {
  const txt = (v, fallback) => {
    const s = String(v || '').replace(/[\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim();
    return s || fallback;
  };
  const params = [
    txt((cita.nombre_paciente || '').split(' ')[0], 'hola'),
    txt(negocio, 'tu centro'),
    txt(fechaLarga(cita.fecha), cita.fecha),
    txt(String(cita.hora || '').slice(0, 5), '—'),
    txt(profesional, 'nuestro equipo')
  ];
  return graphPost(phoneId, token, {
    to,
    type: 'template',
    template: {
      name: template,
      language: { code: lang },
      components: [
        { type: 'body', parameters: params.map(text => ({ type: 'text', text })) },
        ...ACCIONES_BOTON.map((accion, index) => ({
          type: 'button', sub_type: 'quick_reply', index: String(index),
          parameters: [{ type: 'payload', payload: `${accion}:${cita.id}` }]
        }))
      ]
    }
  });
}

// Envía la solicitud de confirmación de una cita y deja registro en wa_confirmaciones.
// Retorna { ok, motivo?, wamid? }. Nunca envía dos veces para la misma cita (índice único).
export async function enviarConfirmacionCita({ sh, cita, negocio, profesional }) {
  const cfg = sharedWaConfig();
  if (!cfg.ready) return { ok: false, motivo: 'whatsapp_no_configurado' };
  const to = normalizarTelefono(cita.tel_paciente);
  if (!to) return { ok: false, motivo: 'sin_telefono' };

  const shJson = { ...sh, 'Content-Type': 'application/json' };

  // Reservar el registro primero: si ya existe (unique cita_id), no se reenvía.
  const ins = await fetch(`${SUPABASE_URL}/rest/v1/wa_confirmaciones`, {
    method: 'POST',
    headers: { ...shJson, Prefer: 'return=representation' },
    body: JSON.stringify({
      cita_id: cita.id, cliente_id: cita.cliente_id, telefono: to,
      phone_number_id: cfg.phoneId, estado: 'enviando'
    })
  });
  if (!ins.ok) return { ok: false, motivo: ins.status === 409 ? 'ya_enviada' : `db_${ins.status}` };
  const [reg] = await ins.json().catch(() => []);

  const r = await enviarPlantillaConfirmacion({
    phoneId: cfg.phoneId, token: cfg.token, template: cfg.template, lang: cfg.lang,
    to, cita, negocio, profesional
  });

  if (reg?.id) {
    await fetch(`${SUPABASE_URL}/rest/v1/wa_confirmaciones?id=eq.${reg.id}`, {
      method: 'PATCH',
      headers: { ...shJson, Prefer: 'return=minimal' },
      body: JSON.stringify(r.ok
        ? { estado: 'enviada', wamid: r.wamid, enviado_at: new Date().toISOString() }
        : { estado: 'error', error: String(r.error || '').slice(0, 300) })
    }).catch(() => {});
  }
  return r.ok ? { ok: true, wamid: r.wamid } : { ok: false, motivo: r.error };
}

// Busca la confirmación pendiente más reciente de un teléfono en el número compartido.
// Se usa para saber a qué negocio pertenece la respuesta del paciente.
export async function buscarConfirmacionActiva({ sh, telefono, wamidContexto, citaId }) {
  const base = `${SUPABASE_URL}/rest/v1/wa_confirmaciones?select=id,cita_id,cliente_id,estado,enviado_at,telefono`;
  const queries = [];
  if (citaId) queries.push(`${base}&cita_id=eq.${citaId}&limit=1`);
  if (wamidContexto) queries.push(`${base}&wamid=eq.${encodeURIComponent(wamidContexto)}&limit=1`);
  if (telefono) {
    const desde = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    queries.push(`${base}&telefono=eq.${encodeURIComponent(telefono)}&estado=neq.error&enviado_at=gte.${desde}&order=enviado_at.desc&limit=1`);
  }
  for (const q of queries) {
    try {
      const r = await fetch(q, { headers: sh });
      if (!r.ok) continue;
      const [row] = await r.json();
      // La confirmación tiene que ser del mismo teléfono que escribe
      if (row && (!telefono || ultimos8(row.telefono) === ultimos8(telefono))) return row;
    } catch (_) {}
  }
  return null;
}

export function marcarConfirmacion({ sh, cita_id, estado }) {
  return fetch(`${SUPABASE_URL}/rest/v1/wa_confirmaciones?cita_id=eq.${cita_id}`, {
    method: 'PATCH',
    headers: { ...sh, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ estado, respondido_at: new Date().toISOString() })
  }).catch(() => {});
}
