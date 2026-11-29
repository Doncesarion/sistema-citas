import crypto from 'crypto';

const SUPABASE_URL  = 'https://xztqawulvrtjvtfixofy.supabase.co';
const REDIRECT_URI  = 'https://app.attempo.cl/api/oauth-login';

function makeSessionToken(cliente_id, rol, secret) {
  const expires = Date.now() + 24 * 60 * 60 * 1000;
  const payload = `${cliente_id}:${rol}:${expires}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function successPage(d) {
  const json = JSON.stringify(d).replace(/</g, '\\u003c');
  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
<title>Iniciando sesión…</title>
<style>body{margin:0;background:#f5f3ff;display:flex;align-items:center;justify-content:center;min-height:100vh;font-family:sans-serif}p{color:#6C5CE4;font-size:14px}</style>
</head><body><p>Iniciando sesión…</p>
<script>
(function(){
  var d=${json};
  try{
    localStorage.setItem('attempo_session_token',d.session_token);
    localStorage.setItem('attempo_user',JSON.stringify({
      nombre:d.nombre,rol:d.rol,cliente_id:d.cliente_id,
      plan:d.plan||'demo',fecha_expiracion:d.fecha_expiracion||null,
      tipo_plan:d.tipo_plan||null,ts:Date.now()
    }));
  }catch(e){}
  window.location.replace('/admin');
})();
<\/script></body></html>`;
}

function errorPage(msg, redirectTo) {
  const dest = (redirectTo === '/login' || redirectTo === '/registro')
    ? `${redirectTo}?oauth_error=${encodeURIComponent(msg)}`
    : redirectTo;
  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><title>Error</title></head>
<body><script>window.location.replace(${JSON.stringify(dest)});<\/script></body></html>`;
}

export default async function handler(req, res) {
  const SUPABASE_KEY    = process.env.SUPABASE_SERVICE_KEY;
  const SESSION_SECRET  = process.env.SESSION_SECRET;
  const sh = { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json' };

  const { code, state, error, provider } = req.query;

  // ── Iniciar flujo OAuth ──────────────────────────────────────────────────
  if (!code && !error) {
    const prov   = provider || 'google';
    const csrf   = crypto.randomBytes(16).toString('hex');
    const stateB = Buffer.from(JSON.stringify({ provider: prov, csrf })).toString('base64url');

    res.setHeader('Set-Cookie', `oauth_st=${csrf}; HttpOnly; SameSite=Lax; Path=/api/oauth-login; Max-Age=600`);

    if (prov === 'google') {
      const id = process.env.GOOGLE_LOGIN_CLIENT_ID;
      if (!id) return res.status(503).send('Google Sign-In no configurado. Agrega GOOGLE_LOGIN_CLIENT_ID.');
      const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: id, redirect_uri: REDIRECT_URI, response_type: 'code',
        scope: 'openid email profile', state: stateB, access_type: 'online',
      });
      return res.redirect(302, url);
    }

    if (prov === 'microsoft') {
      const id = process.env.MICROSOFT_CLIENT_ID;
      if (!id) return res.status(503).send('Microsoft Sign-In no configurado. Agrega MICROSOFT_CLIENT_ID.');
      const url = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?' + new URLSearchParams({
        client_id: id, redirect_uri: REDIRECT_URI, response_type: 'code',
        scope: 'openid email profile', state: stateB,
      });
      return res.redirect(302, url);
    }

    return res.status(400).send('Proveedor no soportado');
  }

  // ── Error desde el proveedor (usuario canceló) ───────────────────────────
  if (error) {
    res.setHeader('Content-Type', 'text/html');
    return res.send(errorPage('acceso_cancelado', '/login'));
  }

  // ── Callback con code ────────────────────────────────────────────────────
  let stateObj;
  try { stateObj = JSON.parse(Buffer.from(state, 'base64url').toString()); }
  catch { res.setHeader('Content-Type', 'text/html'); return res.send(errorPage('state_invalido', '/login')); }

  // Validar CSRF
  const rawCookie = req.headers.cookie?.split(';').find(c => c.trim().startsWith('oauth_st='));
  const cookieCsrf = rawCookie ? rawCookie.split('=')[1]?.trim() : '';
  if (!cookieCsrf || cookieCsrf !== stateObj.csrf) {
    res.setHeader('Content-Type', 'text/html');
    return res.send(errorPage('csrf_invalido', '/login'));
  }
  res.setHeader('Set-Cookie', 'oauth_st=; HttpOnly; SameSite=Lax; Path=/api/oauth-login; Max-Age=0');

  const prov = stateObj.provider;
  let email, nombre;

  try {
    if (prov === 'google') {
      const clientId     = process.env.GOOGLE_LOGIN_CLIENT_ID;
      const clientSecret = process.env.GOOGLE_LOGIN_CLIENT_SECRET;
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret,
          redirect_uri: REDIRECT_URI, grant_type: 'authorization_code' })
      });
      const tokens = await tokenRes.json();
      if (!tokenRes.ok || !tokens.access_token) throw new Error('google token exchange failed: ' + (tokens.error || ''));
      const infoRes  = await fetch('https://www.googleapis.com/oauth2/v2/userinfo',
        { headers: { Authorization: `Bearer ${tokens.access_token}` } });
      const info = await infoRes.json();
      email  = info.email;
      nombre = info.name;
    }

    if (prov === 'microsoft') {
      const clientId     = process.env.MICROSOFT_CLIENT_ID;
      const clientSecret = process.env.MICROSOFT_CLIENT_SECRET;
      const tokenRes = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret,
          redirect_uri: REDIRECT_URI, grant_type: 'authorization_code', scope: 'openid email profile' })
      });
      const tokens = await tokenRes.json();
      if (!tokenRes.ok || !tokens.access_token) throw new Error('microsoft token exchange failed: ' + (tokens.error || ''));
      const infoRes = await fetch('https://graph.microsoft.com/v1.0/me',
        { headers: { Authorization: `Bearer ${tokens.access_token}` } });
      const info = await infoRes.json();
      email  = info.mail || info.userPrincipalName;
      nombre = info.displayName;
    }
  } catch (e) {
    console.error('oauth-login exchange error:', e.message);
    res.setHeader('Content-Type', 'text/html');
    return res.send(errorPage('error_proveedor', '/login'));
  }

  if (!email) {
    res.setHeader('Content-Type', 'text/html');
    return res.send(errorPage('sin_email', '/login'));
  }

  const emailNorm = email.trim().toLowerCase();

  // Buscar usuario existente
  const rUser = await fetch(
    `${SUPABASE_URL}/rest/v1/usuarios?email=eq.${encodeURIComponent(emailNorm)}&select=id,email,nombre,rol,cliente_id&limit=1`,
    { headers: sh }
  );
  const users = await rUser.json();
  let user = Array.isArray(users) && users.length > 0 ? users[0] : null;
  let cliente_id = user?.cliente_id;

  // Cuenta nueva → crear automaticamente
  if (!user || !cliente_id) {
    const primerNombre = (nombre || emailNorm.split('@')[0]).split(' ')[0];
    const slugBase = (nombre || emailNorm.split('@')[0]).toLowerCase()
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const slug = `${slugBase || 'negocio'}-${Math.floor(1000 + Math.random() * 9000)}`;
    const today   = new Date().toISOString().split('T')[0];
    const expDate = new Date(); expDate.setDate(expDate.getDate() + 14);
    const expStr  = expDate.toISOString().split('T')[0];

    const rCli = await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema`, {
      method: 'POST',
      headers: { ...sh, Prefer: 'return=representation' },
      body: JSON.stringify({
        nombre_negocio:  `Consulta de ${primerNombre}`,
        email:           emailNorm,
        contacto_nombre: nombre || primerNombre,
        plan:            'demo',
        fecha_inicio:    today,
        fecha_expiracion: expStr,
        password_hash:   '',
        activo:          true,
        booking_slug:    slug,
        rubro:           null
      })
    });
    if (!rCli.ok) {
      res.setHeader('Content-Type', 'text/html');
      return res.send(errorPage('error_crear_cuenta', '/registro'));
    }
    const cliData  = await rCli.json();
    const cli      = Array.isArray(cliData) ? cliData[0] : cliData;
    cliente_id     = cli?.id;
    if (!cliente_id) {
      res.setHeader('Content-Type', 'text/html');
      return res.send(errorPage('error_crear_cuenta', '/registro'));
    }

    const rUsr = await fetch(`${SUPABASE_URL}/rest/v1/usuarios`, {
      method: 'POST',
      headers: { ...sh, Prefer: 'return=representation' },
      body: JSON.stringify({
        username:   emailNorm,
        email:      emailNorm,
        nombre:     nombre || primerNombre,
        password:   `oauth:${prov}`,
        rol:        'admin',
        cliente_id
      })
    });
    if (!rUsr.ok) {
      await fetch(`${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}`, { method: 'DELETE', headers: sh });
      res.setHeader('Content-Type', 'text/html');
      return res.send(errorPage('error_crear_usuario', '/registro'));
    }
    const usrData = await rUsr.json();
    user = Array.isArray(usrData) ? usrData[0] : usrData;
    user.rol = user?.rol || 'admin';
  }

  // Verificar estado del plan
  let plan = null, fecha_expiracion = null, tipo_plan = null;
  try {
    const rp = await fetch(
      `${SUPABASE_URL}/rest/v1/clientes_sistema?id=eq.${cliente_id}&select=plan,fecha_expiracion,tipo_plan&limit=1`,
      { headers: sh }
    );
    const [cli] = await rp.json();
    plan             = cli?.plan || null;
    fecha_expiracion = cli?.fecha_expiracion || null;
    tipo_plan        = cli?.tipo_plan || null;
  } catch(_) {}

  if (plan === 'demo' && fecha_expiracion) {
    const today = new Date().toISOString().split('T')[0];
    if (fecha_expiracion < today) {
      res.setHeader('Content-Type', 'text/html');
      return res.send(errorPage('trial_expirado', '/trial-expirada'));
    }
  }

  const session_token = makeSessionToken(cliente_id, user.rol || 'admin', SESSION_SECRET);

  res.setHeader('Content-Type', 'text/html');
  return res.send(successPage({
    session_token,
    nombre:           user.nombre || nombre,
    rol:              user.rol    || 'admin',
    cliente_id,
    plan,
    fecha_expiracion,
    tipo_plan
  }));
}
