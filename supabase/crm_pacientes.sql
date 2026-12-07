-- CRM de clientes: etiquetas y notas internas guardadas en el perfil del paciente
-- (antes las notas vivían dentro de la última cita y se perdían si esa cita se borraba).
-- Ejecutar una vez en Supabase → SQL Editor. Es seguro ejecutarlo más de una vez.

alter table pacientes add column if not exists etiquetas    text[] not null default '{}';
alter table pacientes add column if not exists notas_crm    text;
alter table pacientes add column if not exists notas_crm_at timestamptz;

create index if not exists pacientes_etiquetas_idx on pacientes using gin (etiquetas);
