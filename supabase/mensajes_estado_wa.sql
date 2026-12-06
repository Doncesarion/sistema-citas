-- ─── Estado de entrega de WhatsApp en la bandeja ─────────────────────────────
-- Guarda el id que devuelve Meta (wamid) para cada mensaje enviado desde el
-- panel, y el estado que llega después por el webhook "statuses":
--   enviado → entregado → leido   (o fallido, con el motivo en wa_error)
-- Ejecutar una vez en Supabase → SQL Editor. Es idempotente.

ALTER TABLE mensajes ADD COLUMN IF NOT EXISTS wa_message_id text;
ALTER TABLE mensajes ADD COLUMN IF NOT EXISTS wa_estado     text;        -- enviado | entregado | leido | fallido
ALTER TABLE mensajes ADD COLUMN IF NOT EXISTS wa_error      text;        -- motivo legible cuando wa_estado = fallido
ALTER TABLE mensajes ADD COLUMN IF NOT EXISTS wa_estado_at  timestamptz;
ALTER TABLE mensajes ADD COLUMN IF NOT EXISTS wa_plantilla  text;        -- nombre de la plantilla, si se envió una

CREATE INDEX IF NOT EXISTS idx_mensajes_wa_message_id
  ON mensajes (wa_message_id) WHERE wa_message_id IS NOT NULL;
