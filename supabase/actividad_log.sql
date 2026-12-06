-- Registro de actividad + modo dueño del agente de WhatsApp.
-- Ejecutar una vez en Supabase → SQL Editor (después de wa_confirmaciones.sql).
--
-- Cada cambio en citas, profesionales, configuración del negocio, usuarios y chatbot
-- queda registrado con qué cambió, cuándo y quién (panel, paciente web, WhatsApp, sistema).
-- "Quién" viene del header x-actor que envía el backend de attempo en cada llamada a Supabase.

create table if not exists actividad_log (
  id          bigserial primary key,
  cliente_id  uuid,
  tabla       text not null,
  accion      text not null,           -- crear | editar | eliminar
  registro_id text,
  resumen     text,                    -- ej: nombre del paciente o del profesional
  cambios     jsonb,                   -- { campo: { antes, despues } }
  actor       text not null default 'sistema',
  created_at  timestamptz not null default now()
);
create index if not exists actividad_log_cliente_idx on actividad_log (cliente_id, created_at desc);
alter table actividad_log enable row level security;

create or replace function registrar_actividad() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  campos  text[] := TG_ARGV;               -- columnas a vigilar (vacío = todas menos las excluidas)
  excluir text[] := array['updated_at','actualizado_en','created_at','password','password_hash','google_refresh_token',
                          'canales_meta','rec_enviados','email_rec_enviado','rec_mes_count','rec_mes_key',
                          'mensajes_wa_usados','google_event_id','token','otp','mfa_secret'];
  viejo   jsonb := case when TG_OP <> 'INSERT' then to_jsonb(OLD) else '{}'::jsonb end;
  nuevo   jsonb := case when TG_OP <> 'DELETE' then to_jsonb(NEW) else '{}'::jsonb end;
  fila    jsonb := case when TG_OP = 'DELETE' then viejo else nuevo end;
  diff    jsonb := '{}'::jsonb;
  k       text;
  hdr     jsonb;
  actor   text;
  cid     text;
begin
  if TG_OP = 'UPDATE' then
    for k in select jsonb_object_keys(nuevo) loop
      continue when k = any(excluir);
      continue when array_length(campos, 1) is not null and not (k = any(campos));
      if (viejo -> k) is distinct from (nuevo -> k) then
        diff := diff || jsonb_build_object(k, jsonb_build_object('antes', viejo -> k, 'despues', nuevo -> k));
      end if;
    end loop;
    if diff = '{}'::jsonb then return null; end if;   -- nada relevante cambió
  end if;

  begin
    hdr := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then hdr := null;
  end;
  actor := left(coalesce(hdr ->> 'x-actor', 'sistema'), 120);

  cid := case when TG_TABLE_NAME = 'clientes_sistema' then fila ->> 'id' else fila ->> 'cliente_id' end;

  insert into actividad_log (cliente_id, tabla, accion, registro_id, resumen, cambios, actor)
  values (
    case when cid ~* '^[0-9a-f-]{36}$' then cid::uuid else null end,
    TG_TABLE_NAME,
    case TG_OP when 'INSERT' then 'crear' when 'UPDATE' then 'editar' else 'eliminar' end,
    fila ->> 'id',
    left(coalesce(fila ->> 'nombre_paciente', fila ->> 'nombre', fila ->> 'nombre_negocio', fila ->> 'username', ''), 120),
    case when TG_OP = 'UPDATE' then diff
         when TG_OP = 'INSERT' and TG_TABLE_NAME = 'citas'
           then jsonb_build_object('fecha', fila -> 'fecha', 'hora', fila -> 'hora', 'servicio', fila -> 'servicio', 'estado', fila -> 'estado')
         else null end,
    actor
  );
  return null;
exception when others then
  return null;  -- el registro nunca debe bloquear una operación real
end $$;

drop trigger if exists actividad_citas on citas;
create trigger actividad_citas after insert or update or delete on citas
  for each row execute function registrar_actividad(
    'estado','fecha','hora','especialista_id','servicio','precio','nombre_paciente','tel_paciente','email_paciente','notas','nota','metodo_pago','modalidad');

drop trigger if exists actividad_especialistas on especialistas;
create trigger actividad_especialistas after insert or update or delete on especialistas
  for each row execute function registrar_actividad();

drop trigger if exists actividad_clientes on clientes_sistema;
create trigger actividad_clientes after update on clientes_sistema
  for each row execute function registrar_actividad(
    'nombre_negocio','servicios','direccion','email','telefono','metodos_pago','datos_banco','ubicaciones',
    'recordatorios_config','promociones','logo_url','confirmacion_wa_activa','wa_telefonos_dueno','tipo_plan');

drop trigger if exists actividad_usuarios on usuarios;
create trigger actividad_usuarios after insert or update or delete on usuarios
  for each row execute function registrar_actividad('username','nombre','email','rol','activo','destino');

drop trigger if exists actividad_bot_config on bot_config;
create trigger actividad_bot_config after insert or update on bot_config
  for each row execute function registrar_actividad();

-- Números de WhatsApp de la dueña/dueño (formato 569XXXXXXXX). Cuando escriben al agente,
-- reciben el modo gestión: agenda, cancelaciones, reagendamientos y cambios en el panel.
alter table clientes_sistema add column if not exists wa_telefonos_dueno text[] not null default '{}';
create index if not exists clientes_wa_dueno_idx on clientes_sistema using gin (wa_telefonos_dueno);
