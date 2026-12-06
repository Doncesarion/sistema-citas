# Agente de WhatsApp de attempo

Responde mensajes de WhatsApp como recepcionista (Claude) y puede **confirmar, reagendar y cancelar** citas.
Además envía, desde el número de attempo, una **plantilla de confirmación** con botones a las citas pendientes.

## Cómo funciona

1. El cron de `/api/send-email` (8:00 y 20:00 de Chile) busca citas en estado *pendiente* que ocurren entre 2 y 30 horas más,
   solo de negocios con `confirmacion_wa_activa = true`, y envía la plantilla `confirmacion_cita` desde el número de attempo.
   Cada cita recibe una sola solicitud (tabla `wa_confirmaciones`).
2. El paciente toca **Confirmar** → la cita queda confirmada al instante y recibe un mensaje de agradecimiento.
3. Toca **Reagendar** o **Cancelar**, o escribe con sus palabras → el agente (Claude) conversa: ofrece horas reales
   para reagendar, o propone reagendar una vez antes de cancelar. Los cambios usan la misma lógica de la página
   "gestionar cita" (Google Calendar + email al paciente), y al negocio le llega un email si se cancela.
4. Si escribe al número de attempo sin tener una confirmación reciente (7 días), el mensaje sigue el flujo de siempre (bot de ventas).

Los negocios que conectaron su propio WhatsApp también ganan las herramientas de confirmar/reagendar/cancelar en su bot.
Por seguridad, solo se puede gestionar una cita cuyo teléfono coincide con el número que escribe.

No agrega funciones en `/api` (el plan Hobby sigue en 12): el código compartido está en `lib/whatsapp.js`.

## Puesta en marcha

### 1. Supabase
Ejecutar `supabase/wa_confirmaciones.sql` en el SQL Editor.

### 2. Variables de entorno en Vercel (Settings → Environment Variables → Production)
| Variable | Valor |
|---|---|
| `ATTEMPO_WA_PHONE_ID` | Phone Number ID del número de attempo (WhatsApp Manager → API Setup) |
| `ATTEMPO_WABA_ID` | WhatsApp Business Account ID |
| `ATTEMPO_WA_TOKEN` | Token permanente de un usuario del sistema (Business Settings → System users) con permisos `whatsapp_business_messaging` y `whatsapp_business_management` |
| `WA_TEMPLATE_CONFIRMACION` | Opcional. Nombre de la plantilla (por defecto `confirmacion_cita`) |
| `WA_TEMPLATE_LANG` | Opcional. Idioma de la plantilla (por defecto `es`) |
| `WA_GRAPH_VERSION` | Opcional. Versión de la Graph API (por defecto `v25.0`) |

Ya existentes y necesarias: `META_APP_SECRET`, `META_VERIFY_TOKEN`, `INTERNAL_API_SECRET`, `SESSION_SECRET`, `ANTHROPIC_API_KEY`.
Después de guardarlas, hacer *Redeploy*.

### 3. Plantilla en WhatsApp Manager
- Nombre: `confirmacion_cita` · Categoría: **Utilidad** · Idioma: **Español (es)**
- Cuerpo:
  `Hola {{1}}, te escribimos de {{2}} para confirmar tu cita del {{3}} a las {{4}} con {{5}}. ¿Nos confirmas tu asistencia?`
  (ejemplos: Ana · Clínica Demo · martes, 9 de diciembre · 10:00 · Dra. Soto)
- Botones de respuesta rápida, **en este orden**: `Confirmar`, `Reagendar`, `Cancelar`

### 4. Webhook (app de Meta de attempo, producto WhatsApp)
- URL: `https://app.attempo.cl/api/meta-webhook`
- Verify token: el valor de `META_VERIFY_TOKEN`
- Campo suscrito: `messages`
- Vincular la WABA a la app: `POST https://graph.facebook.com/v25.0/{ATTEMPO_WABA_ID}/subscribed_apps` con el token.

### 5. Activar por negocio
`update clientes_sistema set confirmacion_wa_activa = true where id = '<cliente_id>';`

Prueba manual desde el panel (sesión del negocio): `POST /api/send-email` con
`{ "type": "wa_confirmacion", "cita_id": "<id>" }`.
