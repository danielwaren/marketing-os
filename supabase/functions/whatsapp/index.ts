// Chat de WhatsApp para manejar marketing-OS. Atiende tres llamadas:
// - Meta, con los mensajes del dueño (firmados).
// - El cron, para preguntar el menú y avisar cómo salió cada historia.
// - /api/historia, para saber qué historia armar (clave de un uso).
import {
  getRenderJob,
  handleMessage,
  messageText,
  runTick,
  type IncomingMessage,
} from "./conversation.ts";
import {
  ConflictError,
  insert,
  isCronSecret,
  select,
  update,
  type Settings,
} from "./db.ts";
import {
  configured,
  createTemplate,
  isFromMeta,
  PHONE_NUMBER_ID,
  sendText,
} from "./meta.ts";

declare const Deno: {
  serve(
    handler: (
      request: Request
    ) => Response | Promise<Response>
  ): void;
};
declare const EdgeRuntime:
  | { waitUntil(promise: Promise<unknown>): void }
  | undefined;

// No es secreta: solo confirma la dirección al conectarla en Meta. Los
// mensajes se validan con la firma.
const VERIFY_TOKEN = "marketing-os";
const UUID = /^[0-9a-f-]{36}$/;

const reply = (body: unknown, status = 200) =>
  Response.json(body, { status });

interface WebhookBody {
  entry?: {
    changes?: {
      value?: {
        metadata?: { phone_number_id?: string };
        messages?: IncomingMessage[];
        statuses?: {
          status: string;
          errors?: unknown;
        }[];
      };
    }[];
  }[];
}

async function receive(message: IncomingMessage) {
  const [settings] = await select<Settings>(
    "whatsapp_settings",
    { phone: `eq.${message.from}`, enabled: "is.true" }
  );

  // Solo obedece al número del dueño. A los demás no les responde.
  if (!settings) return;

  try {
    // Meta repite los avisos: el id del mensaje evita atenderlo dos veces.
    await insert("whatsapp_messages", {
      id: message.id,
      workspace_id: settings.workspace_id,
      direction: "in",
      body:
        messageText(message) ||
        (message.image ? "(foto)" : `(${message.type})`),
    });
  } catch (error) {
    if (error instanceof ConflictError) return;
    throw error;
  }

  const now = new Date().toISOString();

  await update(
    "whatsapp_settings",
    { workspace_id: `eq.${settings.workspace_id}` },
    { last_inbound_at: now }
  );

  try {
    await handleMessage(
      { ...settings, last_inbound_at: now },
      message
    );
  } catch (error) {
    console.error("mensaje", error);
    await sendText(
      settings,
      "Algo falló y no pude hacerlo. Prueba de nuevo en un momento o hazlo desde marketing-OS."
    );
  }
}

async function handleWebhook(body: string) {
  const { entry = [] } = JSON.parse(body) as WebhookBody;

  for (const { value } of entry.flatMap(
    ({ changes = [] }) => changes
  )) {
    if (value?.metadata?.phone_number_id !== PHONE_NUMBER_ID) {
      continue;
    }

    for (const status of value.statuses ?? []) {
      if (status.status === "failed") {
        console.error("no entregado", status.errors);
      }
    }

    for (const message of value.messages ?? []) {
      await receive(message);
    }
  }
}

Deno.serve(async (request) => {
  if (request.method === "GET") {
    const { searchParams } = new URL(request.url);

    return searchParams.get("hub.verify_token") ===
      VERIFY_TOKEN
      ? new Response(searchParams.get("hub.challenge") ?? "", {
          headers: { "Content-Type": "text/plain" },
        })
      : reply({ error: "No autorizado." }, 403);
  }

  if (request.method !== "POST") {
    return reply({ error: "Método no permitido." }, 405);
  }

  const body = await request.text();
  const token = request.headers.get("x-render-token");

  if (token) {
    const { id } = JSON.parse(body) as { id?: string };
    const job =
      UUID.test(token) && UUID.test(id ?? "")
        ? await getRenderJob(id!, token)
        : null;

    return job
      ? reply(job)
      : reply({ error: "Pedido no encontrado." }, 404);
  }

  if (!configured()) {
    return reply({ error: "WhatsApp no está conectado." }, 503);
  }

  const cronSecret = request.headers.get("x-cron-secret");

  if (cronSecret) {
    if (!(await isCronSecret(cronSecret))) {
      return reply({ error: "No autorizado." }, 401);
    }

    // Una sola vez, al conectar: crea el mensaje que Meta debe aprobar.
    const { template } = JSON.parse(body || "{}") as {
      template?: { accountId: string; ownerName: string };
    };

    return reply(
      template
        ? await createTemplate(
            template.accountId,
            template.ownerName
          )
        : { done: await runTick() }
    );
  }

  if (
    !(await isFromMeta(
      body,
      request.headers.get("x-hub-signature-256")
    ))
  ) {
    return reply({ error: "No autorizado." }, 401);
  }

  // Meta espera la respuesta en segundos y armar la historia tarda más.
  const work = handleWebhook(body).catch((error) =>
    console.error("webhook", error)
  );

  if (typeof EdgeRuntime === "undefined") {
    await work;
  } else {
    EdgeRuntime.waitUntil(work);
  }

  return reply({ ok: true });
});
