-- Módulo Cursos v2: certificados + archivos adjuntos en lecciones
-- Ejecutar en Supabase → SQL Editor. Es seguro ejecutarlo más de una vez.
--
-- Después de ejecutar este SQL, crea el bucket de Storage para los archivos:
--   Supabase → Storage → New bucket
--   Name: cursos-archivos   ·   Public bucket: ON   →  Save
-- (El backend lo crea automáticamente en la primera subida si no existe,
--  pero crearlo manualmente con el dashboard es más confiable.)

ALTER TABLE cursos
  ADD COLUMN IF NOT EXISTS certificado_activo BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS certificado_texto  TEXT    NOT NULL DEFAULT '';

ALTER TABLE curso_lecciones
  ADD COLUMN IF NOT EXISTS archivos JSONB NOT NULL DEFAULT '[]';
-- archivos: [{ nombre, url, tipo, bytes }]
