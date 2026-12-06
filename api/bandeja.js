import { WA_GRAPH, VENTANA_MS, explicarErrorWa } from '../lib/wa-estados.js';
import crypto from 'crypto';

const SUPABASE_URL = 'https://xztqawulvrtjvtfixofy.supabase.co';

function incUso(supaKey, cliente_id, campo) {
  const mes = new Date().toISOString().slice(0, 7);
  fetch(`${SUPABASE_URL}/rest/v1/rpc/inc_uso`, {
    method: 'POST',
    headers: { apikey: supaKey, Authorization: `Bearer ${supaKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_cliente_id: cliente_id, p_mes: mes, p_campo: campo })
  }).catch(() => {});
}

// Último mensaje entrante del contacto (en cualquiera de sus conversaciones del canal).
// Sirve para saber si sigue abierta la ventana de 24 h de WhatsApp.
async function ultimoEntrante(sh, cliente_id, conv) {
  try {
    const rc = await fetch(
      `${SUPABASE_URL}/rest/v1/conversaciones?cliente_id=eq.${cliente_id}&canal=eq.${encodeURIComponent(conv.canal)}&canal_user_id=eq.${encodeURIComponent(conv.canal_user_id)}&select=id`,
      { headers: sh }
    );
    const convs = await rc.json();
    const ids = (Array.isArray(convs) ? convs.map(c => c.id) : []).concat(conv.id);
    const rm = await fetch(
      `${SUPABASE_URL}/rest/v1/mensajes?conversacion_id=in.(${[...new Set(ids)].join(',')})&rol=eq.usuario&order=created_at.desc&limit=1&select=created_at`,
      { headers: sh }
    );
    const [m] = await rm.json();
    return m?.created_at || null;
  } catch (_) { return null; }
}

function infoVentana(ultimoAt) {
  const t = ultimoAt ? new Date(ultimoAt).getTime() : 0;
  const cierra = t ? t + VENTANA_MS : 0;
  return {
    abierta: !!t && cierra > Date.now(),
    ultimo_entrante_at: ultimoAt || null,
    cierra_at: cierra ? new Date(cierra).toISOString() : null
  };
}

// Arma el texto visible de una plantilla reemplazando {{1}}, {{2}}… por las variables.
function textoPlantilla(cuerpo, variables) {
  return String(cuerpo || '').replace(/\{\{(\d+)\}\}/g, (_, n) => variables[Number(n) - 1] ?? `{{${n}}}`);
}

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
    if (!crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'))) return null;
  } catch { return null; }
  const parts = payload.split(':');
  if (parts.length < 3) return null;
  const cliente_id = parts[0];
  const rol        = parts[1];
  const expires    = parts[2];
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
  return Date.now() <= parseInt(payload);
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  const session = verifySessionToken(req.headers['x-session-token']);
  if (!session) return res.status(401).json({ error: 'No autorizado' });

  let { cliente_id } = session;
  const override = req.headers['x-override-cliente-id'];
  if (override && (session.rol === 'superadmin' || verifySaToken(req.headers['x-sa-impersona']))) {
    cliente_id = override;
  }
  const KEY = process.env.SUPABASE_SERVICE_KEY;
  const sh  = { apikey: KEY, Authorization: `Bearer ${KEY}` };
  const shJ = { ...sh, 'Content-Type': 'application/json' };

  // ── GET ?action=stats — contadores IA + recordatorios del mes ────────────
  if (req.method === 'GET' && req.query.action === 'stats') {
    const mesKey = new Date().toISOString().slice(0, 7); // 'YYYY-MM'

    const [rUso, rCli] = await Promise.all([
      fetch(`${SUPABASE_URL}/rest/v1/uso_mensual?cliente_id=eq.${cliente_id}&mes=eq.${mesKey}&select=mensajes_ia&limit=1`, { headers: sh }),
      fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}&select=tipo_plan,rec_mes_count,rec_mes_key,rec_mes_limit_extra,rec_limite_extra_mensual,mensajes_wa_usados,mensajes_wa_limite,mensajes_wa_extra`, { headers: sh })
    ]);
    const usoData = await rUso.json();
    const cliData = await rCli.json();
    const uso = Array.isArray(usoData) ? usoData[0] : null;
    const cli = Array.isArray(cliData) ? cliData[0] : null;

    const rec_mes_count          = (cli?.rec_mes_key === mesKey ? cli.rec_mes_count : 0) || 0;
    const rec_mes_limit_extra    = (cli?.rec_mes_key === mesKey ? cli.rec_mes_limit_extra : 0) || 0;
    const rec_limite_extra_mensual = cli?.rec_limite_extra_mensual || 0;
    const tipo_plan              = cli?.tipo_plan || 'inicio';

    return res.status(200).json({
      msg_ia_mes: uso?.mensajes_ia || 0,
      rec_mes_count,
      rec_mes_limit_extra,
      rec_limite_extra_mensual,
      tipo_plan,
      mensajes_wa_usados: cli?.mensajes_wa_usados || 0,
      mensajes_wa_limite: cli?.mensajes_wa_limite || 0,
      mensajes_wa_extra:  cli?.mensajes_wa_extra  || 0
    });
  }

  // ── GET ?action=por-retomar — conversaciones que conviene retomar (seguimiento comercial) ─
  // Motivos, en orden de prioridad:
  //   sin_responder        el contacto escribió y nadie le respondió (>30 min)
  //   fallido              tu último mensaje de WhatsApp no le llegó
  //   leido_sin_respuesta  leyó tu último mensaje hace >24 h y no respondió
  //   no_leido             le llegó hace >24 h pero no lo ha leído
  //   se_enfrio            el último mensaje fue tuyo o del bot hace >24 h y no siguió
  // Se excluyen conversaciones cerradas, leads agendados/perdidos y lo de hace más de 45 días.
  if (req.method === 'GET' && req.query.action === 'por-retomar') {
    const ahoraMs = Date.now();
    const desde = new Date(ahoraMs - 45 * 864e5).toISOString();
    const rc = await fetch(
      `${SUPABASE_URL}/rest/v1/conversaciones?cliente_id=eq.${cliente_id}&estado=neq.cerrado&ultimo_mensaje_at=gte.${desde}&select=id,canal,canal_user_id&limit=500`,
      { headers: sh }
    );
    const convs = await rc.json();
    if (!Array.isArray(convs) || !convs.length) return res.status(200).json({ items: [] });

    // Mensajes recientes del negocio (paginado: Supabase entrega máx. 1000 filas por consulta)
    const leerMsgs = async (conEstado) => {
      const cols = 'conversacion_id,rol,created_at' + (conEstado ? ',wa_estado,wa_estado_at' : '');
      const out = [];
      for (let page = 0; page < 4; page++) {
        const r = await fetch(
          `${SUPABASE_URL}/rest/v1/mensajes?cliente_id=eq.${cliente_id}&created_at=gte.${desde}&order=created_at.desc&select=${cols}&offset=${page * 1000}&limit=1000`,
          { headers: sh }
        );
        if (!r.ok) { if (conEstado && page === 0) return null; break; }
        const d = await r.json();
        out.push(...d);
        if (d.length < 1000) break;
      }
      return out;
    };
    const msgs = (await leerMsgs(true)) || (await leerMsgs(false)) || [];

    const ultimo = {};      // conv_id → último mensaje (cualquier rol)
    const ultimoIn = {};    // conv_id → último mensaje del contacto
    for (const m of msgs) { // vienen de más nuevo a más viejo
      if (!ultimo[m.conversacion_id]) ultimo[m.conversacion_id] = m;
      if (m.rol === 'usuario' && !ultimoIn[m.conversacion_id]) ultimoIn[m.conversacion_id] = m;
    }

    // Leads ya ganados o perdidos no se proponen
    const excluidos = new Set();
    try {
      const rl = await fetch(`${SUPABASE_URL}/rest/v1/leads?cliente_id=eq.${cliente_id}&estado=in.(agendado,perdido)&select=canal,canal_user_id&limit=1000`, { headers: sh });
      const ld = await rl.json();
      if (Array.isArray(ld)) ld.forEach(l => excluidos.add(`${l.canal}|${l.canal_user_id}`));
    } catch (_) {}

    const H = 36e5;
    const items = [];
    for (const c of convs) {
      if (excluidos.has(`${c.canal}|${c.canal_user_id}`)) continue;
      const m = ultimo[c.id];
      if (!m) continue;
      const edad = ahoraMs - new Date(m.created_at).getTime();
      let motivo = null, prioridad = 9;
      if (m.rol === 'usuario') {
        if (edad > 0.5 * H) { motivo = 'sin_responder'; prioridad = 1; }
      } else if (m.wa_estado === 'fallido') {
        motivo = 'fallido'; prioridad = 2;
      } else if (edad > 24 * H) {
        if (m.wa_estado === 'leido')          { motivo = 'leido_sin_respuesta'; prioridad = 3; }
        else if (m.wa_estado === 'entregado') { motivo = 'no_leido'; prioridad = 4; }
        else                                  { motivo = 'se_enfrio'; prioridad = 5; }
      }
      if (!motivo) continue;
      const vIn = ultimoIn[c.id]?.created_at || null;
      items.push({
        conversacion_id: c.id, canal: c.canal, motivo, prioridad,
        desde: m.created_at,
        ventana_abierta: c.canal === 'whatsapp' ? infoVentana(vIn).abierta : null
      });
    }
    items.sort((a, b) => a.prioridad - b.prioridad || (a.desde < b.desde ? 1 : -1));
    return res.status(200).json({ items });
  }

  // ── GET ?action=wa-plantillas — plantillas aprobadas de la cuenta de WhatsApp ─
  if (req.method === 'GET' && req.query.action === 'wa-plantillas') {
    const rk = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}&select=canales_meta&limit=1`, { headers: sh });
    const [cli] = await rk.json();
    const meta = cli?.canales_meta || {};
    if (!meta.wa_token || !meta.wa_waba_id) {
      return res.status(400).json({ error: 'Falta conectar WhatsApp (no hay cuenta de WhatsApp Business guardada).' });
    }
    try {
      const gr = await fetch(
        `https://graph.facebook.com/${WA_GRAPH()}/${meta.wa_waba_id}/message_templates?fields=name,language,status,category,components&limit=100`,
        { headers: { Authorization: `Bearer ${meta.wa_token}` } }
      );
      const gd = await gr.json();
      if (!gr.ok) return res.status(502).json({ error: gd?.error?.message || 'No se pudieron leer las plantillas' });
      const plantillas = (gd.data || [])
        .filter(t => t.status === 'APPROVED')
        .map(t => {
          const comps  = t.components || [];
          const body   = comps.find(c => c.type === 'BODY')?.text || '';
          const header = comps.find(c => c.type === 'HEADER');
          const vars   = Math.max(0, ...(body.match(/\{\{(\d+)\}\}/g) || []).map(x => Number(x.replace(/\D/g, ''))));
          return {
            nombre: t.name, idioma: t.language, categoria: t.category, cuerpo: body, variables: vars,
            // Plantillas con encabezado de imagen/video/documento o variables en el encabezado no se pueden enviar desde aquí
            // ni las que usan variables con nombre ({{nombre}}) o botones con URL variable.
            soportada: (!header || (header.format === 'TEXT' && !/\{\{/.test(header.text || '')))
              && !/\{\{\s*[a-z_]/i.test(body)
              && !comps.some(c => c.type === 'BUTTONS' && (c.buttons || []).some(b => /\{\{/.test(b.url || '')))
          };
        });
      return res.status(200).json({ plantillas });
    } catch (e) {
      return res.status(502).json({ error: 'Error de red: ' + e.message });
    }
  }

  // ── GET ?id=xxx — mensajes de una conversación ────────────────────────────
  if (req.method === 'GET' && req.query.id) {
    const conv_id = req.query.id;
    if (!conv_id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(conv_id)) {
      return res.status(400).json({ error: 'ID de conversación inválido' });
    }

    const rc = await fetch(
      `${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv_id}&cliente_id=eq.${cliente_id}&limit=1`,
      { headers: sh }
    );
    const [conv] = await rc.json();
    if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });

    // Refrescar foto de perfil (IG/Messenger — URLs de Meta CDN expiran cada ~24h)
    if (conv.canal === 'instagram' || conv.canal === 'messenger') {
      try {
        const rk = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}&select=canales_meta&limit=1`, { headers: sh });
        const [cli] = await rk.json();
        const meta  = cli?.canales_meta || {};
        const token = conv.canal === 'messenger' ? meta.fb_token : meta.ig_token;
        if (token) {
          const apiUrl = conv.canal === 'messenger'
            ? `https://graph.facebook.com/v20.0/${conv.canal_user_id}?fields=profile_pic&access_token=${token}`
            : `https://graph.instagram.com/v21.0/${conv.canal_user_id}?fields=profile_pic&access_token=${token}`;
          const nr = await fetch(apiUrl);
          const nd = await nr.json();
          if (nd.profile_pic) {
            conv.canal_user_photo = nd.profile_pic;
            fetch(`${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv_id}`, {
              method: 'PATCH', headers: { ...shJ, Prefer: 'return=minimal' },
              body: JSON.stringify({ canal_user_photo: nd.profile_pic })
            }).catch(() => {});
          }
        }
      } catch (_) {}
    }

    // Leer pausa_bot real desde chat_sessions
    let pausa_bot = false;
    try {
      const rs = await fetch(
        `${SUPABASE_URL}/rest/v1/chat_sessions?cliente_id=eq.${cliente_id}&canal=eq.${encodeURIComponent(conv.canal)}&canal_user_id=eq.${encodeURIComponent(conv.canal_user_id)}&select=pausa_bot&limit=1`,
        { headers: sh }
      );
      const [sess] = await rs.json();
      pausa_bot = sess?.pausa_bot || false;
    } catch (_) {}

    // Marcar como leído
    await Promise.all([
      fetch(`${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv_id}`, {
        method: 'PATCH', headers: { ...shJ, Prefer: 'return=minimal' },
        body: JSON.stringify({ no_leidos: 0 })
      }),
      fetch(`${SUPABASE_URL}/rest/v1/mensajes?conversacion_id=eq.${conv_id}&visto=eq.false&rol=eq.usuario`, {
        method: 'PATCH', headers: { ...shJ, Prefer: 'return=minimal' },
        body: JSON.stringify({ visto: true })
      })
    ]);

    const rm = await fetch(
      `${SUPABASE_URL}/rest/v1/mensajes?conversacion_id=eq.${conv_id}&order=created_at.asc&limit=200&select=*`,
      { headers: sh }
    );
    let msgs = await rm.json();
    if (!Array.isArray(msgs)) msgs = [];

    // Fallback 1: buscar mensajes en OTRAS conversaciones del mismo canal_user_id
    // (ocurre cuando upsert_conversacion crea un ID nuevo pero los mensajes quedaron en el anterior)
    if (msgs.length === 0) {
      try {
        const rOtras = await fetch(
          `${SUPABASE_URL}/rest/v1/conversaciones?cliente_id=eq.${cliente_id}&canal=eq.${encodeURIComponent(conv.canal)}&canal_user_id=eq.${encodeURIComponent(conv.canal_user_id)}&select=id`,
          { headers: sh }
        );
        const otrasConvs = await rOtras.json();
        if (Array.isArray(otrasConvs) && otrasConvs.length > 1) {
          const ids = otrasConvs.map(c => c.id).join(',');
          const rm2 = await fetch(
            `${SUPABASE_URL}/rest/v1/mensajes?conversacion_id=in.(${ids})&order=created_at.asc&limit=200&select=*`,
            { headers: sh }
          );
          const msgs2 = await rm2.json();
          if (Array.isArray(msgs2) && msgs2.length > 0) msgs = msgs2;
        }
      } catch (_) {}
    }

    // Fallback 2: si no hay mensajes en ninguna conversación, leer desde chat_sessions.messages
    if (msgs.length === 0) {
      try {
        const rcs = await fetch(
          `${SUPABASE_URL}/rest/v1/chat_sessions?cliente_id=eq.${cliente_id}&canal=eq.${encodeURIComponent(conv.canal)}&canal_user_id=eq.${encodeURIComponent(conv.canal_user_id)}&select=messages,created_at&order=updated_at.desc&limit=1`,
          { headers: sh }
        );
        const [sess] = await rcs.json();
        if (sess?.messages && Array.isArray(sess.messages) && sess.messages.length > 0) {
          const base = new Date(sess.created_at || Date.now()).getTime();
          msgs = sess.messages.map((m, i) => ({
            id: `cs_${i}`,
            conversacion_id: conv_id,
            cliente_id,
            rol: m.role === 'assistant' ? 'bot' : 'usuario',
            contenido: typeof m.content === 'string' ? m.content
              : Array.isArray(m.content) ? m.content.filter(b => b.type === 'text').map(b => b.text).join('') : '',
            visto: true,
            created_at: new Date(base + i * 1000).toISOString()
          })).filter(m => m.contenido);
        }
      } catch (_) {}
    }

    // Fallback 3: usar ultimo_mensaje de la conversación si aún no hay nada
    if (msgs.length === 0 && conv.ultimo_mensaje) {
      msgs = [{
        id:              `ult_${conv_id}`,
        conversacion_id: conv_id,
        cliente_id,
        rol:             'usuario',
        contenido:       conv.ultimo_mensaje,
        visto:           true,
        created_at:      conv.ultimo_mensaje_at || conv.created_at || new Date().toISOString()
      }];
    }

    if (msgs.length === 0) {
      console.log(`[bandeja] conv ${conv_id} sin mensajes — canal:${conv.canal} canal_user_id:${conv.canal_user_id}`);
    }
    const wa_ventana = conv.canal === 'whatsapp'
      ? infoVentana(msgs.filter(m => m.rol === 'usuario').map(m => m.created_at).sort().pop() || await ultimoEntrante(sh, cliente_id, conv))
      : null;
    return res.status(200).json({
      conversacion: { ...conv, pausa_bot },
      mensajes: msgs,
      wa_ventana
    });
  }

  // ── GET ?contacto_id=xxx — vista unificada de un contacto ────────────────────
  if (req.method === 'GET' && req.query.contacto_id) {
    const contacto_id = req.query.contacto_id;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(contacto_id)) {
      return res.status(400).json({ error: 'ID inválido' });
    }
    const rc = await fetch(
      `${SUPABASE_URL}/rest/v1/conversaciones?contacto_id=eq.${contacto_id}&cliente_id=eq.${cliente_id}&order=ultimo_mensaje_at.desc&select=*`,
      { headers: sh }
    );
    const conversaciones = await rc.json();
    if (!Array.isArray(conversaciones) || !conversaciones.length) {
      return res.status(404).json({ error: 'Contacto no encontrado' });
    }
    const ids = conversaciones.map(c => c.id);
    const rm = await fetch(
      `${SUPABASE_URL}/rest/v1/mensajes?conversacion_id=in.(${ids.join(',')})&order=created_at.asc&limit=500&select=*`,
      { headers: sh }
    );
    const mensajes = await rm.json();
    const canalMap = Object.fromEntries(conversaciones.map(c => [c.id, c.canal]));
    const mensajesConCanal = (Array.isArray(mensajes) ? mensajes : []).map(m => ({
      ...m, canal: canalMap[m.conversacion_id] || null
    }));
    for (const conv of conversaciones) {
      fetch(`${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv.id}`, {
        method: 'PATCH', headers: { ...shJ, Prefer: 'return=minimal' },
        body: JSON.stringify({ no_leidos: 0 })
      }).catch(() => {});
    }
    return res.status(200).json({ conversaciones, mensajes: mensajesConCanal });
  }

  // ── GET — lista de conversaciones ─────────────────────────────────────────
  if (req.method === 'GET' && !req.query.action) {
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/conversaciones?cliente_id=eq.${cliente_id}&order=ultimo_mensaje_at.desc&limit=200&select=*`,
      { headers: sh }
    );
    const data = await r.json();
    return res.status(200).json(Array.isArray(data) ? data : []);
  }

  // ── POST — enviar mensaje manual desde admin ──────────────────────────────
  if (req.method === 'POST' && !req.query.action) {
    const { conversacion_id, contenido, plantilla } = req.body || {};
    // plantilla (solo WhatsApp): { nombre, idioma, cuerpo, variables: [] } — para escribir fuera de la ventana de 24 h
    const plantillaOk = plantilla && /^[a-z0-9_]{1,512}$/.test(plantilla.nombre || '') && /^[A-Za-z_]{2,8}$/.test(plantilla.idioma || '');
    const plantillaVars = plantillaOk && Array.isArray(plantilla.variables)
      ? plantilla.variables.slice(0, 20).map(v => String(v ?? '').trim().slice(0, 1000)) : [];
    if (plantilla && !plantillaOk) return res.status(400).json({ error: 'Plantilla inválida' });
    if (plantillaOk && plantillaVars.some(v => !v)) return res.status(400).json({ error: 'Completa todas las variables de la plantilla' });
    const contenidoLimitado = plantillaOk
      ? (textoPlantilla(plantilla.cuerpo, plantillaVars).trim() || `[Plantilla ${plantilla.nombre}]`).slice(0, 4096)
      : contenido?.trim().slice(0, 4096);
    const _convIdRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!conversacion_id || !_convIdRe.test(conversacion_id) || !contenidoLimitado) {
      return res.status(400).json({ error: 'Datos incompletos' });
    }

    const rc = await fetch(
      `${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conversacion_id}&cliente_id=eq.${cliente_id}&limit=1&select=*`,
      { headers: sh }
    );
    const [conv] = await rc.json();
    if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });

    const rk = await fetch(
      `${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}&select=canales_meta&limit=1`,
      { headers: sh }
    );
    const [cli] = await rk.json();
    const meta = cli?.canales_meta || {};

    const { canal, canal_user_id } = conv;
    let accessToken = null, channelId = null;
    if (canal === 'whatsapp')       { accessToken = meta.wa_token; channelId = meta.wa_phone_number_id; }
    else if (canal === 'instagram') { accessToken = meta.ig_token; }
    else if (canal === 'messenger') { accessToken = meta.fb_token; }

    if (canal === 'attia') {
      // Enviar por email si canal_user_id es un correo
      if (canal_user_id && canal_user_id.includes('@')) {
        const RESEND_KEY = process.env.RESEND_API_KEY;
        if (RESEND_KEY) {
          try {
            const emailRes = await fetch('https://api.resend.com/emails', {
              method: 'POST',
              headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                from: 'contacto@attempo.cl',
                to: canal_user_id,
                subject: `Mensaje de ${conv.canal_user_name || 'tu centro'}`,
                html: contenidoLimitado.replace(/\n/g, '<br>')
              })
            });
            if (!emailRes.ok) console.error('bandeja attia: error email', await emailRes.text());
          } catch(e) {
            console.error('bandeja attia: email exception', e.message);
          }
        }
      }
    }

    if (plantillaOk && canal !== 'whatsapp') return res.status(400).json({ error: 'Las plantillas solo existen en WhatsApp' });

    // WhatsApp acepta el texto libre aunque hayan pasado 24 h, pero después lo marca como fallido
    // (error 131047) y no le llega al contacto. Por eso lo frenamos aquí y pedimos una plantilla.
    if (canal === 'whatsapp' && accessToken && !plantillaOk) {
      const v = infoVentana(await ultimoEntrante(sh, cliente_id, conv));
      if (!v.abierta) {
        return res.status(409).json({
          error: v.ultimo_entrante_at
            ? 'Pasaron más de 24 h desde el último mensaje de este contacto. WhatsApp solo permite escribirle con una plantilla aprobada.'
            : 'Este contacto nunca te ha escrito. WhatsApp solo permite iniciar la conversación con una plantilla aprobada.',
          codigo: 'ventana_cerrada', wa_ventana: v
        });
      }
    }

    let waMessageId = null;
    if (canal !== 'attia' && accessToken) {
      try {
        let metaRes;
        if (canal === 'whatsapp') {
          const waBody = plantillaOk
            ? { messaging_product: 'whatsapp', to: canal_user_id, type: 'template', template: {
                name: plantilla.nombre, language: { code: plantilla.idioma },
                ...(plantillaVars.length ? { components: [{ type: 'body', parameters: plantillaVars.map(text => ({ type: 'text', text })) }] } : {})
              } }
            : { messaging_product: 'whatsapp', to: canal_user_id, type: 'text', text: { body: contenidoLimitado } };
          metaRes = await fetch(`https://graph.facebook.com/${WA_GRAPH()}/${channelId}/messages`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(waBody)
          });
        } else if (canal === 'instagram') {
          // Instagram DM via Messenger Platform (Page token requerido)
          metaRes = await fetch(`https://graph.facebook.com/v21.0/me/messages`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ recipient: { id: canal_user_id }, message: { text: contenidoLimitado } })
          });
        } else {
          metaRes = await fetch(`https://graph.facebook.com/v21.0/me/messages`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ recipient: { id: canal_user_id }, message: { text: contenidoLimitado } })
          });
        }
        if (!metaRes.ok) {
          const errTxt = await metaRes.text();
          let errObj = {};
          try { errObj = JSON.parse(errTxt); } catch(_) {}
          const metaMsg = errObj?.error?.message || errTxt;
          const metaCode = errObj?.error?.code;
          // Código 10 = ventana 24h cerrada (Messenger/IG)
          const userMsg = canal === 'whatsapp'
            ? explicarErrorWa(errObj?.error)
            : metaCode === 10 || (metaMsg || '').toLowerCase().includes('outside of allowed window')
            ? 'Ventana de 24 h cerrada — el usuario debe escribirte primero para que puedas responderle.'
            : `Error al enviar al canal: ${metaMsg}`;
          return res.status(502).json({ error: userMsg, detalle: errTxt, metaCode });
        }
        if (canal === 'whatsapp') {
          const okData = await metaRes.json().catch(() => ({}));
          waMessageId = okData?.messages?.[0]?.id || null;
        }
        incUso(process.env.SUPABASE_SERVICE_KEY, cliente_id, 'mensajes_wa_agente');
      } catch (e) {
        return res.status(502).json({ error: 'Error de red: ' + e.message });
      }
    }

    const ahora = new Date().toISOString();

    // Agregar mensaje del agente al historial de chat_sessions para que el bot tenga contexto al reactivarse
    const appendAgentToHistory = (async () => {
      try {
        const rSess = await fetch(
          `${SUPABASE_URL}/rest/v1/chat_sessions?cliente_id=eq.${cliente_id}&canal=eq.${encodeURIComponent(canal)}&canal_user_id=eq.${encodeURIComponent(canal_user_id)}&select=id,messages&limit=1`,
          { headers: sh }
        );
        const [sess] = await rSess.json();
        if (!sess) return;
        const msgs = Array.isArray(sess.messages) ? sess.messages : [];
        const msgAgente = { role: 'user', content: `[AGENTE HUMANO]: ${contenidoLimitado}` };
        await fetch(`${SUPABASE_URL}/rest/v1/chat_sessions?id=eq.${sess.id}`, {
          method: 'PATCH', headers: { ...shJ, Prefer: 'return=minimal' },
          body: JSON.stringify({ messages: [...msgs, msgAgente] })
        });
      } catch (_) {}
    })();

    // Guardar el mensaje con su wamid (para los ticks). Si aún no se corrió
    // supabase/mensajes_estado_wa.sql, reintenta sin las columnas nuevas para no perder el mensaje.
    const guardarMensaje = (async () => {
      const base = { conversacion_id, cliente_id, rol: 'admin', contenido: contenidoLimitado, visto: true };
      const extra = waMessageId
        ? { wa_message_id: waMessageId, wa_estado: 'enviado', wa_estado_at: ahora, ...(plantillaOk ? { wa_plantilla: plantilla.nombre } : {}) }
        : null;
      const post = row => fetch(`${SUPABASE_URL}/rest/v1/mensajes`, {
        method: 'POST', headers: { ...shJ, Prefer: 'return=minimal' }, body: JSON.stringify(row)
      });
      const r1 = await post(extra ? { ...base, ...extra } : base);
      if (!r1.ok && extra) {
        console.error('[bandeja] insert con estado WA falló, reintento sin columnas wa_*:', await r1.text());
        await post(base);
      }
    })();

    await Promise.all([
      guardarMensaje,
      fetch(`${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conversacion_id}`, {
        method: 'PATCH', headers: { ...shJ, Prefer: 'return=minimal' },
        body: JSON.stringify({ ultimo_mensaje: contenidoLimitado.slice(0, 120), ultimo_mensaje_at: ahora })
      }),
      appendAgentToHistory
    ]);

    return res.status(200).json({
      ok: true, created_at: ahora, contenido: contenidoLimitado,
      wa_message_id: waMessageId, wa_estado: waMessageId ? 'enviado' : null
    });
  }

  // ── GET ?action=test-meta&psid=xxx — diagnóstico de token Messenger ──────────
  if (req.method === 'GET' && req.query.action === 'test-meta') {
    const psid = (req.query.psid || '').trim();
    const rk = await fetch(
      `${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}&select=canales_meta&limit=1`,
      { headers: sh }
    );
    const [cli] = await rk.json();
    const meta  = cli?.canales_meta || {};
    const token = meta.fb_token;
    const pageId = meta.fb_page_id;

    if (!token) return res.status(200).json({ ok: false, error: 'fb_token no configurado en canales_meta' });

    const result = { token_presente: true, page_id: pageId || null, psid_probado: psid || null, intentos: [] };

    // Intento 1: token debugger — permisos del token
    try {
      const td = await fetch(`https://graph.facebook.com/v20.0/debug_token?input_token=${token}&access_token=${token}`);
      const tdData = await td.json();
      result.token_info = {
        valido:    tdData?.data?.is_valid,
        app_id:    tdData?.data?.app_id,
        tipo:      tdData?.data?.type,
        expira:    tdData?.data?.expires_at ? new Date(tdData.data.expires_at * 1000).toISOString() : 'nunca',
        permisos:  tdData?.data?.scopes || [],
        error:     tdData?.error || null
      };
    } catch(e) { result.token_info = { error: e.message }; }

    // Intento 2: perfil del PSID (si se pasó)
    if (psid) {
      try {
        const nr1 = await fetch(`https://graph.facebook.com/v20.0/${psid}?fields=name,first_name,last_name,profile_pic&access_token=${token}`);
        const nd1 = await nr1.json();
        result.intentos.push({ metodo: 'GET /{psid}?fields=name,...', respuesta: nd1 });
      } catch(e) { result.intentos.push({ metodo: 'GET /{psid}', error: e.message }); }

      // Intento 3: conversations participants (si hay page_id)
      if (pageId) {
        try {
          const nr2 = await fetch(`https://graph.facebook.com/v20.0/${pageId}/conversations?user_id=${psid}&fields=participants&access_token=${token}`);
          const nd2 = await nr2.json();
          result.intentos.push({ metodo: `GET /${pageId}/conversations?user_id=${psid}`, respuesta: nd2 });
        } catch(e) { result.intentos.push({ metodo: 'GET /page/conversations', error: e.message }); }
      }
    }

    return res.status(200).json(result);
  }

  // ── POST ?action=sync-contacts — obtener nombres/fotos retroactivos ─────────
  if (req.method === 'POST' && req.query.action === 'sync-contacts') {
    // Traer todas las convs (todos los canales) para poder propagar nombres después
    const rc = await fetch(
      `${SUPABASE_URL}/rest/v1/conversaciones?cliente_id=eq.${cliente_id}&select=id,canal,canal_user_id,canal_user_name,canal_user_photo,contacto_id`,
      { headers: sh }
    );
    const allConvs = await rc.json();
    if (!Array.isArray(allConvs) || !allConvs.length) return res.status(200).json({ ok: true, updated: 0 });

    const rk = await fetch(
      `${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}&select=canales_meta&limit=1`,
      { headers: sh }
    );
    const [cli] = await rk.json();
    const meta = cli?.canales_meta || {};

    // Función auxiliar: ¿tiene nombre real (no vacío ni puramente numérico)?
    const tieneNombre = n => n && !/^\d+$/.test(n.trim());

    let updated = 0;

    // Paso 1: resolver nombres Y siempre refrescar fotos de IG/Messenger
    // (las URLs del CDN de Meta expiran en 24-72h, hay que renovarlas siempre)
    const apiConvs = allConvs.filter(c => c.canal === 'instagram' || c.canal === 'messenger');
    for (const conv of apiConvs) {
      // Siempre intentar refrescar la foto; el nombre solo si aún es numérico
      const yaConNombre = tieneNombre(conv.canal_user_name);
      const token = conv.canal === 'messenger' ? meta.fb_token : meta.ig_token;
      if (!token) continue;

      let nombre = null, foto = null;
      try {
        if (conv.canal === 'messenger') {
          // Intento 1: perfil directo del PSID
          const nr1 = await fetch(`https://graph.facebook.com/v20.0/${conv.canal_user_id}?fields=name,first_name,last_name,profile_pic&access_token=${token}`);
          const nd1 = await nr1.json();
          if (nd1.name) nombre = nd1.name;
          else if (nd1.first_name) nombre = [nd1.first_name, nd1.last_name].filter(Boolean).join(' ');
          if (nd1.profile_pic) foto = nd1.profile_pic;

          // Intento 2: endpoint /conversations si sigue sin nombre
          if (!nombre && meta.fb_page_id) {
            try {
              const nr2 = await fetch(`https://graph.facebook.com/v20.0/${meta.fb_page_id}/conversations?user_id=${conv.canal_user_id}&fields=participants&access_token=${token}`);
              const nd2 = await nr2.json();
              const participant = nd2?.data?.[0]?.participants?.data?.find(p => p.id === conv.canal_user_id);
              if (participant?.name) nombre = participant.name;
            } catch(_) {}
          }
        } else {
          // Instagram
          const nr = await fetch(`https://graph.instagram.com/v21.0/${conv.canal_user_id}?fields=name,profile_pic&access_token=${token}`);
          const nd = await nr.json();
          if (nd.name) nombre = nd.name;
          if (nd.profile_pic) foto = nd.profile_pic;
        }
      } catch(_) { continue; }

      const patch = {};
      if (nombre && !yaConNombre)              patch.canal_user_name  = nombre;
      if (foto   && foto !== conv.canal_user_photo) patch.canal_user_photo = foto; // siempre URL fresca
      if (Object.keys(patch).length) {
        await fetch(`${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv.id}`, {
          method: 'PATCH', headers: { ...shJ, Prefer: 'return=minimal' },
          body: JSON.stringify(patch)
        });
        if (patch.canal_user_name)  conv.canal_user_name  = patch.canal_user_name;
        if (patch.canal_user_photo) conv.canal_user_photo = patch.canal_user_photo;
        updated++;
      }
    }

    // Paso 2: propagar mejor nombre/foto a los demás canales del mismo contacto_id
    // Prioridad de foto: Instagram > Messenger (URLs más estables)
    const grupos = {};
    for (const c of allConvs) {
      if (c.contacto_id) {
        if (!grupos[c.contacto_id]) grupos[c.contacto_id] = [];
        grupos[c.contacto_id].push(c);
      }
    }
    for (const grupo of Object.values(grupos)) {
      if (grupo.length < 2) continue;
      const mejorNombre = grupo.find(c => tieneNombre(c.canal_user_name))?.canal_user_name;
      // Preferir foto de Instagram (URLs más duraderas), luego Messenger
      const fotoIG  = grupo.find(c => c.canal === 'instagram'  && c.canal_user_photo)?.canal_user_photo;
      const fotoMsg = grupo.find(c => c.canal === 'messenger'  && c.canal_user_photo)?.canal_user_photo;
      const mejorFoto = fotoIG || fotoMsg;
      for (const conv of grupo) {
        const patch = {};
        if (mejorNombre && !tieneNombre(conv.canal_user_name))   patch.canal_user_name  = mejorNombre;
        if (mejorFoto   && mejorFoto !== conv.canal_user_photo)  patch.canal_user_photo = mejorFoto;
        if (!Object.keys(patch).length) continue;
        await fetch(`${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv.id}`, {
          method: 'PATCH', headers: { ...shJ, Prefer: 'return=minimal' },
          body: JSON.stringify(patch)
        });
        updated++;
      }
    }

    return res.status(200).json({ ok: true, updated });
  }

  // ── PATCH ?id=xxx&action=update-name — editar nombre del contacto ─────────
  if (req.method === 'PATCH' && req.query.id && req.query.action === 'update-name') {
    const conv_id = req.query.id;
    const nombre  = (req.body?.nombre || '').trim().slice(0, 200);
    if (!nombre) return res.status(400).json({ error: 'Nombre requerido' });

    const rc = await fetch(
      `${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv_id}&cliente_id=eq.${cliente_id}&limit=1&select=id`,
      { headers: sh }
    );
    const [conv] = await rc.json();
    if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });

    await fetch(`${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv_id}`, {
      method: 'PATCH',
      headers: { ...shJ, Prefer: 'return=minimal' },
      body: JSON.stringify({ canal_user_name: nombre })
    });
    return res.status(200).json({ ok: true });
  }

  // ── PATCH ?id=xxx&action=update-estado — cambiar estado conversación ────────
  if (req.method === 'PATCH' && req.query.id && req.query.action === 'update-estado') {
    const conv_id = req.query.id;
    const estado  = req.body?.estado;
    if (!['abierto', 'cotizando', 'cerrado'].includes(estado)) {
      return res.status(400).json({ error: 'Estado inválido' });
    }
    const rc = await fetch(
      `${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv_id}&cliente_id=eq.${cliente_id}&limit=1&select=id`,
      { headers: sh }
    );
    const [conv] = await rc.json();
    if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });
    await fetch(`${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv_id}`, {
      method: 'PATCH',
      headers: { ...shJ, Prefer: 'return=minimal' },
      body: JSON.stringify({ estado })
    });
    return res.status(200).json({ ok: true, estado });
  }

  // ── PATCH ?id=xxx&action=toggle-bot — pausar/reanudar bot ────────────────
  if (req.method === 'PATCH' && req.query.id && req.query.action === 'toggle-bot') {
    const conv_id  = req.query.id;
    const pausaVal = req.body?.pausa === true || req.body?.pausa === 'true';

    const rc = await fetch(
      `${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv_id}&cliente_id=eq.${cliente_id}&limit=1&select=canal,canal_user_id`,
      { headers: sh }
    );
    const [conv] = await rc.json();
    if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });

    await fetch(
      `${SUPABASE_URL}/rest/v1/chat_sessions?cliente_id=eq.${cliente_id}&canal=eq.${encodeURIComponent(conv.canal)}&canal_user_id=eq.${encodeURIComponent(conv.canal_user_id)}`,
      {
        method: 'PATCH',
        headers: { ...shJ, Prefer: 'return=minimal' },
        body: JSON.stringify({ pausa_bot: pausaVal })
      }
    );
    return res.status(200).json({ ok: true, pausa_bot: pausaVal });
  }

  // ── GET ?action=notif-config — leer estado de notificación ─────────────────
  if (req.method === 'GET' && req.query.action === 'notif-config') {
    const rb = await fetch(
      `${SUPABASE_URL}/rest/v1/bot_config?cliente_id=eq.${cliente_id}&select=notif_nuevo_mensaje,notif_email&limit=1`,
      { headers: sh }
    );
    const [bc] = await rb.json();
    return res.status(200).json({ notif_nuevo_mensaje: bc?.notif_nuevo_mensaje || false, notif_email: bc?.notif_email || '' });
  }

  // ── PATCH ?action=toggle-notif — activar/desactivar notificación ────────────
  if (req.method === 'PATCH' && req.query.action === 'toggle-notif') {
    const activo = req.body?.activo === true;
    const notif_email = typeof req.body?.notif_email === 'string' ? req.body.notif_email.trim() : null;
    const payload = { notif_nuevo_mensaje: activo };
    if (notif_email !== null) payload.notif_email = notif_email || null;
    const rbCheck = await fetch(
      `${SUPABASE_URL}/rest/v1/bot_config?cliente_id=eq.${cliente_id}&select=id&limit=1`,
      { headers: sh }
    );
    const [existing] = await rbCheck.json();
    if (existing) {
      await fetch(`${SUPABASE_URL}/rest/v1/bot_config?cliente_id=eq.${cliente_id}`, {
        method: 'PATCH',
        headers: { ...shJ, Prefer: 'return=minimal' },
        body: JSON.stringify(payload)
      });
    } else {
      await fetch(`${SUPABASE_URL}/rest/v1/bot_config`, {
        method: 'POST',
        headers: { ...shJ, Prefer: 'return=minimal' },
        body: JSON.stringify({ cliente_id, ...payload })
      });
    }
    return res.status(200).json({ ok: true, notif_nuevo_mensaje: activo });
  }

  // ── DELETE ?id=xxx — eliminar conversación y sus mensajes ───────────────────
  if (req.method === 'DELETE' && req.query.id) {
    const conv_id = req.query.id;
    const rc = await fetch(
      `${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv_id}&cliente_id=eq.${cliente_id}&limit=1&select=id,canal,canal_user_id`,
      { headers: sh }
    );
    const [conv] = await rc.json();
    if (!conv) return res.status(404).json({ error: 'Conversación no encontrada' });

    await Promise.all([
      fetch(`${SUPABASE_URL}/rest/v1/mensajes?conversacion_id=eq.${conv_id}`, {
        method: 'DELETE', headers: sh
      }),
      fetch(`${SUPABASE_URL}/rest/v1/chat_sessions?cliente_id=eq.${cliente_id}&canal=eq.${encodeURIComponent(conv.canal)}&canal_user_id=eq.${encodeURIComponent(conv.canal_user_id)}`, {
        method: 'DELETE', headers: sh
      })
    ]);
    await fetch(`${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv_id}`, {
      method: 'DELETE', headers: sh
    });
    return res.status(200).json({ ok: true });
  }

  // ── PATCH ?action=merge — unificar conversaciones bajo un contacto_id ────────
  if (req.method === 'PATCH' && req.query.action === 'merge') {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || ids.length < 2) {
      return res.status(400).json({ error: 'Se requieren al menos 2 IDs' });
    }
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!ids.every(id => uuidRe.test(id))) return res.status(400).json({ error: 'IDs inválidos' });

    const rc = await fetch(
      `${SUPABASE_URL}/rest/v1/conversaciones?id=in.(${ids.join(',')})&cliente_id=eq.${cliente_id}&select=id,contacto_id`,
      { headers: sh }
    );
    const convs = await rc.json();
    if (!Array.isArray(convs) || convs.length !== ids.length) {
      return res.status(403).json({ error: 'Acceso denegado o IDs inválidos' });
    }
    const cidCounts = {};
    for (const c of convs) {
      if (c.contacto_id) cidCounts[c.contacto_id] = (cidCounts[c.contacto_id] || 0) + 1;
    }
    const uniqueCids = Object.keys(cidCounts);
    let contacto_id;
    if (uniqueCids.length === 0) {
      contacto_id = crypto.randomUUID();
    } else if (uniqueCids.length === 1) {
      contacto_id = uniqueCids[0];
    } else {
      contacto_id = uniqueCids.reduce((a, b) => cidCounts[a] >= cidCounts[b] ? a : b);
      console.warn('bandeja merge: múltiples contacto_ids, usando el más frecuente:', contacto_id, '(otros:', uniqueCids.filter(c => c !== contacto_id).join(', '), ')');
    }
    await fetch(
      `${SUPABASE_URL}/rest/v1/conversaciones?id=in.(${ids.join(',')})`,
      { method: 'PATCH', headers: { ...shJ, Prefer: 'return=minimal' }, body: JSON.stringify({ contacto_id }) }
    );
    return res.status(200).json({ ok: true, contacto_id });
  }

  // ── PATCH ?action=unlink&id=xxx — desvincular conversación ──────────────────
  if (req.method === 'PATCH' && req.query.action === 'unlink' && req.query.id) {
    const conv_id = req.query.id;
    const rc = await fetch(
      `${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv_id}&cliente_id=eq.${cliente_id}&limit=1&select=id`,
      { headers: sh }
    );
    const [conv] = await rc.json();
    if (!conv) return res.status(404).json({ error: 'No encontrada' });
    await fetch(`${SUPABASE_URL}/rest/v1/conversaciones?id=eq.${conv_id}`, {
      method: 'PATCH', headers: { ...shJ, Prefer: 'return=minimal' }, body: JSON.stringify({ contacto_id: null })
    });
    return res.status(200).json({ ok: true });
  }

  // ── POST ?action=wa-connect-phone — guardar número WA elegido por el usuario ─
  if (req.method === 'POST' && req.query.action === 'wa-connect-phone') {
    const { phone, token } = req.body || {};
    if (!phone?.id || !token) return res.status(400).json({ error: 'Datos incompletos' });
    // Suscribir app al WABA
    await fetch(`https://graph.facebook.com/v19.0/${phone.waba_id}/subscribed_apps`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: token })
    }).catch(() => {});
    const r0 = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}&select=canales_meta&limit=1`, { headers: sh });
    const [cli] = await r0.json();
    const merged = {
      ...(cli?.canales_meta || {}),
      wa_phone_number_id: phone.id,
      wa_token:           token,
      wa_display_phone:   phone.display_phone_number,
      wa_verified_name:   phone.verified_name,
      wa_waba_id:         phone.waba_id
    };
    await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}`, {
      method: 'PATCH',
      headers: { ...shJ, Prefer: 'return=minimal' },
      body: JSON.stringify({ canales_meta: merged })
    });
    return res.status(200).json({ ok: true });
  }

  // ── POST ?action=fb-connect-page — guardar página FB elegida por el usuario ──
  if (req.method === 'POST' && req.query.action === 'fb-connect-page') {
    const { pageId, userToken } = req.body || {};
    if (!pageId || !userToken) return res.status(400).json({ error: 'Datos incompletos' });
    // Obtener page access token para la página seleccionada
    const pagesRes = await fetch(`https://graph.facebook.com/v19.0/me/accounts?access_token=${userToken}`);
    const pagesData = await pagesRes.json();
    const page = (pagesData.data || []).find(p => p.id === pageId);
    if (!page) return res.status(400).json({ error: 'Página no encontrada' });
    const pageToken = page.access_token;
    // Obtener cuenta de Instagram vinculada
    const igRes = await fetch(`https://graph.facebook.com/v19.0/${pageId}?fields=instagram_business_account&access_token=${pageToken}`);
    const igData = await igRes.json();
    const igAccountId = igData.instagram_business_account?.id || null;
    console.log('[fb-connect-page] pageId:', pageId, '| igData:', JSON.stringify(igData).slice(0,200), '| igAccountId:', igAccountId, '| cliente_id:', cliente_id);
    // Suscribir página para recibir mensajes de Messenger
    const subPageRes = await fetch(`https://graph.facebook.com/v20.0/${pageId}/subscribed_apps`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: pageToken, subscribed_fields: ['messages', 'messaging_postbacks', 'messaging_optins'] })
    }).catch(() => null);
    if (subPageRes) console.log('[fb-connect-page] page sub status:', subPageRes.status);
    // Suscribir también la cuenta de Instagram para recibir DMs
    if (igAccountId) {
      const subIgRes = await fetch(`https://graph.facebook.com/v20.0/${igAccountId}/subscribed_apps`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_token: pageToken, subscribed_fields: ['messages'] })
      }).catch(() => null);
      const subIgData = subIgRes ? await subIgRes.json().catch(() => null) : null;
      console.log('[fb-connect-page] ig sub:', igAccountId, JSON.stringify(subIgData));
    }
    // Guardar en Supabase
    const r0 = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}&select=canales_meta&limit=1`, { headers: sh });
    const [cli] = await r0.json();
    const merged = {
      ...(cli?.canales_meta || {}),
      fb_page_id: pageId,
      fb_token:   pageToken,
      ...(igAccountId ? { ig_account_id: igAccountId, ig_token: pageToken } : {})
    };
    await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}`, {
      method: 'PATCH',
      headers: { ...shJ, Prefer: 'return=minimal' },
      body: JSON.stringify({ canales_meta: merged })
    });
    return res.status(200).json({ ok: true, pageName: page.name, igAccountId });
  }

  // ── GET ?action=webhook-info — URL y verify token para configurar Meta ───────
  if (req.method === 'GET' && req.query.action === 'webhook-info') {
    return res.status(200).json({
      webhook_url:   'https://app.attempo.cl/api/meta-webhook',
      verify_token:  process.env.META_VERIFY_TOKEN || ''
    });
  }

  // ── GET ?action=test-canal&canal=whatsapp|messenger|instagram ─────────────
  if (req.method === 'GET' && req.query.action === 'test-canal') {
    const canal = req.query.canal;
    const r0 = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}&select=canales_meta&limit=1`, { headers: sh });
    const [cli] = await r0.json();
    const m = cli?.canales_meta || {};
    if (canal === 'whatsapp') {
      if (!m.wa_phone_number_id || !m.wa_token) return res.status(200).json({ ok: false, error: 'Sin credenciales guardadas — activa WhatsApp primero.' });
      const gr = await fetch(`https://graph.facebook.com/v20.0/${m.wa_phone_number_id}?fields=display_phone_number,verified_name,quality_rating&access_token=${m.wa_token}`);
      const gd = await gr.json();
      if (gd.error) return res.status(200).json({ ok: false, error: gd.error.message });
      return res.status(200).json({ ok: true, phone: gd.display_phone_number, name: gd.verified_name, quality: gd.quality_rating });
    }
    if (canal === 'messenger') {
      if (!m.fb_page_id || !m.fb_token) return res.status(200).json({ ok: false, error: 'Sin credenciales guardadas — conecta con Meta primero.' });
      const gr = await fetch(`https://graph.facebook.com/v20.0/${m.fb_page_id}?fields=name,fan_count&access_token=${m.fb_token}`);
      const gd = await gr.json();
      if (gd.error) return res.status(200).json({ ok: false, error: gd.error.message });
      return res.status(200).json({ ok: true, name: gd.name, fans: gd.fan_count });
    }
    if (canal === 'instagram') {
      if (!m.ig_account_id || !m.ig_token) return res.status(200).json({ ok: false, error: 'Sin credenciales guardadas — conecta con Meta primero.' });
      const gr = await fetch(`https://graph.facebook.com/v20.0/${m.ig_account_id}?fields=name,username,followers_count&access_token=${m.ig_token}`);
      const gd = await gr.json();
      if (gd.error) return res.status(200).json({ ok: false, error: gd.error.message });
      return res.status(200).json({ ok: true, name: gd.name, username: '@' + (gd.username||''), followers: gd.followers_count });
    }
    return res.status(400).json({ error: 'Canal inválido' });
  }

  // ── GET ?action=leads — listar leads del pipeline ────────────────────────────
  if (req.method === 'GET' && req.query.action === 'leads') {
    const estado = req.query.estado; // nuevo | calificado | agendado | perdido | undefined
    const estadosValidos = ['nuevo', 'calificado', 'propuesta', 'agendado', 'perdido'];
    let url = `${SUPABASE_URL}/rest/v1/leads?cliente_id=eq.${cliente_id}&order=created_at.desc&limit=200&select=*`;
    if (estado && estadosValidos.includes(estado)) {
      url += `&estado=eq.${estado}`;
    }
    const r = await fetch(url, { headers: sh });
    if (!r.ok) {
      const errBody = await r.text().catch(() => '');
      return res.status(502).json({ error: 'supabase_error', status: r.status, body: errBody.slice(0,200), cliente_id });
    }
    const data = await r.json();
    if (req.query.debug === '1') {
      const rAll = await fetch(`${SUPABASE_URL}/rest/v1/leads?select=cliente_id&limit=50`, { headers: sh });
      const allLeads = await rAll.json().catch(() => []);
      const byClient = {};
      (Array.isArray(allLeads) ? allLeads : []).forEach(l => { byClient[l.cliente_id] = (byClient[l.cliente_id]||0)+1; });
      return res.status(200).json({ leads: Array.isArray(data) ? data : [], debug_cliente_id: cliente_id, debug_by_client: byClient });
    }
    return res.status(200).json(Array.isArray(data) ? data : []);
  }

  // ── PATCH ?action=lead-estado&id=xxx — cambiar etapa de un lead ──────────────
  if (req.method === 'PATCH' && req.query.action === 'lead-estado' && req.query.id) {
    const lead_id = req.query.id;
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRe.test(lead_id)) return res.status(400).json({ error: 'ID inválido' });
    const { estado, notas, requiere_atencion, motivo_perdida } = req.body || {};
    const estadosValidos = ['nuevo', 'calificado', 'propuesta', 'agendado', 'perdido'];
    if (estado && !estadosValidos.includes(estado)) return res.status(400).json({ error: 'Estado inválido' });
    // Verificar que el lead pertenece a este cliente
    const rc = await fetch(
      `${SUPABASE_URL}/rest/v1/leads?id=eq.${lead_id}&cliente_id=eq.${cliente_id}&limit=1&select=id`,
      { headers: sh }
    );
    const [lead] = await rc.json();
    if (!lead) return res.status(404).json({ error: 'Lead no encontrado' });
    const patch = {};
    if (estado) patch.estado = estado;
    if (notas !== undefined) patch.notas = notas;
    if (requiere_atencion !== undefined) patch.requiere_atencion = requiere_atencion;
    if (motivo_perdida !== undefined) patch.motivo_perdida = motivo_perdida;
    await fetch(`${SUPABASE_URL}/rest/v1/leads?id=eq.${lead_id}`, {
      method: 'PATCH', headers: { ...shJ, Prefer: 'return=minimal' },
      body: JSON.stringify(patch)
    });
    return res.status(200).json({ ok: true });
  }

  // ── DELETE ?action=lead&id=xxx — eliminar un lead ────────────────────────────
  if (req.method === 'DELETE' && req.query.action === 'lead' && req.query.id) {
    const lead_id = req.query.id;
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRe.test(lead_id)) return res.status(400).json({ error: 'ID inválido' });
    const rc = await fetch(
      `${SUPABASE_URL}/rest/v1/leads?id=eq.${lead_id}&cliente_id=eq.${cliente_id}&limit=1&select=id`,
      { headers: sh }
    );
    const [lead] = await rc.json();
    if (!lead) return res.status(404).json({ error: 'Lead no encontrado' });
    await fetch(`${SUPABASE_URL}/rest/v1/leads?id=eq.${lead_id}`, {
      method: 'DELETE', headers: sh
    });
    return res.status(200).json({ ok: true });
  }

  // ── POST ?action=crear-lead — agregar lead manual ─────────────────────────
  if (req.method === 'POST' && req.query.action === 'crear-lead') {
    const { nombre, telefono, interes, notas, estado } = req.body || {};
    if (!nombre) return res.status(400).json({ error: 'Nombre requerido' });
    const estadosValidos = ['nuevo', 'calificado', 'propuesta', 'agendado', 'perdido'];
    const estadoFinal = estadosValidos.includes(estado) ? estado : 'nuevo';
    const canal_user_id = (telefono || '').replace(/\D/g, '') || `m_${Date.now()}`;
    const payload = {
      cliente_id,
      canal: 'manual',
      canal_user_id,
      canal_user_name: nombre,
      nombre,
      telefono: telefono || null,
      interes: interes || null,
      notas: notas || null,
      estado: estadoFinal,
    };
    const r = await fetch(`${SUPABASE_URL}/rest/v1/leads`, {
      method: 'POST',
      headers: { ...shJ, Prefer: 'return=representation' },
      body: JSON.stringify(payload)
    });
    const data = await r.json();
    return res.status(r.ok ? 201 : 400).json(Array.isArray(data) ? data[0] : data);
  }

  // ── POST ?action=clasificar-conversaciones — crear/actualizar leads desde chats ─
  if (req.method === 'POST' && req.query.action === 'clasificar-conversaciones') {
    try {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return res.status(400).json({ error: 'API key no configurada' });

    // 1. Cargar en paralelo: conversaciones (con ultimo_mensaje), chat_sessions, leads existentes
    const [rConv, rAllCs, rLeads] = await Promise.all([
      fetch(`${SUPABASE_URL}/rest/v1/conversaciones?cliente_id=eq.${cliente_id}&select=id,canal,canal_user_id,canal_user_name,ultimo_mensaje,ultimo_mensaje_at&order=ultimo_mensaje_at.desc&limit=50`, { headers: sh }),
      fetch(`${SUPABASE_URL}/rest/v1/chat_sessions?cliente_id=eq.${cliente_id}&select=canal,canal_user_id,messages,updated_at&order=updated_at.desc&limit=100`, { headers: sh }),
      fetch(`${SUPABASE_URL}/rest/v1/leads?cliente_id=eq.${cliente_id}&select=id,canal,canal_user_id,estado,updated_at`, { headers: sh })
    ]);
    const [convList, allSessions, existingLeads] = await Promise.all([rConv.json(), rAllCs.json(), rLeads.json()]);

    // Mapa de chat_sessions por canal|canal_user_id (match directo, sin URL-encode)
    const csMap = {};
    (Array.isArray(allSessions) ? allSessions : []).forEach(s => {
      if (s.canal && s.canal_user_id) csMap[`${s.canal}|${s.canal_user_id}`] = s;
    });

    // Mapa de leads existentes
    const leadMap = {};
    (Array.isArray(existingLeads) ? existingLeads : []).forEach(l => {
      leadMap[`${l.canal}|${l.canal_user_id}`] = l;
    });

    // 2. Candidatos: sin lead, o lead "nuevo" (siempre re-clasificar para mejorar)
    // No tocar leads calificado/agendado/perdido — esos se movieron intencionalmente
    const candidatos = (Array.isArray(convList) ? convList : []).filter(c => {
      const ex = leadMap[`${c.canal}|${c.canal_user_id}`];
      if (!ex) return true;
      if (ex.estado === 'calificado' || ex.estado === 'agendado' || ex.estado === 'perdido') return false;
      return true; // "nuevo" → siempre re-clasificar
    }).slice(0, 25);

    if (!candidatos.length) return res.status(200).json({ created: 0, updated: 0, skipped: 0, total: 0 });

    let created = 0, updated = 0, skipped = 0;

    for (const conv of candidatos) {
      try {
        // 3. Construir chatText desde chat_sessions.messages (fuente principal)
        let chatText = '';
        const cs = csMap[`${conv.canal}|${conv.canal_user_id}`] || null;

        if (cs?.messages && Array.isArray(cs.messages) && cs.messages.length > 0) {
          chatText = cs.messages.slice(-20).map(m => {
            let txt = typeof m.content === 'string' ? m.content
              : Array.isArray(m.content) ? m.content.filter(b => b.type === 'text').map(b => b.text).join(' ')
              : '';
            return txt.trim() ? `${m.role === 'assistant' ? 'Bot' : 'Usuario'}: ${txt.slice(0, 400)}` : null;
          }).filter(Boolean).join('\n');
        }

        // Fallback 1: tabla mensajes
        if (!chatText) {
          const rMsg = await fetch(
            `${SUPABASE_URL}/rest/v1/mensajes?conversacion_id=eq.${conv.id}&order=created_at.asc&limit=20&select=rol,contenido`,
            { headers: sh }
          );
          const msgArr = await rMsg.json();
          if (Array.isArray(msgArr) && msgArr.length > 0) {
            chatText = msgArr.map(m =>
              `${m.rol === 'bot' ? 'Bot' : 'Usuario'}: ${(m.contenido || '').slice(0, 400)}`
            ).filter(l => l.length > 10).join('\n');
          }
        }

        // Fallback 2: usar ultimo_mensaje de conversaciones como contexto mínimo
        if (!chatText && conv.ultimo_mensaje) {
          chatText = `Usuario: ${conv.ultimo_mensaje.slice(0, 400)}`;
        }

        // Siempre agregar contexto del contacto + último mensaje al inicio
        const ctxHeader = [
          `Canal: ${conv.canal}`,
          conv.canal_user_name ? `Contacto: ${conv.canal_user_name}` : null,
          conv.ultimo_mensaje ? `Último mensaje: "${conv.ultimo_mensaje.slice(0, 200)}"` : null
        ].filter(Boolean).join('\n');

        const chatContext = chatText ? `${ctxHeader}\n\nConversación:\n${chatText}` : ctxHeader;

        // 4. Clasificar con Claude Haiku
        let cls = {};
        if (chatContext) {
          try {
            const prompt = `Clasifica este contacto para el pipeline de ventas de un sistema de agendamiento de citas (attempo.cl). Responde SOLO con JSON válido, sin markdown.

{"nombre":"nombre real del contacto, null si no aparece","interes":"qué busca en máx 8 palabras, null si no está claro","estado":"nuevo|calificado|agendado|perdido","resumen":"una frase exacta de qué pasó"}

Reglas estrictas para el estado:
- perdido: mencionó "no gracias", "no me interesa", "no}", envió spam/publicidad, o la conversación fue irrelevante al negocio → SIEMPRE perdido
- agendado: confirmó fecha, hora o cita concreta → SIEMPRE agendado
- calificado: preguntó por precios, planes, horarios, cómo funciona, quiere información específica, mencionó el producto/servicio con interés → SIEMPRE calificado
- nuevo: SOLO si no encaja en ninguna de las categorías anteriores (saludó sin contexto)

Cuando el último mensaje del usuario es "no", "no gracias", "no}", spam o publicidad → estado es perdido.
Cuando el usuario preguntó algo específico sobre el producto/servicio → estado es calificado.
Sé decisivo: evita "nuevo" si hay evidencia clara de otro estado.

Datos del contacto:
${chatContext}`;

            const ai = await fetch('https://api.anthropic.com/v1/messages', {
              method: 'POST',
              headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
              body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 250, messages: [{ role: 'user', content: prompt }] })
            });
            const aiData = await ai.json();
            const rawText = aiData.content?.[0]?.text || '{}';
            const jsonMatch = rawText.match(/\{[\s\S]*\}/);
            const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : '{}');
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) cls = parsed;
          } catch (e) { console.warn('bandeja: error clasificando lead con Claude:', e.message); }
        }

        const estadosValidos = ['nuevo', 'calificado', 'propuesta', 'agendado', 'perdido'];
        const estado = estadosValidos.includes(cls.estado) ? cls.estado : 'nuevo';
        const nombre = cls.nombre || conv.canal_user_name || null;
        const interes = cls.interes || null;
        const resumen = cls.resumen || null;
        const key = `${conv.canal}|${conv.canal_user_id}`;
        const existing = leadMap[key];

        if (existing) {
          const patch = { nombre, interes, resumen, estado, updated_at: new Date().toISOString() };
          await fetch(`${SUPABASE_URL}/rest/v1/leads?id=eq.${existing.id}`, {
            method: 'PATCH',
            headers: { ...shJ, Prefer: 'return=minimal' },
            body: JSON.stringify(patch)
          });
          updated++;
        } else {
          await fetch(`${SUPABASE_URL}/rest/v1/leads`, {
            method: 'POST',
            headers: { ...shJ, Prefer: 'return=minimal' },
            body: JSON.stringify({ cliente_id, canal: conv.canal, canal_user_id: conv.canal_user_id, canal_user_name: nombre, nombre, interes, resumen, estado })
          });
          created++;
        }
      } catch (_) {
        skipped++;
      }
    }

    return res.status(200).json({ created, updated, skipped, total: candidatos.length });
    } catch (e) {
      return res.status(500).json({ error: e?.message || 'Error interno', detail: String(e) });
    }
  }

  // ── GET ?action=analizar-perdidas — clasificación IA de leads perdidos ────
  if (req.method === 'GET' && req.query.action === 'analizar-perdidas') {
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/leads?cliente_id=eq.${cliente_id}&estado=eq.perdido&select=nombre,interes,resumen,notas&order=created_at.desc&limit=60`,
      { headers: sh }
    );
    const leads = await r.json();
    if (!Array.isArray(leads) || leads.length === 0) {
      return res.status(200).json({ categorias: [], total: 0 });
    }
    const textos = leads.map((l, i) => {
      const partes = [];
      if (l.interes)  partes.push(`interés: ${l.interes}`);
      if (l.resumen)  partes.push(`contexto: ${l.resumen}`);
      if (l.notas)    partes.push(`notas: ${l.notas}`);
      return `Lead ${i + 1}: ${partes.join(' | ') || 'sin información'}`;
    }).join('\n');

    const prompt = `Eres un analista de CRM. Clasifica estos leads perdidos según la razón más probable de pérdida.
Categorías disponibles (usa solo estas): "No respondió", "Precio alto", "Sin disponibilidad horaria", "Ya tiene proveedor", "Fuera de área", "Otro".
Para cada categoría presente, devuelve cuántos leads caen ahí y un resumen de 1 frase de qué pasó.
RESPONDE SOLO con un JSON válido, sin markdown, con este formato exacto:
{"categorias":[{"nombre":"...","cantidad":N,"resumen":"..."}],"conclusion":"Una frase con el principal problema"}

Leads a analizar:
${textos}`;

    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return res.status(200).json({ categorias: [], total: leads.length, error: 'API key no configurada' });

    const ai = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 512, messages: [{ role: 'user', content: prompt }] })
    });
    const aiData = await ai.json();
    const raw = aiData.content?.[0]?.text || '{}';
    try {
      const parsed = JSON.parse(raw);
      return res.status(200).json({ ...parsed, total: leads.length });
    } catch {
      return res.status(200).json({ categorias: [], total: leads.length, raw });
    }
  }

  // ── CRM: Contactos y Derivaciones ────────────────────────────────────────
  const { op } = req.query;

  if (op === 'contactos' && req.method === 'GET') {
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/contactos?cliente_id=eq.${cliente_id}&order=ultimo_contacto.desc.nullslast&limit=500`,
      { headers: sh }
    );
    if (!r.ok) return res.status(502).json({ error: 'Error consultando contactos' });
    return res.status(200).json({ contactos: await r.json() });
  }

  if (op === 'contacto' && req.method === 'PATCH') {
    const { id } = req.query;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: 'ID inválido' });
    const body = req.body || {};
    const allowed = ['nombre','email','telefono','notas','etiquetas','estado','requiere_atencion'];
    const patch = { actualizado_en: new Date().toISOString() };
    for (const k of allowed) if (k in body) patch[k] = body[k];
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/contactos?id=eq.${id}&cliente_id=eq.${cliente_id}`,
      { method: 'PATCH', headers: { ...sh, 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify(patch) }
    );
    if (!r.ok) return res.status(502).json({ error: 'Error actualizando contacto' });
    return res.status(200).json({ ok: true });
  }

  if (op === 'derivaciones' && req.method === 'GET') {
    const { id } = req.query;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: 'ID inválido' });
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/derivaciones?contacto_id=eq.${id}&cliente_id=eq.${cliente_id}&order=creado_en.desc&limit=50`,
      { headers: sh }
    );
    if (!r.ok) return res.status(502).json({ error: 'Error consultando derivaciones' });
    return res.status(200).json({ derivaciones: await r.json() });
  }

  if (op === 'derivacion' && req.method === 'PATCH') {
    const { id } = req.query;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: 'ID inválido' });
    const body = req.body || {};
    const patch = {};
    if (body.estado)       patch.estado = body.estado;
    if (body.atendida_en)  patch.atendida_en = body.atendida_en;
    if (body.atendida_por) patch.atendida_por = body.atendida_por;
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/derivaciones?id=eq.${id}&cliente_id=eq.${cliente_id}`,
      { method: 'PATCH', headers: { ...sh, 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify(patch) }
    );
    if (!r.ok) return res.status(502).json({ error: 'Error actualizando derivación' });
    return res.status(200).json({ ok: true });
  }

  return res.status(405).end();
}
