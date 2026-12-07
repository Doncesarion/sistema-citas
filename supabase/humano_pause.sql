-- Pausa temporal por derivación a humano (auto-expira a los 7 días)
ALTER TABLE chat_sessions
  ADD COLUMN IF NOT EXISTS pausa_bot_hasta TIMESTAMPTZ;

-- Marca visual en la bandeja: "atención humana activa"
ALTER TABLE conversaciones
  ADD COLUMN IF NOT EXISTS atencion_humana BOOLEAN NOT NULL DEFAULT FALSE;
