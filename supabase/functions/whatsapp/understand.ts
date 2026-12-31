// Convierte lo que escribe el dueño en una orden concreta. El modelo solo
// interpreta: nunca redacta respuestas ni ejecuta nada por su cuenta.
import {
  insert,
  type ScheduledPost,
  type Settings,
  type Story,
} from "./db.ts";
import { localNow } from "./time.ts";

declare const Deno: {
  env: { get(name: string): string | undefined };
};

const MODEL = "claude-haiku-5-5";

const ACTIONS = [
  "menu",
  "confirmar",
  "publicar_ahora",
  "cambiar_hora",
  "descartar",
  "historia_foto",
  "ver_programadas",
  "quitar_programada",
  "mover_programada",
  "sin_menu",
  "pausar",
  "reanudar",
  "otro",
] as const;

export interface Order {
  accion: (typeof ACTIONS)[number];
  entrada: string | null;
  fondo: string | null;
  postre: string | null;
  precio: number | null;
  fecha: string | null;
  hora: string | null;
  numero: number | null;
}

const nullable = (type: string, description: string) => ({
  type: [type, "null"],
  description,
});

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "accion",
    "entrada",
    "fondo",
    "postre",
    "precio",
    "fecha",
    "hora",
    "numero",
  ],
  properties: {
    accion: { type: "string", enum: ACTIONS },
    entrada: nullable(
      "string",
      "Entrada del menú. Cadena vacía si dice que hoy no hay entrada; null si no la menciona."
    ),
    fondo: nullable(
      "string",
      "Plato de fondo, con su acompañamiento. null si no lo menciona."
    ),
    postre: nullable(
      "string",
      "Postre. Cadena vacía si dice que hoy no hay postre; null si no lo menciona."
    ),
    precio: nullable(
      "integer",
      "Precio en pesos chilenos, solo si lo dice. '12 lucas' es 12000."
    ),
    fecha: nullable("string", "AAAA-MM-DD, solo si dice un día."),
    hora: nullable(
      "string",
      "HH:MM en 24 horas, solo si dice una hora."
    ),
    numero: nullable(
      "integer",
      "Número de la lista de programadas a la que se refiere."
    ),
  },
};

const INSTRUCTIONS = `Interpretas los mensajes de WhatsApp del dueño de un hostal con restaurante en Chile. Él maneja por este chat las historias de Instagram del negocio. Devuelve la orden que contiene su último mensaje.

Acciones:
- menu: da el menú del día o corrige algo del que se está armando (un plato o el precio). Si además dice a qué hora quiere la historia, llena hora.
- confirmar: aprueba la historia lista ("sí", "dale", "ok", "perfecto") o pide intentarlo de nuevo. Si además dice una hora, llena hora.
- publicar_ahora: la quiere publicada de inmediato.
- cambiar_hora: solo dice o cambia la hora o el día de la historia que se está armando.
- descartar: ya no quiere la historia que se está armando.
- historia_foto: pide publicar como historia la foto que manda, tal cual, sin menú.
- ver_programadas: pregunta qué hay programado.
- quitar_programada: quiere sacar una historia de la lista de programadas. Llena numero.
- mover_programada: quiere cambiar el día o la hora de una de la lista de programadas. Llena numero, hora y fecha.
- sin_menu: hoy no hay menú o está cerrado.
- pausar: no quiere que le pregunten por unos días. En fecha va el día en que se le vuelve a preguntar: "hasta el lunes" es ese lunes; "esta semana no" es el lunes siguiente.
- reanudar: quiere que le vuelvan a preguntar cada día.
- otro: cualquier otra cosa, o si no queda claro cuál programada es.

Reglas:
- Escribe los platos con su ortografía correcta y mayúscula inicial, sin agregar ni quitar ingredientes.
- No inventes datos: lo que no dice va en null.
- Las horas sin "am" ni "pm" son las más lógicas para un restaurante: "a la una" es 13:00, "a las 6" es 18:00.
- La historia que se está armando y la lista de programadas son cosas distintas.`;

const clean = (value: string | null) =>
  value === null
    ? null
    : value.replace(/\s+/g, " ").trim().slice(0, 90);

const matches = (value: string | null, pattern: RegExp) =>
  value !== null && pattern.test(value) ? value : null;

export async function understand(
  settings: Settings,
  text: string,
  context: {
    hasPhoto: boolean;
    open: Story | null;
    scheduled: ScheduledPost[];
    history: { direction: string; body: string }[];
  }
): Promise<Order> {
  const { timezone } = settings;
  const now = localNow(timezone);
  const weekday = new Intl.DateTimeFormat("es-CL", {
    weekday: "long",
    timeZone: timezone,
  }).format(new Date());
  const local = (moment: string) => {
    const { date, time } = localNow(
      timezone,
      new Date(moment)
    );

    return `${date} ${time}`;
  };
  const { open } = context;
  const situation = {
    ahora: `${weekday} ${now.date} ${now.time}`,
    historia_armandose: open && {
      tipo: open.kind === "menu" ? "menú del día" : "foto",
      entrada: open.starter,
      fondo: open.main_course,
      postre: open.dessert,
      sale: open.publish_at && local(open.publish_at),
      lista_para_aprobar: open.status === "ready",
    },
    programadas: context.scheduled.map((post, index) => ({
      numero: index + 1,
      titulo: post.title,
      sale: local(post.scheduled_at),
    })),
    mensajes_anteriores: context.history.map(
      ({ direction, body }) =>
        `${direction === "in" ? "Dueño" : "Tú"}: ${body}`
    ),
    ultimo_mensaje: text,
    trae_foto: context.hasPhoto,
  };

  const response = await fetch(
    `${
      Deno.env.get("ANTHROPIC_BASE_URL") ??
      "https://api.anthropic.com"
    }/v1/messages`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key":
          Deno.env.get("ANTHROPIC_API_KEY")?.trim() ?? "",
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 4000,
        system: INSTRUCTIONS,
        output_config: {
          effort: "low",
          format: { type: "json_schema", schema: SCHEMA },
        },
        messages: [
          {
            role: "user",
            content: JSON.stringify(situation, null, 1),
          },
        ],
      }),
      signal: AbortSignal.timeout(30_000),
    }
  );

  if (!response.ok) {
    throw new Error(
      `Claude ${response.status}: ${await response.text()}`
    );
  }

  const data = (await response.json()) as {
    stop_reason: string;
    content: { type: string; text?: string }[];
    usage: { input_tokens: number; output_tokens: number };
  };

  await insert("ai_usage_log", {
    workspace_id: settings.workspace_id,
    provider: "claude",
    input_tokens: data.usage.input_tokens,
    output_tokens: data.usage.output_tokens,
  }).catch((error) => console.error("uso", error));

  if (data.stop_reason !== "end_turn") {
    throw new Error(`Claude se detuvo: ${data.stop_reason}`);
  }

  const order = JSON.parse(
    data.content.find(({ type }) => type === "text")?.text ??
      ""
  ) as Order;

  if (!ACTIONS.includes(order.accion)) {
    throw new Error("Orden desconocida.");
  }

  return {
    ...order,
    entrada: clean(order.entrada),
    fondo: clean(order.fondo),
    postre: clean(order.postre),
    precio:
      order.precio !== null &&
      order.precio > 0 &&
      order.precio < 1_000_000
        ? order.precio
        : null,
    fecha: matches(order.fecha, /^20\d\d-[01]\d-[0-3]\d$/),
    hora: matches(order.hora, /^([01]\d|2[0-3]):[0-5]\d$/),
  };
}
