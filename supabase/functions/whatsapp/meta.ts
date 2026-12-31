// API oficial de WhatsApp (Cloud API de Meta).
import { insert, type Settings } from "./db.ts";

declare const Deno: {
  env: { get(name: string): string | undefined };
};

const env = (name: string) =>
  Deno.env.get(name)?.trim() ?? "";

const GRAPH =
  env("WHATSAPP_GRAPH_URL") ||
  "https://graph.facebook.com/v25.0";
export const PHONE_NUMBER_ID = env("WHATSAPP_PHONE_NUMBER_ID");
const TOKEN = env("WHATSAPP_TOKEN");
export const TEMPLATE = "menu_del_dia";

export const configured = () =>
  Boolean(
    PHONE_NUMBER_ID && TOKEN && env("WHATSAPP_APP_SECRET")
  );

// Meta firma cada aviso con la clave secreta de la app: sin esto cualquiera
// podría hacerse pasar por el dueño.
export async function isFromMeta(
  body: string,
  signature: string | null
) {
  const secret = env("WHATSAPP_APP_SECRET");
  const hex = signature?.match(/^sha256=([0-9a-f]{64})$/)?.[1];

  if (!secret || !hex) return false;

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );

  return crypto.subtle.verify(
    "HMAC",
    key,
    Uint8Array.from(hex.match(/../g)!, (byte) =>
      parseInt(byte, 16)
    ),
    encoder.encode(body)
  );
}

async function graph<T>(path: string, body: unknown) {
  const response = await fetch(`${GRAPH}/${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = (await response.json()) as T & {
    error?: { message?: string };
  };

  if (!response.ok) {
    throw new Error(
      `WhatsApp: ${data.error?.message ?? response.status}`
    );
  }

  return data;
}

async function send(
  settings: Settings,
  body: string,
  message: Record<string, unknown>
) {
  const data = await graph<{ messages: { id: string }[] }>(
    `${PHONE_NUMBER_ID}/messages`,
    {
      messaging_product: "whatsapp",
      to: settings.phone,
      ...message,
    }
  );

  // Es solo memoria para entender la respuesta siguiente: si falla, el
  // mensaje igual ya se envió.
  await insert("whatsapp_messages", {
    id: data.messages[0].id,
    workspace_id: settings.workspace_id,
    direction: "out",
    body,
  }).catch((error) => console.error("registro", error));
}

export const sendText = (settings: Settings, text: string) =>
  send(settings, text, {
    type: "text",
    text: { body: text },
  });

export interface Button {
  id: string;
  title: string;
}

export const sendPreview = (
  settings: Settings,
  imageUrl: string,
  text: string,
  buttons: Button[]
) =>
  send(settings, text, {
    type: "interactive",
    interactive: {
      type: "button",
      header: { type: "image", image: { link: imageUrl } },
      body: { text },
      action: {
        buttons: buttons.map((reply) => ({
          type: "reply",
          reply,
        })),
      },
    },
  });

// Pasadas 24 horas sin que el dueño escriba, WhatsApp solo deja empezar la
// conversación con un mensaje aprobado antes (y lo cobra).
export const isWindowOpen = (settings: Settings) =>
  Boolean(settings.last_inbound_at) &&
  Date.now() -
    new Date(settings.last_inbound_at!).getTime() <
    (24 * 60 - 2) * 60 * 1000;

export async function askMenu(settings: Settings) {
  const text = `${settings.owner_name}, ¿cuál es el menú de hoy?`;

  if (isWindowOpen(settings)) {
    await sendText(settings, text);
    return;
  }

  await send(settings, text, {
    type: "template",
    template: { name: TEMPLATE, language: { code: "es" } },
  });
}

export const createTemplate = (
  accountId: string,
  ownerName: string
) =>
  graph(`${accountId}/message_templates`, {
    name: TEMPLATE,
    language: "es",
    category: "UTILITY",
    components: [
      {
        type: "BODY",
        text: `${ownerName}, ¿cuál es el menú de hoy? Responde con la entrada, el fondo y el postre para preparar la historia.`,
      },
    ],
  });

export const PHOTO_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
};

export async function downloadPhoto(mediaId: string) {
  const auth = { Authorization: `Bearer ${TOKEN}` };
  const info = await fetch(
    `${GRAPH}/${encodeURIComponent(mediaId)}`,
    { headers: auth }
  );
  const { url } = (await info.json()) as { url?: string };

  if (!info.ok || !url) {
    throw new Error("WhatsApp no entregó la foto.");
  }

  const file = await fetch(url, { headers: auth });

  if (!file.ok) {
    throw new Error("WhatsApp no entregó la foto.");
  }

  return file.arrayBuffer();
}
