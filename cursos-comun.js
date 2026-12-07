// Utilidades compartidas del módulo Cursos (panel, página de venta y área del alumno).
(function (w) {
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Markdown mínimo y seguro: escapa todo y luego aplica ##, -, 1., **negrita**, *cursiva*.
  function md(src) {
    var lines = esc(src || '').split(/\r?\n/), out = [], list = null;
    function inline(t) {
      return t.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<em>$2</em>');
    }
    function close() { if (list) { out.push('</' + list + '>'); list = null; } }
    lines.forEach(function (l) {
      var m;
      if ((m = l.match(/^#{1,3}\s+(.*)/))) { close(); out.push('<h3>' + inline(m[1]) + '</h3>'); }
      else if ((m = l.match(/^\s*[-•]\s+(.*)/))) { if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul'; } out.push('<li>' + inline(m[1]) + '</li>'); }
      else if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== 'ol') { close(); out.push('<ol>'); list = 'ol'; } out.push('<li>' + inline(m[1]) + '</li>'); }
      else if (!l.trim()) { close(); }
      else { close(); out.push('<p>' + inline(l) + '</p>'); }
    });
    close();
    return out.join('');
  }

  // Convierte un link de YouTube / Vimeo / Drive / Loom a su URL de reproductor embebido.
  function embed(url) {
    if (!url) return null;
    var u; try { u = new URL(url); } catch (e) { return null; }
    var h = u.hostname.replace(/^www\./, ''), m;
    if (h === 'youtu.be') return 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(u.pathname.slice(1)) + '?enablejsapi=1&rel=0';
    if (/youtube\.com$/.test(h)) {
      if (u.searchParams.get('v')) return 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(u.searchParams.get('v')) + '?enablejsapi=1&rel=0';
      if ((m = u.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]+)/))) return 'https://www.youtube-nocookie.com/embed/' + m[1] + '?enablejsapi=1&rel=0';
    }
    if (/vimeo\.com$/.test(h) && (m = u.pathname.match(/(\d{6,})/))) return 'https://player.vimeo.com/video/' + m[1];
    if (h === 'drive.google.com' && (m = u.pathname.match(/\/file\/d\/([\w-]+)/))) return 'https://drive.google.com/file/d/' + m[1] + '/preview';
    if (/loom\.com$/.test(h) && (m = u.pathname.match(/\/(?:share|embed)\/([\w]+)/))) return 'https://www.loom.com/embed/' + m[1];
    return null;
  }

  function videoHtml(url) {
    var e = embed(url);
    if (e) {
      var plat = e.includes('youtube') ? 'yt' : e.includes('vimeo') ? 'vi' : 'other';
      return '<div class="cv-video"><iframe id="cur-video-frame" data-plat="' + plat + '" src="' + esc(e) + '" allow="fullscreen; picture-in-picture; encrypted-media" allowfullscreen loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe></div>';
    }
    if (url) return '<p><a class="cv-link" href="' + esc(url) + '" target="_blank" rel="noopener">▶ Ver video de la lección</a></p>';
    return '';
  }

  function clp(n) { return '$' + Number(n || 0).toLocaleString('es-CL'); }

  async function api(accion, opts) {
    opts = opts || {};
    var qs = new URLSearchParams(Object.assign({ accion: accion }, opts.query || {}));
    var headers = { 'Content-Type': 'application/json' };
    if (opts.auth) {
      var t = localStorage.getItem('attempo_session_token');
      if (t) headers['x-session-token'] = t;
    }
    var r = await fetch('/api/cursos?' + qs.toString(), {
      method: opts.body ? 'POST' : 'GET', headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    var data = {}; try { data = await r.json(); } catch (e) {}
    if (!r.ok) { var err = new Error(data.error || 'Error ' + r.status); err.status = r.status; err.data = data; throw err; }
    return data;
  }

  w.CursosUI = { esc: esc, md: md, embed: embed, videoHtml: videoHtml, clp: clp, api: api };
})(window);
