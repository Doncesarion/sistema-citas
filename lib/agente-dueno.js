// Modo dueño del agente de WhatsApp.
// Cuando escribe un número registrado en clientes_sistema.wa_telefonos_dueno, Claude responde
// como asistente de gestión del negocio: agenda, cancelaciones, reagendamientos y cambios en el panel.
// Es solo lectura: no modifica citas ni configuración.

import { SUPABASE_URL, fechaLarga, enviarTexto } from './whatsapp.js';
import { actorLegible } from './actividad.js';

const MODELO = 'claude-haiku-4-5-20251001';
const MAX_HIST = 16;

function hoyStgo(offsetDias = 0) {
  const d = new Date(Date.now() + offsetDias * 86400000);
  return d.toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });
}

// "2026-12-06" → ISO con el desfase horario real de Santiago ese día
function inicioDiaStgoISO(fecha) {
  const ref = new Date(fecha + 'T12:00:00Z');
  const tz = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santiago', timeZoneName: 'shortOffset' })
    .formatToParts(ref).find(p => p.type === 'timeZoneName')?.value || 'GMT-3';
  const m = tz.match(/GMT([+-]\d+)(?::(\d+))?/);
  const h = m ? parseInt(m[1], 10) : -3;
  const off = `${h < 0 ? '-' : '+'}${String(Math.abs(h)).padStart(2, '0')}:${m?.[2] || '00'}`;
  return new Date(`${fecha}T00:00:00${off}`).toISOString();
}

function sumarDia(fecha, n) {
  const d = new Date(fecha + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const ESTADOS = { pending: 'pendiente', confirmed: 'confirmada', canceled: 'cancelada', done: 'realizada', 'no-show': 'no asistió', pending_payment: 'pendiente de pago' };
const TABLAS = { citas: 'Cita', especialistas: 'Profesional', clientes_sistema: 'Configuración del negocio', usuarios: 'Usuario del panel', bot_config: 'Configuración del asistente' };

function valorCorto(v) {
  if (v === null || v === undefined || v === '') return '(vacío)';
  if (typeof v === 'object') return Array.isArray(v) ? `${v.length} elementos` : 'actualizado';
  const s = String(v);
  return ESTADOS[s] || s.slice(0, 60);
}

const fechaOk = f => /^\d{4}-\d{2}-\d{2}$/.test(f || '');

export async function atenderDueno({ cliente_id, telefono, mensaje, phoneId, token, sh, anthropicKey }) {
  const shJson = { ...sh, 'Content-Type': 'application/json' };
  const get = async (path) => {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: sh });
    return r.ok ? r.json() : [];
  };

  // Negocio + profesionales
  const [[cli], esps] = await Promise.all([
    get(`clientes_sistema?id=eq.${cliente_id}&select=nombre_negocio&limit=1`),
    get(`especialistas?cliente_id=eq.${cliente_id}&select=id,nombre&order=nombre.asc`)
  ]);
  const negocio = cli?.nombre_negocio || 'tu negocio';
  const espMap = Object.fromEntries((esps || []).map(e => [e.id, e.nombre]));

  // ── Herramientas (solo lectura) ─────────────────────────────────────────
  async function verAgenda({ desde, hasta, especialista_id }) {
    desde = fechaOk(desde) ? desde : hoyStgo();
    hasta = fechaOk(hasta) ? hasta : desde;
    const espF = especialista_id && espMap[especialista_id] ? `&especialista_id=eq.${especialista_id}` : '';
    const citas = await get(`citas?cliente_id=eq.${cliente_id}&fecha=gte.${desde}&fecha=lte.${hasta}${espF}&select=fecha,hora,nombre_paciente,servicio,estado,especialista_id&order=fecha.asc,hora.asc&limit=300`);
    const lista = Array.isArray(citas) ? citas : [];
    const porEstado = {}, porProfesional = {};
    for (const c of lista) {
      const e = ESTADOS[c.estado] || c.estado;
      porEstado[e] = (porEstado[e] || 0) + 1;
      if (c.estado !== 'canceled') {
        const p = espMap[c.especialista_id] || 'Sin asignar';
        porProfesional[p] = (porProfesional[p] || 0) + 1;
      }
    }
    return {
      desde, hasta,
      total_activas: lista.filter(c => c.estado !== 'canceled').length,
      por_estado: porEstado,
      por_profesional: porProfesional,
      citas: lista.slice(0, 60).map(c => ({
        dia: fechaLarga(c.fecha), hora: String(c.hora || '').slice(0, 5), paciente: c.nombre_paciente,
        servicio: c.servicio, profesional: espMap[c.especialista_id] || null, estado: ESTADOS[c.estado] || c.estado
      })),
      nota: lista.length > 60 ? `Se muestran 60 de ${lista.length} citas.` : undefined
    };
  }

  async function verActividad({ desde, hasta, tipo }) {
    desde = fechaOk(desde) ? desde : hoyStgo(-1);
    hasta = fechaOk(hasta) ? hasta : hoyStgo();
    let tablaF = '';
    if (tipo === 'citas') tablaF = '&tabla=eq.citas';
    else if (tipo === 'panel') tablaF = '&tabla=neq.citas';
    const rows = await get(`actividad_log?cliente_id=eq.${cliente_id}${tablaF}&created_at=gte.${encodeURIComponent(inicioDiaStgoISO(desde))}&created_at=lt.${encodeURIComponent(inicioDiaStgoISO(sumarDia(hasta, 1)))}&select=tabla,accion,resumen,cambios,actor,created_at&order=created_at.desc&limit=80`);
    if (!Array.isArray(rows)) return { error: 'El registro de actividad todavía no está activado.' };
    return {
      desde, hasta, total: rows.length,
      eventos: rows.map(r => {
        const cambios = r.cambios && r.accion === 'editar'
          ? Object.entries(r.cambios).slice(0, 6).map(([k, v]) => `${k}: ${valorCorto(v?.antes)} → ${valorCorto(v?.despues)}`)
          : r.cambios && r.accion === 'crear' && r.tabla === 'citas'
            ? [`${r.cambios.fecha} ${String(r.cambios.hora || '').slice(0, 5)} · ${r.cambios.servicio || ''}`]
            : [];
        return {
          cuando: new Date(r.created_at).toLocaleString('es-CL', { timeZone: 'America/Santiago', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
          que: `${TABLAS[r.tabla] || r.tabla} · ${r.accion}`,
          sobre: r.resumen || null,
          quien: actorLegible(r.actor),
          cambios
        };
      })
    };
  }

  async function buscarPaciente({ nombre }) {
    const q = String(nombre || '').replace(/[^\p{L}\p{N} ]/gu, '').trim().slice(0, 60);
    if (q.length < 2) return { error: 'Nombre muy corto' };
    const citas = await get(`citas?cliente_id=eq.${cliente_id}&nombre_paciente=ilike.*${encodeURIComponent(q)}*&select=fecha,hora,nombre_paciente,servicio,estado,especialista_id,tel_paciente&order=fecha.desc&limit=10`);
    return {
      citas: (Array.isArray(citas) ? citas : []).map(c => ({
        paciente: c.nombre_paciente, dia: fechaLarga(c.fecha), fecha: c.fecha, hora: String(c.hora || '').slice(0, 5),
        servicio: c.servicio, profesional: espMap[c.especialista_id] || null, estado: ESTADOS[c.estado] || c.estado, telefono: c.tel_paciente || null
      }))
    };
  }

  async function verPendientes() {
    const der = await get(`derivaciones?cliente_id=eq.${cliente_id}&estado=eq.pendiente&select=motivo,mensaje_contexto,created_at&order=created_at.desc&limit=15`);
    return { conversaciones_esperando_respuesta: (Array.isArray(der) ? der : []).map(d => ({ motivo: d.motivo, contexto: d.mensaje_contexto, desde: new Date(d.created_at).toLocaleString('es-CL', { timeZone: 'America/Santiago' }) })) };
  }

  const tools = [
    {
      name: 'ver_agenda',
      description: 'Citas del negocio en un rango de fechas: total, conteo por estado y por profesional, y el detalle. Úsala para "¿cuántas citas tengo hoy/mañana/esta semana?", "¿quién viene mañana?", "¿cuántas confirmaron?".',
      input_schema: { type: 'object', properties: {
        desde: { type: 'string', description: 'YYYY-MM-DD' },
        hasta: { type: 'string', description: 'YYYY-MM-DD (inclusive)' },
        especialista_id: { type: 'string', description: 'Opcional, para filtrar por profesional' }
      }, required: ['desde', 'hasta'] }
    },
    {
      name: 'ver_actividad',
      description: 'Registro de cambios: citas creadas, canceladas o reagendadas (y por quién: paciente por WhatsApp, web o alguien del panel) y cambios hechos en el panel (profesionales, servicios, horarios, usuarios, configuración). Úsala para "¿alguien canceló?", "¿quién movió la hora de X?", "¿hicieron cambios en el admin?".',
      input_schema: { type: 'object', properties: {
        desde: { type: 'string', description: 'YYYY-MM-DD' },
        hasta: { type: 'string', description: 'YYYY-MM-DD (inclusive)' },
        tipo:  { type: 'string', enum: ['todo', 'citas', 'panel'], description: 'citas = solo movimientos de citas; panel = cambios de configuración, profesionales y usuarios' }
      }, required: ['desde', 'hasta'] }
    },
    {
      name: 'buscar_paciente',
      description: 'Busca las citas de un paciente por nombre (últimas 10).',
      input_schema: { type: 'object', properties: { nombre: { type: 'string' } }, required: ['nombre'] }
    },
    {
      name: 'ver_pendientes',
      description: 'Conversaciones que el asistente derivó al equipo y siguen esperando respuesta humana.',
      input_schema: { type: 'object', properties: {}, required: [] }
    }
  ];

  const ejecutar = (n, p = {}) =>
    n === 'ver_agenda' ? verAgenda(p)
    : n === 'ver_actividad' ? verActividad(p)
    : n === 'buscar_paciente' ? buscarPaciente(p)
    : n === 'ver_pendientes' ? verPendientes()
    : Promise.resolve({ error: 'Herramienta no reconocida' });

  // ── Historial ───────────────────────────────────────────────────────────
  const canal = 'whatsapp_dueno';
  let sessionId = null, historial = [];
  try {
    const [s] = await get(`chat_sessions?cliente_id=eq.${cliente_id}&canal=eq.${canal}&canal_user_id=eq.${encodeURIComponent(telefono)}&select=id,messages&limit=1`);
    if (s) { sessionId = s.id; historial = Array.isArray(s.messages) ? s.messages : []; }
  } catch (_) {}

  const hoy = new Date().toLocaleDateString('es-CL', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/Santiago' });
  const system = `Eres attia, la asistente de gestión de ${negocio} en attempo. Hablas por WhatsApp con la dueña o dueño del negocio (o su equipo de confianza), no con pacientes.

Respondes sobre la agenda y la actividad del negocio usando SIEMPRE las herramientas; nunca inventes cifras ni nombres.
- Mensajes cortos y claros, en español de Chile, tratando de tú. Sin markdown salvo *negritas* de WhatsApp y listas con "-".
- Da primero el número o la respuesta directa, después el detalle si ayuda (máximo ~8 líneas de lista).
- Para "quién hizo un cambio", usa el campo "quien" tal cual. Si dice "Automático (sistema)", explica que fue un proceso automático o una acción sin usuario identificado.
- Eres de solo lectura: no puedes crear, mover ni cancelar citas ni cambiar configuración. Si te lo piden, indica que se hace desde el panel (app.attempo.cl/admin).
- Si la pregunta no tiene que ver con el negocio, responde breve y vuelve a ofrecer ayuda con la agenda.

HOY ES: ${hoy} (${hoyStgo()}). Mañana: ${hoyStgo(1)}.
PROFESIONALES: ${(esps || []).map(e => `${e.nombre} (id: ${e.id})`).join(', ') || 'sin profesionales'}`;

  let msgs = [...historial.slice(-MAX_HIST), { role: 'user', content: mensaje }];
  let respuesta = '';
  for (let i = 0; i < 5; i++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': anthropicKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODELO, max_tokens: 700, system, tools, messages: msgs })
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { console.error('agente-dueno: Claude error', r.status, data?.error?.message); respuesta = 'Tuve un problema para revisar la agenda. ¿Me lo preguntas de nuevo en un momento?'; break; }
    if (data.stop_reason !== 'tool_use') {
      respuesta = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
      break;
    }
    const results = [];
    for (const b of data.content.filter(b => b.type === 'tool_use')) {
      let out;
      try { out = await ejecutar(b.name, b.input); } catch (e) { out = { error: e.message }; }
      results.push({ type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(out) });
    }
    msgs = [...msgs, { role: 'assistant', content: data.content }, { role: 'user', content: results }];
  }
  if (!respuesta) respuesta = 'No alcancé a revisar todo. ¿Me lo preguntas de forma más específica?';

  // Guardar solo el texto (sin bloques de herramientas)
  const guardables = [...historial, { role: 'user', content: mensaje }, { role: 'assistant', content: respuesta }].slice(-MAX_HIST);
  if (sessionId) {
    fetch(`${SUPABASE_URL}/rest/v1/chat_sessions?id=eq.${sessionId}`, {
      method: 'PATCH', headers: { ...shJson, Prefer: 'return=minimal' },
      body: JSON.stringify({ messages: guardables, updated_at: new Date().toISOString() })
    }).catch(() => {});
  } else {
    fetch(`${SUPABASE_URL}/rest/v1/chat_sessions`, {
      method: 'POST', headers: { ...shJson, Prefer: 'return=minimal' },
      body: JSON.stringify({ cliente_id, canal, canal_user_id: telefono, canal_user_name: 'Dueño', messages: guardables })
    }).catch(() => {});
  }

  const env = await enviarTexto({ phoneId, token, to: telefono, texto: respuesta });
  if (!env.ok) console.error('agente-dueno: error enviando WhatsApp', env.error);
  return { respuesta, enviado: env.ok };
}
