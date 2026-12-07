-- Módulo Cursos v3: seguimiento de progreso, insignias y emails
-- Ejecutar en Supabase → SQL Editor. Es seguro ejecutarlo más de una vez.

ALTER TABLE curso_compras
  ADD COLUMN IF NOT EXISTS insignias       JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS emails_progreso JSONB NOT NULL DEFAULT '[]';
-- insignias:       [{ id, ganada_at }]
-- emails_progreso: [{ tipo, enviado_at }]  tipo = 'cron' | 'manual'
