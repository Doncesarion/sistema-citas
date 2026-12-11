// Correo de bienvenida a nuevas cuentas demo + registro del envío para seguimiento (Resend).
const SUPA_URL = 'https://xztqawulvrtjvtfixofy.supabase.co';
const _esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const WA_AYUDA = '56957285407';

export function htmlBienvenida(primerNombreRaw) {
  const primerNombre = _esc(primerNombreRaw);
  const waTexto = encodeURIComponent(`Hola César, soy ${String(primerNombreRaw || '').trim()} y acabo de crear mi cuenta en attempo. Me gustaría que me ayudaran a configurar mi agenda.`);
  const paso = (n, titulo, desc, href, cta) => `
    <tr><td style="padding:0 0 12px">
      <table width="100%" cellpadding="0" cellspacing="0" style="background:#f8f7ff;border-radius:12px;border:1px solid #ede9fe">
        <tr>
          <td style="width:44px;padding:16px 0 16px 16px;vertical-align:top">
            <div style="width:28px;height:28px;border-radius:50%;background:#6C5CE4;color:#fff;font-size:13px;font-weight:700;line-height:28px;text-align:center">${n}</div>
          </td>
          <td style="padding:16px 16px 16px 10px">
            <p style="margin:0 0 3px;color:#1e1b3a;font-size:15px;font-weight:700">${titulo}</p>
            <p style="margin:0 0 8px;color:#6b7280;font-size:13.5px;line-height:1.5">${desc}</p>
            <a href="${href}" style="color:#6C5CE4;font-size:13px;font-weight:600;text-decoration:none">${cta} →</a>
          </td>
        </tr>
      </table>
    </td></tr>`;

  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f5f3ff;font-family:Inter,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f5f3ff;padding:36px 16px">
<tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(108,92,228,0.10)">

<tr><td style="background:#6C5CE4;padding:26px 32px;text-align:center">
  <img src="https://app.attempo.cl/logo_attempo.png" alt="attempo" height="34" style="display:block;margin:0 auto 6px">
  <p style="margin:0;color:rgba(255,255,255,0.85);font-size:13px">Todo a tu tiempo</p>
</td></tr>

<tr><td style="padding:34px 34px 8px">
  <h1 style="margin:0 0 16px;color:#1e1b3a;font-size:23px;line-height:1.3">¡Hola, ${primerNombre}! Gracias por ser parte de attempo 💜</h1>
  <p style="margin:0 0 14px;color:#4b5563;font-size:15px;line-height:1.7">
    Soy César, fundador de attempo. Quería escribirte personalmente para agradecerte por confiar en nosotros.
    Creamos attempo para que puedas dedicar tu tiempo a lo que importa, tus pacientes y clientes, y no a coordinar horas por mensaje.
  </p>
  <p style="margin:0 0 22px;color:#4b5563;font-size:15px;line-height:1.7">
    Tienes <strong style="color:#6C5CE4">14 días de prueba gratis</strong>, con todo incluido. Para dejar tu agenda lista solo necesitas 3 pasos:
  </p>
</td></tr>

<tr><td style="padding:0 34px 8px">
  <table width="100%" cellpadding="0" cellspacing="0">
    ${paso(1, 'Crea tu primer servicio', 'Lo que ofreces, cuánto dura y su valor. Por ejemplo: "Consulta inicial · 50 min".', 'https://app.attempo.cl/configuracion/servicios', 'Crear mi servicio')}
    ${paso(2, 'Configura tus horarios', 'Los días y horas en que quieres recibir reservas. Tú decides cuándo atiendes.', 'https://app.attempo.cl/configuracion/horarios', 'Configurar horarios')}
    ${paso(3, 'Comparte tu link de reservas', 'Ponlo en tu Instagram, WhatsApp o sitio web y empieza a recibir horas, incluso mientras duermes.', 'https://app.attempo.cl/bandeja/canales', 'Ver mi link')}
  </table>
</td></tr>

<tr><td style="padding:14px 34px 6px">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:14px">
    <tr><td style="padding:22px 22px 20px">
      <p style="margin:0 0 6px;color:#065f46;font-size:16px;font-weight:700">¿Prefieres que lo configuremos contigo?</p>
      <p style="margin:0 0 16px;color:#047857;font-size:14px;line-height:1.6">
        No tienes que hacerlo por tu cuenta. Te acompañamos en una videollamada corta (15–20 minutos) y dejamos tu agenda funcionando juntos, <strong>sin costo</strong>.
      </p>
      <a href="https://wa.me/${WA_AYUDA}?text=${waTexto}" style="display:inline-block;background:#25D366;color:#fff;text-decoration:none;padding:12px 22px;border-radius:10px;font-size:14px;font-weight:700">Quiero ayuda para configurar →</a>
      <p style="margin:12px 0 0;color:#047857;font-size:12.5px">O simplemente responde este correo y te escribimos.</p>
    </td></tr>
  </table>
</td></tr>

<tr><td style="padding:24px 34px 30px">
  <p style="margin:0 0 4px;color:#4b5563;font-size:15px;line-height:1.6">Estamos muy felices de tenerte aquí.</p>
  <p style="margin:0 0 18px;color:#4b5563;font-size:15px">Un abrazo,</p>
  <p style="margin:0;color:#1e1b3a;font-size:15px;font-weight:700">César Salinas</p>
  <p style="margin:2px 0 0;color:#9ca3af;font-size:13px">Fundador de attempo</p>
  <div style="margin-top:22px">
    <a href="https://app.attempo.cl/admin" style="display:inline-block;border:1px solid #ddd6fe;color:#6C5CE4;text-decoration:none;padding:10px 18px;border-radius:9px;font-size:13.5px;font-weight:600">Ir a mi panel</a>
  </div>
</td></tr>

<tr><td style="background:#f9f8ff;padding:16px 32px;text-align:center;border-top:1px solid #ede9fe">
  <p style="margin:0;color:#9ca3af;font-size:12px">attempo · Todo a tu tiempo · <a href="https://attempo.cl" style="color:#9ca3af">attempo.cl</a></p>
</td></tr>

</table>
</td></tr>
</table>
</body></html>`;
}

/**
 * Envía el correo de bienvenida y guarda el id de Resend en clientes_sistema.bienvenida_email
 * ({ ultimo_id, ultimo_envio, envios: [{ id, at, origen }] }) para consultar si fue abierto.
 */
export async function enviarBienvenida({ email, nombre, cliente_id, origen = 'registro' }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return { ok: false, error: 'RESEND_API_KEY no configurada' };
  const primerNombre = String(nombre || '').trim().split(' ')[0] || '';
  let id = null;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'attempo <contacto@attempo.cl>',
        to: [email],
        subject: `¡Gracias por ser parte de attempo, ${primerNombre}! 💜`,
        html: htmlBienvenida(primerNombre),
        tags: [{ name: 'tipo', value: 'bienvenida' }],
      }),
      signal: AbortSignal.timeout(8000),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: d?.message || `Resend ${r.status}` };
    id = d.id;
  } catch (e) {
    return { ok: false, error: e.message };
  }

  // Registrar el envío (si la columna aún no existe, no rompe el flujo)
  if (cliente_id && id && process.env.SUPABASE_SERVICE_KEY) {
    const sk = process.env.SUPABASE_SERVICE_KEY;
    const sh = { apikey: sk, Authorization: `Bearer ${sk}`, 'Content-Type': 'application/json' };
    try {
      const rPrev = await fetch(`${SUPA_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cliente_id)}&select=bienvenida_email&limit=1`, { headers: sh });
      const [prev] = rPrev.ok ? await rPrev.json() : [];
      const envios = Array.isArray(prev?.bienvenida_email?.envios) ? prev.bienvenida_email.envios : [];
      const at = new Date().toISOString();
      const rUp = await fetch(`${SUPA_URL}/rest/v1/clientes_sistema?id=eq.${encodeURIComponent(cliente_id)}`, {
        method: 'PATCH', headers: { ...sh, Prefer: 'return=minimal' },
        body: JSON.stringify({ bienvenida_email: { ultimo_id: id, ultimo_envio: at, envios: [...envios, { id, at, origen }].slice(-10) } }),
      });
      if (!rUp.ok) console.error('[bienvenida] no se pudo registrar envío:', rUp.status, await rUp.text().catch(() => ''));
    } catch (e) { console.error('[bienvenida] registro envío:', e.message); }
  }
  return { ok: true, id };
}

const EVENTOS = {
  sent: 'Enviado', delivered: 'Entregado', delivery_delayed: 'Entrega demorada', opened: 'Abierto',
  clicked: 'Hizo clic en un enlace', bounced: 'Rebotó', complained: 'Marcado como spam', canceled: 'Cancelado',
  queued: 'En cola', scheduled: 'Programado', failed: 'Falló',
};

/** Estado de un correo en Resend (requiere API key con acceso completo, no solo de envío) */
export async function estadoCorreo(id) {
  const key = process.env.RESEND_API_KEY;
  if (!key || !id) return { ok: false, error: 'sin_datos' };
  try {
    const r = await fetch(`https://api.resend.com/emails/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000),
    });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401 || r.status === 403) return { ok: false, error: 'permiso', detalle: d?.message };
    if (!r.ok) return { ok: false, error: d?.message || `Resend ${r.status}` };
    return { ok: true, id, last_event: d.last_event, estado: EVENTOS[d.last_event] || d.last_event || 'Sin datos', created_at: d.created_at };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
