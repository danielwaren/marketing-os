declare const Deno: {
  env: { get(name: string): string | undefined };
};

const env = (name: string) =>
  Deno.env.get(name)?.trim() ?? "";

export const SUPABASE_URL = env("SUPABASE_URL");
const KEY = env("SUPABASE_SERVICE_ROLE_KEY");

const headers = {
  apikey: KEY,
  Authorization: `Bearer ${KEY}`,
  "Content-Type": "application/json",
};

export interface Settings {
  workspace_id: string;
  phone: string;
  owner_name: string;
  enabled: boolean;
  ask_at: string;
  story_at: string;
  paused_until: string | null;
  price: number;
  service_hours: string;
  extras: string | null;
  timezone: string;
  last_asked_on: string | null;
  last_inbound_at: string | null;
}

export interface Story {
  id: string;
  workspace_id: string;
  kind: "menu" | "photo";
  starter: string | null;
  main_course: string | null;
  dessert: string | null;
  price: number | null;
  photo_path: string | null;
  publish_at: string | null;
  status:
    | "collecting"
    | "rendering"
    | "ready"
    | "scheduled"
    | "published"
    | "failed"
    | "cancelled";
  render_token: string | null;
  post_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ScheduledPost {
  id: string;
  title: string;
  scheduled_at: string;
}

export class ConflictError extends Error {}

async function rest<T>(
  method: string,
  path: string,
  query: Record<string, string> = {},
  body?: unknown
): Promise<T> {
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/${path}?${new URLSearchParams(query)}`,
    {
      method,
      headers: {
        ...headers,
        Prefer: "return=representation",
      },
      body:
        body === undefined ? undefined : JSON.stringify(body),
    }
  );
  const text = await response.text();

  if (response.status === 409) throw new ConflictError(text);
  if (!response.ok) {
    throw new Error(`${method} ${path}: ${text}`);
  }

  return (text ? JSON.parse(text) : null) as T;
}

export const select = <T>(
  table: string,
  query: Record<string, string>
) => rest<T[]>("GET", table, query);

export const insert = async <T>(
  table: string,
  row: Record<string, unknown>
) => (await rest<T[]>("POST", table, {}, row))[0];

// Devuelve las filas que cumplían el filtro: si no vuelve ninguna, otra
// ejecución se adelantó.
export const update = <T>(
  table: string,
  filter: Record<string, string>,
  changes: Record<string, unknown>
) => rest<T[]>("PATCH", table, filter, changes);

export const isCronSecret = (candidate: string) =>
  rest<boolean>("POST", "rpc/verify_ig_cron_secret", {}, {
    candidate,
  });

async function sign(route: string, body: unknown) {
  const response = await fetch(
    `${SUPABASE_URL}/storage/v1/object/${route}`,
    { method: "POST", headers, body: JSON.stringify(body) }
  );
  const data = (await response.json()) as {
    signedURL?: string;
    url?: string;
  };
  const path = data.signedURL ?? data.url;

  if (!response.ok || !path) {
    throw new Error("No se pudo generar el enlace.");
  }

  return `${SUPABASE_URL}/storage/v1${path}`;
}

export const downloadLink = (path: string) =>
  sign(`sign/media/${path}`, { expiresIn: 3600 });

export const uploadLink = (path: string) =>
  sign(`upload/sign/media/${path}`, {});

export async function saveFile(
  path: string,
  type: string,
  bytes: ArrayBuffer
) {
  const response = await fetch(
    `${SUPABASE_URL}/storage/v1/object/media/${path}`,
    {
      method: "POST",
      headers: { ...headers, "Content-Type": type },
      body: bytes,
    }
  );

  if (!response.ok) throw new Error(await response.text());
}

export async function fileSize(path: string) {
  const response = await fetch(
    `${SUPABASE_URL}/storage/v1/object/media/${path}`,
    { method: "HEAD", headers }
  );

  if (!response.ok) {
    throw new Error("La historia no quedó guardada.");
  }

  return Number(response.headers.get("content-length") ?? 0);
}
