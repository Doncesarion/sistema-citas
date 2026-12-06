// Identifica "quién" hace un cambio, para el registro de actividad (tabla actividad_log).
// El valor viaja a Supabase en el header x-actor y lo lee el trigger registrar_actividad().
// No reemplaza la autenticación: cada endpoint sigue verificando la sesión antes de escribir.

function limpiar(s, max = 60) {
  return String(s || '').replace(/[^\p{L}\p{N} .@_-]/gu, '').trim().slice(0, max);
}

// Para requests del panel (admin.html): rol desde el token de sesión + nombre que envía el panel.
export function actorPanel(req) {
  const tok = String(req.headers?.['x-session-token'] || '');
  const rol = limpiar(tok.split('.')[0].split(':')[1] || '', 20);
  let nombre = '';
  try { nombre = limpiar(decodeURIComponent(req.headers?.['x-actor-nombre'] || '')); } catch (_) {}
  const sa = req.headers?.['x-override-cliente-id'] || req.headers?.['x-sa-impersona'] ? ':soporte attempo' : '';
  if (!tok && req.headers?.['x-sa-token']) return 'panel:superadmin::soporte attempo';
  if (!tok) return 'publico';
  return `panel:${rol || 'usuario'}${nombre ? ':' + nombre : ''}${sa}`;
}

// Etiquetas legibles para mostrar al dueño
export function actorLegible(actor) {
  const a = String(actor || 'sistema');
  if (a.startsWith('panel:')) {
    const [, rol, nombre, extra] = a.split(':');
    if (extra) return `Soporte attempo${nombre ? ' (' + nombre + ')' : ''}`;
    return `${nombre || 'Alguien'} desde el panel${rol ? ' (' + rol + ')' : ''}`;
  }
  if (a.startsWith('whatsapp:paciente')) return 'El paciente por WhatsApp';
  if (a.startsWith('bot:')) return `El asistente (${a.slice(4)})`;
  if (a === 'paciente:web') return 'El paciente desde la web';
  if (a === 'publico') return 'Reserva online';
  return 'Automático (sistema)';
}
