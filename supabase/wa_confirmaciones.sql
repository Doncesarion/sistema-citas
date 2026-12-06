-- Agente de WhatsApp: confirmaciones de cita enviadas desde el número de attempo.
-- Ejecutar una vez en Supabase → SQL Editor.

create table if not exists wa_confirmaciones (
  id              uuid primary key default gen_random_uuid(),
  cita_id         uuid not null references citas(id) on delete cascade,
  cliente_id      uuid not null,
  telefono        text not null,              -- formato WhatsApp: 569XXXXXXXX
  phone_number_id text,                       -- número de WhatsApp que envió
  wamid           text,                       -- id del mensaje en Meta
  estado          text not null default 'enviando',
                  -- enviando | enviada | entregada | leida | confirmada | reagendada | cancelada | error
  error           text,
  enviado_at      timestamptz,
  respondido_at   timestamptz,
  created_at      timestamptz not null default now()
);

-- Una sola solicitud de confirmación por cita (evita envíos duplicados del cron)
create unique index if not exists wa_confirmaciones_cita_uidx on wa_confirmaciones (cita_id);
create index if not exists wa_confirmaciones_tel_idx   on wa_confirmaciones (telefono, enviado_at desc);
create index if not exists wa_confirmaciones_wamid_idx on wa_confirmaciones (wamid);

-- Solo el backend (service key) accede a esta tabla
alter table wa_confirmaciones enable row level security;

-- Activación por negocio (apagado por defecto)
alter table clientes_sistema add column if not exists confirmacion_wa_activa boolean not null default false;
