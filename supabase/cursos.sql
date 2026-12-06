-- ================================================
-- MÓDULO CURSOS (add-on de pago)
-- Ejecutar una vez en el SQL Editor de Supabase.
--
-- Todas las tablas tienen RLS activado y SIN políticas para anon:
-- solo el servidor (/api/cursos con la service key) puede leer/escribir.
-- La activación del módulo vive en su propia tabla (no en clientes_sistema)
-- para que nadie pueda autoactivarse con la llave pública.
-- ================================================

-- 1. Activación del módulo por negocio (lo controla solo el superadmin)
CREATE TABLE IF NOT EXISTS cursos_modulo (
  cliente_id      UUID PRIMARY KEY REFERENCES clientes_sistema(id) ON DELETE CASCADE,
  activo          BOOLEAN NOT NULL DEFAULT false,
  solicitado_at   TIMESTAMPTZ,            -- cuándo el cliente pidió activarlo
  activado_at     TIMESTAMPTZ,
  notas           TEXT DEFAULT '',
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Cursos
CREATE TABLE IF NOT EXISTS cursos (
  id              UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  cliente_id      UUID NOT NULL REFERENCES clientes_sistema(id) ON DELETE CASCADE,
  slug            TEXT NOT NULL,
  titulo          TEXT NOT NULL,
  subtitulo       TEXT DEFAULT '',
  descripcion     TEXT DEFAULT '',
  para_quien      TEXT DEFAULT '',
  beneficios      JSONB DEFAULT '[]',
  precio          INTEGER NOT NULL DEFAULT 0,      -- CLP
  imagen_url      TEXT DEFAULT '',
  estado          TEXT NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador','publicado','archivado')),
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (cliente_id, slug)
);
CREATE INDEX IF NOT EXISTS cursos_cliente_idx ON cursos(cliente_id);

-- 3. Lecciones
CREATE TABLE IF NOT EXISTS curso_lecciones (
  id              UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  curso_id        UUID NOT NULL REFERENCES cursos(id) ON DELETE CASCADE,
  cliente_id      UUID NOT NULL REFERENCES clientes_sistema(id) ON DELETE CASCADE,
  orden           INTEGER NOT NULL DEFAULT 0,
  titulo          TEXT NOT NULL,
  resumen         TEXT DEFAULT '',
  contenido       TEXT DEFAULT '',                 -- texto (markdown simple)
  video_url       TEXT DEFAULT '',                 -- YouTube / Vimeo / Drive / Loom
  duracion_min    INTEGER DEFAULT 0,
  es_preview      BOOLEAN DEFAULT false,           -- visible gratis en la página de venta
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS curso_lecciones_curso_idx ON curso_lecciones(curso_id, orden);

-- 4. Compras / alumnos
CREATE TABLE IF NOT EXISTS curso_compras (
  id              UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  curso_id        UUID NOT NULL REFERENCES cursos(id) ON DELETE CASCADE,
  cliente_id      UUID NOT NULL REFERENCES clientes_sistema(id) ON DELETE CASCADE,
  nombre          TEXT NOT NULL,
  email           TEXT NOT NULL,
  telefono        TEXT DEFAULT '',
  monto           INTEGER NOT NULL DEFAULT 0,
  estado          TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','pagado','manual','reembolsado')),
  mp_payment_id   TEXT,
  token_hash      TEXT,                            -- sha256 del link de acceso del alumno
  completadas     JSONB DEFAULT '[]',              -- ids de lecciones completadas
  ultimo_acceso   TIMESTAMPTZ,
  pagado_at       TIMESTAMPTZ,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS curso_compras_curso_idx  ON curso_compras(curso_id);
CREATE INDEX IF NOT EXISTS curso_compras_token_idx  ON curso_compras(token_hash);
CREATE INDEX IF NOT EXISTS curso_compras_email_idx  ON curso_compras(lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS curso_compras_mp_uidx ON curso_compras(mp_payment_id) WHERE mp_payment_id IS NOT NULL;

-- RLS: activado, sin políticas => anon/authenticated no ven nada. service_role ignora RLS.
ALTER TABLE cursos_modulo    ENABLE ROW LEVEL SECURITY;
ALTER TABLE cursos           ENABLE ROW LEVEL SECURITY;
ALTER TABLE curso_lecciones  ENABLE ROW LEVEL SECURITY;
ALTER TABLE curso_compras    ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON cursos_modulo, cursos, curso_lecciones, curso_compras FROM anon, authenticated;

-- Para activar el módulo a mano (también se puede desde el superadmin):
-- INSERT INTO cursos_modulo (cliente_id, activo, activado_at) VALUES ('<cliente_id>', true, now())
--   ON CONFLICT (cliente_id) DO UPDATE SET activo = true, activado_at = now(), updated_at = now();
