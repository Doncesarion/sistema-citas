// Estado de entrega de mensajes de WhatsApp (ticks) para la bandeja del admin.
// Lo usan api/meta-webhook.js (recibe los "statuses" de Meta) y api/bandeja.js
// (guarda el wamid al enviar y explica los errores).

const SUPABASE_URL = 'https://xztqawulvrtjvtfixofy.supabase.co';

export const WA_GRAPH = () => process.env.WA_GRAPH_VERSION || 'v25.0';

// Ventana de atención al cliente de WhatsApp: 24 h desde el último mensaje del contacto.
export const VENTANA_MS = 24 * 60 * 60 * 1000;

// Estados de Meta → estados guardados. Un estado solo puede avanzar
// (enviado → entregado → leido); "fallido" reemplaza a enviado/entregado.
const MAPA = { sent: 'enviado', delivered: 'entregado', read: 'leido', failed: 'fallido' };
const PREVIOS = {
  enviado:   ['enviado'],
  entregado: ['enviado', 'entregado'],
  leido:     ['enviado', 'entregado', 'leido'],
  fallido:   ['enviado', 'entregado'],
};

// Explicación en español de los errores más comunes de la Cloud API.
const ERRORES = {
  131047: 'Pasaron más de 24 h desde el último mensaje de este contacto. WhatsApp solo permite escribirle con una plantilla aprobada.',
  131026: 'No se pudo entregar: el número no tiene WhatsApp, no aceptó los términos nuevos o usa una versión antigua.',
  131049: 'Meta no lo entregó para cuidar la experiencia del usuario (límite de mensajes de marketing). Intenta más adelante.',
  131050: 'El contacto dejó de recibir mensajes de marketing de tu negocio.',
  131051: 'Tipo de mensaje no soportado.',
  131053: 'No se pudo subir el archivo adjunto.',
  131000: 'Error de WhatsApp al enviar. Intenta de nuevo.',
  130472: 'Meta no lo entregó porque el número está en un experimento de marketing.',
  131042: 'Problema de pago en la cuenta de WhatsApp Business (revisa el método de pago en Meta).',
  131048: 'Meta limitó los envíos de este número por spam (calidad baja).',
  131056: 'Demasiados mensajes seguidos a este contacto. Espera un poco.',
  132000: 'La cantidad de variables no coincide con la plantilla.',
  132001: 'La plantilla no existe o no está aprobada en ese idioma.',
  132015: 'La plantilla está pausada por baja calidad.',
  132016: 'La plantilla fue desactivada por Meta.',
  470:    'Pasaron más de 24 h desde el último mensaje de este contacto. WhatsApp solo permite escribirle con una plantilla aprobada.',
};

export function explicarErrorWa(err) {
  if (!err) return 'WhatsApp no pudo entregar el mensaje.';
  const code = Number(err.code);
  if (ERRORES[code]) return ERRORES[code];
  const det = err.error_data?.details || err.message || err.title;
  return det ? `WhatsApp no pudo entregarlo: ${det}` : 'WhatsApp no pudo entregar el mensaje.';
}

// Procesa todos los "statuses" de un webhook de WhatsApp y actualiza la tabla mensajes.
// Nunca lanza: un fallo aquí no debe cortar el procesamiento de mensajes entrantes.
export async function procesarEstadosWa(body) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!key) return;
  const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' };
  const tareas = [];
  for (const entry of body?.entry || []) {
    for (const change of entry?.changes || []) {
      for (const st of change?.value?.statuses || []) {
        const estado = MAPA[st?.status];
        if (!st?.id || !estado) continue;
        const patch = {
          wa_estado: estado,
          wa_estado_at: st.timestamp ? new Date(Number(st.timestamp) * 1000).toISOString() : new Date().toISOString(),
        };
        if (estado === 'fallido') {
          const err = st.errors?.[0];
          patch.wa_error = explicarErrorWa(err).slice(0, 300);
          console.warn('[wa-estado] fallido', st.id, err?.code, err?.title);
        }
        const url = `${SUPABASE_URL}/rest/v1/mensajes?wa_message_id=eq.${encodeURIComponent(st.id)}` +
          `&wa_estado=in.(${PREVIOS[estado].join(',')})`;
        tareas.push(fetch(url, { method: 'PATCH', headers, body: JSON.stringify(patch) }).catch(() => {}));
      }
    }
  }
  if (tareas.length) await Promise.all(tareas);
}
