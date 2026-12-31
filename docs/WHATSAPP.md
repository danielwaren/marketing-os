# Chat de WhatsApp

El dueño maneja las historias de Instagram desde un chat de WhatsApp. A la hora
configurada (12:00) el chat le pregunta el menú, le muestra la historia armada
y la programa solo cuando él dice que sí.

## Piezas

| Pieza | Dónde | Qué hace |
| --- | --- | --- |
| Función `whatsapp` | `supabase/functions/whatsapp` | Recibe los mensajes de Meta, responde, programa en `posts` |
| `/api/historia` | `api/historia.ts` (Vercel) | Arma la imagen y el video de 15 s con música lofi |
| Tablas `whatsapp_*` | `supabase/migrations/20261231160000_whatsapp_chat.sql` | Número autorizado, mensajes leídos, historia en preparación |
| Cron `whatsapp-tick` | `supabase/whatsapp-cron.sql` | Pregunta el menú y avisa cómo salió cada historia |

Publicar sigue a cargo de `publish-scheduled`. El chat solo deja filas en
`posts`, igual que la app.

## Seguridad

- Solo se atienden mensajes firmados por Meta y del número en
  `whatsapp_settings.phone`. Al resto no se le responde.
- El modelo de Claude solo traduce el mensaje a una orden de una lista cerrada.
  Las respuestas son textos fijos.
- `/api/historia` no acepta datos: usa una clave de un uso para pedirle a la
  función qué armar.

## Activarlo

1. En developers.facebook.com, crear una app con el caso de uso de WhatsApp.
   Trae un número de prueba gratis (dura 90 días, hasta 5 destinatarios).
   Agregar el teléfono del dueño como destinatario.
2. En Configuración del negocio, crear un usuario del sistema con acceso a la
   app y a la cuenta de WhatsApp, y generar una clave permanente con los permisos
   `whatsapp_business_messaging` y `whatsapp_business_management`.
3. Guardar en Supabase (Edge Functions, Secrets): `WHATSAPP_TOKEN`,
   `WHATSAPP_APP_SECRET` y `WHATSAPP_PHONE_NUMBER_ID`. `ANTHROPIC_API_KEY` ya
   existe.
4. Aplicar la migración, instalar la función `whatsapp` y publicar la app en
   Vercel.
5. En la app de Meta, WhatsApp, Configuración: dirección
   `https://zncvpjmhaiaaoxdsrhxa.supabase.co/functions/v1/whatsapp`, token de
   verificación `marketing-os`, y suscribir el campo `messages`.
6. Insertar la fila del dueño en `whatsapp_settings` con `enabled = true`. El
   teléfono va con código de país y sin signos. No guardarlo en este
   repositorio, que es público.
7. Crear el mensaje de las 12:00 (Meta lo revisa): llamar a la función con
   `x-cron-secret` y `{"template":{"accountId":"…","ownerName":"…"}}`.
8. Correr `supabase/whatsapp-cron.sql`.

## Costos

Meta regala 1.000 respuestas al mes por número. Si pasaron más de 24 horas desde
el último mensaje del dueño, la pregunta de las 12:00 sale como mensaje aprobado
y se cobra (cerca de US$ 0,02 en Chile, tarifa de octubre de 2026).
