-- Registro de correos automáticos enviados: la clave única impide reenviar el mismo correo.
create table if not exists email_envios (
  clave       text primary key,
  cliente_id  uuid,
  email       text,
  tipo        text,
  created_at  timestamptz not null default now()
);
create index if not exists email_envios_email_fecha on email_envios (email, created_at);
alter table email_envios enable row level security;  -- sin políticas: solo el servidor (service key) accede
