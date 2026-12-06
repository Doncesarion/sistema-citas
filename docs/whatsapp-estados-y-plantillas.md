# WhatsApp en la bandeja: vistos (ticks) y plantillas

## Qué hace

- Cada mensaje que envías desde **Mensajes → Conversaciones** por WhatsApp guarda el id que devuelve Meta.
  Después Meta avisa por el webhook cómo va ese mensaje, y el panel lo muestra como en WhatsApp:
  - 🕓 enviando
  - ✓ gris: enviado (salió de attempo y Meta lo aceptó)
  - ✓✓ gris: entregado en el teléfono del contacto
  - ✓✓ azul: leído (si el contacto tiene activadas las confirmaciones de lectura; si las tiene apagadas, se queda en ✓✓ gris)
  - **!** rojo: no le llegó, con el motivo debajo del mensaje
- Arriba del cuadro de texto aparece hasta cuándo puedes escribir libremente (ventana de 24 h).
- Si la ventana está cerrada, el panel no manda el texto (WhatsApp no lo entregaría) y te ofrece **Enviar plantilla**.

Los mensajes enviados antes de este cambio no tienen ticks: no se guardaba esa información.
Los mensajes del bot tampoco (por ahora solo los que escribes tú).

## Por qué un mensaje "enviado" no llega

WhatsApp Cloud API acepta el mensaje en el momento (por eso antes no salía ningún error), y unos segundos
después lo marca como fallido si pasaron más de 24 h desde el último mensaje del contacto, o si el contacto
nunca te escribió (error 131047). Para iniciar una conversación o retomarla pasado ese plazo hay que usar
una **plantilla aprobada por Meta**. Cuando el contacto responda, se abren otras 24 h para escribir normal.

## Pasos para activarlo (una vez)

1. Supabase → SQL Editor → ejecutar `supabase/mensajes_estado_wa.sql`.
   (Si se hace el merge antes, los mensajes se siguen guardando igual, solo que sin ticks.)
2. Nada más en Meta: los estados llegan por el mismo campo `messages` del webhook que ya está suscrito.
3. Opcional: variable `WA_GRAPH_VERSION` en Vercel (por defecto `v25.0`).

## Cómo crear la plantilla de presentación

1. Entra a [WhatsApp Manager → Plantillas de mensajes](https://business.facebook.com/wa/manage/message-templates/)
   con la cuenta del número que usas en attempo.
2. **Crear plantilla** → categoría **Marketing** → tipo **Predeterminado (Default)**.
   (Para avisos de citas usa **Utilidad**; Meta reclasifica a Marketing si el texto promociona algo.)
3. Nombre en minúsculas y con guiones bajos, por ejemplo `presentacion_attempo`. Idioma: **Español (es)**
   o **Español (CHL) (es_CL)**; el panel usa el que elijas.
4. Cuerpo con variables numeradas `{{1}}`, `{{2}}`. El texto no puede empezar ni terminar con una variable,
   y Meta pide un valor de ejemplo para cada una. Ejemplo:

   > Hola {{1}}, soy César de attempo 👋 Te escribo porque ayudamos a centros como el tuyo a llenar la agenda con
   > reservas online y recordatorios automáticos por WhatsApp. ¿Te puedo mostrar en 10 minutos cómo funciona?

   Ejemplo de `{{1}}`: `Gerardo`.
5. Opcional: un botón de respuesta rápida ("Sí, cuéntame" / "Ahora no"). Si el contacto toca el botón, eso
   cuenta como respuesta y se abren las 24 h para escribirle normal.
6. Enviar a revisión. Meta suele aprobar en minutos (a veces hasta 24 h).
7. En el panel: abre la conversación → **Enviar plantilla** → elige la plantilla → completa las variables
   (la `{{1}}` se rellena con el nombre del contacto) → **Enviar plantilla**.

Desde el panel se pueden enviar plantillas con variables numeradas en el cuerpo, encabezado de texto fijo y
botones de respuesta rápida. Las que tienen imagen/video/documento en el encabezado, variables con nombre
(`{{nombre}}`) o botones con URL variable aparecen deshabilitadas.

Ojo: las plantillas de Marketing tienen costo por mensaje en Meta y Meta puede no entregarlas si el contacto
ya recibió muchas de marketing (error 131049); el panel muestra ese motivo si pasa.

## Por retomar (seguimiento de prospectos)

En **Mensajes → Conversaciones** hay un filtro nuevo, **Por retomar**, con un contador rojo. Muestra las
conversaciones de los últimos 45 días a las que conviene volver, ordenadas por urgencia:

| Motivo | Cuándo aparece |
| --- | --- |
| Te escribió y no le respondiste | El último mensaje es del contacto y pasaron más de 30 min |
| Tu mensaje no le llegó | Tu último mensaje de WhatsApp quedó como fallido |
| Leyó y no respondió | Tu último mensaje está leído hace más de 24 h |
| Le llegó, aún no lo lee | Tu último mensaje está entregado hace más de 24 h |
| Conversación se enfrió | El último mensaje fue tuyo o del bot hace más de 24 h (mensajes sin ticks, como los del bot) |

No aparecen las conversaciones cerradas ni los leads que ya marcaste como agendados o perdidos.

El botón **Retomar** abre la conversación y:
- si pasaron las 24 h, abre directo **Enviar plantilla** (usa la de seguimiento de abajo);
- si todavía puedes escribir libremente, deja un texto de seguimiento listo en el cuadro para que lo edites.

Cuando le escribes, la conversación sale de la lista.

### Plantilla de seguimiento sugerida

Créala igual que la de presentación (Marketing, Español), con nombre `seguimiento_attempo`:

> Hola {{1}}, te escribo de nuevo por lo de attempo 🙂 ¿Alcanzaste a verlo? Si te sirve, te muestro en
> 10 minutos cómo quedaría tu agenda online con recordatorios automáticos. ¿Qué día te acomoda?

Botones de respuesta rápida: **"Sí, agendemos"** y **"Más adelante"**. Si el contacto toca cualquiera, se
abren otras 24 h para que le escribas normal (y verás su respuesta en la bandeja).

Consejo: no mandes más de una plantilla de seguimiento por semana al mismo contacto. Meta baja la calidad
del número si muchos bloquean o reportan, y entonces limita los envíos.
