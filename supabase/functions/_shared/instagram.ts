declare const Deno: {
  env: {
    get(name: string): string | undefined;
  };
};

const GRAPH_BASE =
  "https://graph.instagram.com/v21.0";

export const SUPABASE_URL =
  Deno.env.get("SUPABASE_URL") ?? "";
export const SERVICE_ROLE_KEY =
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

export function restHeaders(
  extra: Record<string, string> = {}
) {
  return {
    apikey: SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

export interface InstagramConnection {
  ig_user_id: string;
  access_token: string;
}

export async function getConnection(
  workspaceId: string
): Promise<InstagramConnection | null> {
  const url = new URL(
    `${SUPABASE_URL}/rest/v1/instagram_connections`
  );

  url.searchParams.set(
    "workspace_id",
    `eq.${workspaceId}`
  );
  url.searchParams.set(
    "select",
    "ig_user_id,access_token"
  );

  const response = await fetch(url, {
    headers: restHeaders(),
  });
  const rows =
    await response.json() as InstagramConnection[];

  return rows[0] ?? null;
}

export async function createSignedImageUrl(
  filePath: string
) {
  const response = await fetch(
    `${SUPABASE_URL}/storage/v1/object/sign/media/${filePath}`,
    {
      method: "POST",
      headers: restHeaders(),
      body: JSON.stringify({ expiresIn: 3600 }),
    }
  );
  const data =
    await response.json() as { signedURL?: string };

  if (!response.ok || !data.signedURL) {
    throw new Error(
      "No fue posible generar el enlace del archivo."
    );
  }

  return `${SUPABASE_URL}/storage/v1${data.signedURL}`;
}

interface GraphIdResponse {
  id?: string;
  error?: { message?: string };
}

async function graphPost(
  path: string,
  params: Record<string, string>
) {
  const response = await fetch(
    `${GRAPH_BASE}/${path}`,
    {
      method: "POST",
      body: new URLSearchParams(params),
    }
  );
  const data =
    await response.json() as GraphIdResponse;

  if (!response.ok || !data.id) {
    throw new Error(
      data.error?.message ||
        "Instagram rechazó la solicitud."
    );
  }

  return data.id;
}

// Instagram pudo haber publicado aunque la respuesta no llegara: reintentar
// arriesga una publicación doble, así que alguien debe revisar la cuenta.
export class UnconfirmedPublishError extends Error {}

export const UNCONFIRMED_MESSAGE =
  "No se pudo confirmar si salió en Instagram. Revisa la cuenta antes de volver a programarla.";

async function publishContainer(
  igUserId: string,
  containerId: string,
  accessToken: string
) {
  let response: Response;
  let data: GraphIdResponse;

  try {
    response = await fetch(
      `${GRAPH_BASE}/${igUserId}/media_publish`,
      {
        method: "POST",
        body: new URLSearchParams({
          creation_id: containerId,
          access_token: accessToken,
        }),
      }
    );
    data = await response.json() as GraphIdResponse;
  } catch {
    throw new UnconfirmedPublishError(
      UNCONFIRMED_MESSAGE
    );
  }

  if (response.ok && data.id) {
    return data.id;
  }

  if (response.ok || response.status >= 500) {
    throw new UnconfirmedPublishError(
      UNCONFIRMED_MESSAGE
    );
  }

  throw new Error(
    data.error?.message ||
      "Instagram rechazó la solicitud."
  );
}

async function waitForContainerReady(
  containerId: string,
  accessToken: string,
  maxAttempts = 10
) {
  for (
    let attempt = 0;
    attempt < maxAttempts;
    attempt++
  ) {
    const url = new URL(
      `${GRAPH_BASE}/${containerId}`
    );

    url.searchParams.set("fields", "status_code");
    url.searchParams.set(
      "access_token",
      accessToken
    );

    const response = await fetch(url);
    const data =
      await response.json() as {
        status_code?: string;
      };

    if (data.status_code === "FINISHED") {
      return;
    }

    if (
      data.status_code === "ERROR" ||
      data.status_code === "EXPIRED"
    ) {
      throw new Error(
        "Instagram no pudo procesar el archivo."
      );
    }

    await new Promise((resolve) =>
      setTimeout(resolve, 2000)
    );
  }

  throw new Error(
    "El archivo tardó demasiado en procesarse en Instagram."
  );
}

export interface AccountProfile {
  username: string | null;
  followersCount: number | null;
  mediaCount: number | null;
  profilePictureUrl: string | null;
}

export async function fetchAccountProfile(
  igUserId: string,
  accessToken: string
): Promise<AccountProfile> {
  const url = new URL(`${GRAPH_BASE}/${igUserId}`);

  url.searchParams.set(
    "fields",
    "username,followers_count,media_count,profile_picture_url"
  );
  url.searchParams.set("access_token", accessToken);

  const response = await fetch(url);
  const data = await response.json() as {
    username?: string;
    followers_count?: number;
    media_count?: number;
    profile_picture_url?: string;
  };

  if (!response.ok) {
    throw new Error(
      "Instagram no devolvió los datos del perfil."
    );
  }

  return {
    username: data.username ?? null,
    followersCount: data.followers_count ?? null,
    mediaCount: data.media_count ?? null,
    profilePictureUrl: data.profile_picture_url ?? null,
  };
}

// Suma agregada de una métrica de cuenta durante un rango de días.
// Devuelve null si Instagram no entrega el dato para no romper el panel.
export async function fetchTotalValueMetric(options: {
  igUserId: string;
  accessToken: string;
  metric: string;
  sinceUnix: number;
  untilUnix: number;
}): Promise<number | null> {
  const url = new URL(
    `${GRAPH_BASE}/${options.igUserId}/insights`
  );

  url.searchParams.set("metric", options.metric);
  url.searchParams.set("period", "day");
  url.searchParams.set("metric_type", "total_value");
  url.searchParams.set(
    "since",
    String(options.sinceUnix)
  );
  url.searchParams.set(
    "until",
    String(options.untilUnix)
  );
  url.searchParams.set(
    "access_token",
    options.accessToken
  );

  try {
    const response = await fetch(url);

    if (!response.ok) {
      return null;
    }

    const data = await response.json() as {
      data?: Array<{
        total_value?: { value?: number };
        values?: Array<{ value?: number }>;
      }>;
    };

    const entry = data.data?.[0];

    if (typeof entry?.total_value?.value === "number") {
      return entry.total_value.value;
    }

    if (Array.isArray(entry?.values)) {
      return entry.values.reduce(
        (sum, item) => sum + (item.value ?? 0),
        0
      );
    }

    return null;
  } catch {
    return null;
  }
}

export interface ReachByFollowType {
  follower: number | null;
  nonFollower: number | null;
  unknown: number | null;
}

// Desglosa el alcance según si la cuenta que vio el contenido sigue
// o no al negocio. Devuelve null por categoría si Instagram no la reporta.
export async function fetchReachByFollowType(options: {
  igUserId: string;
  accessToken: string;
  sinceUnix: number;
  untilUnix: number;
}): Promise<ReachByFollowType> {
  const url = new URL(
    `${GRAPH_BASE}/${options.igUserId}/insights`
  );

  url.searchParams.set("metric", "reach");
  url.searchParams.set("period", "day");
  url.searchParams.set("metric_type", "total_value");
  url.searchParams.set("breakdown", "follow_type");
  url.searchParams.set(
    "since",
    String(options.sinceUnix)
  );
  url.searchParams.set(
    "until",
    String(options.untilUnix)
  );
  url.searchParams.set(
    "access_token",
    options.accessToken
  );

  const empty: ReachByFollowType = {
    follower: null,
    nonFollower: null,
    unknown: null,
  };

  try {
    const response = await fetch(url);

    if (!response.ok) {
      return empty;
    }

    const data = await response.json() as {
      data?: Array<{
        total_value?: {
          breakdowns?: Array<{
            results?: Array<{
              dimension_values?: string[];
              value?: number;
            }>;
          }>;
        };
      }>;
    };

    const results =
      data.data?.[0]?.total_value?.breakdowns?.[0]
        ?.results ?? [];

    const byDimension = new Map(
      results.map((result) => [
        result.dimension_values?.[0],
        result.value ?? null,
      ])
    );

    return {
      follower: byDimension.get("FOLLOWER") ?? null,
      nonFollower:
        byDimension.get("NON_FOLLOWER") ?? null,
      unknown: byDimension.get("UNKNOWN") ?? null,
    };
  } catch {
    return empty;
  }
}

export async function fetchPermalink(
  mediaId: string,
  accessToken: string
) {
  const url = new URL(`${GRAPH_BASE}/${mediaId}`);

  url.searchParams.set("fields", "permalink");
  url.searchParams.set(
    "access_token",
    accessToken
  );

  const response = await fetch(url);
  const data =
    await response.json() as { permalink?: string };

  return data.permalink ?? null;
}

export type InstagramMediaType = "feed" | "stories";

const VIDEO_EXTENSIONS = /\.(mp4|mov|m4v)$/i;

export function isVideoPath(filePath: string) {
  return VIDEO_EXTENSIONS.test(filePath);
}

// Publica un video como historia. Instagram tarda más en procesar
// videos que fotos, por eso espera hasta 100 segundos.
export async function publishVideoStory(options: {
  igUserId: string;
  accessToken: string;
  videoUrl: string;
}) {
  const containerId = await graphPost(
    `${options.igUserId}/media`,
    {
      media_type: "STORIES",
      video_url: options.videoUrl,
      access_token: options.accessToken,
    }
  );

  await waitForContainerReady(
    containerId,
    options.accessToken,
    50
  );

  return publishContainer(
    options.igUserId,
    containerId,
    options.accessToken
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

// El token de Instagram dura unos 60 días y solo se puede renovar
// mientras sigue vigente. Se renueva cuando le quedan menos de 30.
export async function refreshExpiringTokens() {
  const now = Date.now();
  const url = new URL(
    `${SUPABASE_URL}/rest/v1/instagram_connections`
  );

  url.searchParams.set(
    "select",
    "workspace_id,access_token"
  );
  url.searchParams.append(
    "token_expires_at",
    `gt.${new Date(now).toISOString()}`
  );
  url.searchParams.append(
    "token_expires_at",
    `lt.${new Date(now + 30 * DAY_MS).toISOString()}`
  );

  const response = await fetch(url, {
    headers: restHeaders(),
  });

  if (!response.ok) {
    return { refreshed: 0, failed: 1 };
  }

  const rows = await response.json() as Array<{
    workspace_id: string;
    access_token: string;
  }>;

  let refreshed = 0;
  let failed = 0;

  for (const row of rows) {
    try {
      const refreshUrl = new URL(
        "https://graph.instagram.com/refresh_access_token"
      );

      refreshUrl.searchParams.set(
        "grant_type",
        "ig_refresh_token"
      );
      refreshUrl.searchParams.set(
        "access_token",
        row.access_token
      );

      const refreshResponse = await fetch(refreshUrl);
      const data = await refreshResponse.json() as {
        access_token?: string;
        expires_in?: number;
      };

      if (
        !refreshResponse.ok ||
        !data.access_token ||
        !data.expires_in
      ) {
        failed++;
        continue;
      }

      const updateUrl = new URL(
        `${SUPABASE_URL}/rest/v1/instagram_connections`
      );

      updateUrl.searchParams.set(
        "workspace_id",
        `eq.${row.workspace_id}`
      );
      // Si la cuenta se reconectó mientras tanto, no pisa el token nuevo.
      updateUrl.searchParams.set(
        "access_token",
        `eq.${row.access_token}`
      );

      const updateResponse = await fetch(updateUrl, {
        method: "PATCH",
        headers: restHeaders({
          Prefer: "return=minimal",
        }),
        body: JSON.stringify({
          access_token: data.access_token,
          token_expires_at: new Date(
            Date.now() + data.expires_in * 1000
          ).toISOString(),
          updated_at: new Date().toISOString(),
        }),
      });

      if (updateResponse.ok) {
        refreshed++;
      } else {
        failed++;
      }
    } catch {
      failed++;
    }
  }

  return { refreshed, failed };
}

export async function publishImagePost(options: {
  igUserId: string;
  accessToken: string;
  imageUrl: string;
  caption: string;
  mediaType?: InstagramMediaType;
}) {
  const isStory = options.mediaType === "stories";
  const containerParams: Record<string, string> = {
    image_url: options.imageUrl,
    access_token: options.accessToken,
  };

  if (isStory) {
    containerParams.media_type = "STORIES";
  } else {
    containerParams.caption = options.caption;
  }

  const containerId = await graphPost(
    `${options.igUserId}/media`,
    containerParams
  );

  await waitForContainerReady(
    containerId,
    options.accessToken
  );

  return publishContainer(
    options.igUserId,
    containerId,
    options.accessToken
  );
}

export async function publishCarousel(options: {
  igUserId: string;
  accessToken: string;
  imageUrls: string[];
  caption: string;
}) {
  const childIds: string[] = [];

  for (const imageUrl of options.imageUrls) {
    const childId = await graphPost(
      `${options.igUserId}/media`,
      {
        image_url: imageUrl,
        is_carousel_item: "true",
        access_token: options.accessToken,
      }
    );

    childIds.push(childId);
  }

  const parentId = await graphPost(
    `${options.igUserId}/media`,
    {
      media_type: "CAROUSEL",
      children: childIds.join(","),
      caption: options.caption,
      access_token: options.accessToken,
    }
  );

  await waitForContainerReady(
    parentId,
    options.accessToken
  );

  return publishContainer(
    options.igUserId,
    parentId,
    options.accessToken
  );
}

// Minutos durante los que un intento en curso bloquea a los demás.
export const RETRY_MINUTES = 10;

// Cambia el post solo si cumple los filtros. Devuelve false si no había
// ninguno que cambiar.
export async function patchPost(
  postId: string,
  changes: Record<string, unknown>,
  filters: Record<string, string> = {}
) {
  const url = new URL(
    `${SUPABASE_URL}/rest/v1/posts`
  );

  url.searchParams.set("id", `eq.${postId}`);
  url.searchParams.set("select", "id");

  for (const [key, value] of Object.entries(filters)) {
    url.searchParams.set(key, value);
  }

  const response = await fetch(url, {
    method: "PATCH",
    headers: restHeaders({
      Prefer: "return=representation",
    }),
    body: JSON.stringify({
      ...changes,
      updated_at: new Date().toISOString(),
    }),
  });

  if (!response.ok) {
    throw new Error(
      "No fue posible actualizar la publicación."
    );
  }

  const rows =
    await response.json() as Array<{ id: string }>;

  return rows.length === 1;
}

// Filtro de PostgREST: sin intento en curso, o con uno ya vencido.
export function noActiveAttemptFilter() {
  const limit = new Date(
    Date.now() - RETRY_MINUTES * 60 * 1000
  ).toISOString();

  return `(publish_started_at.is.null,publish_started_at.lt.${limit})`;
}

export async function markPostPublished(
  postId: string
) {
  const now = new Date().toISOString();

  // Ya salió en Instagram: vale la pena insistir para dejarlo registrado.
  for (let attempt = 1; ; attempt++) {
    try {
      await patchPost(postId, {
        status: "published",
        published_at: now,
        scheduled_at: null,
        publish_error: null,
        publish_started_at: null,
      });
      return;
    } catch {
      if (attempt === 3) {
        throw new UnconfirmedPublishError(
          "Salió en Instagram, pero no se pudo guardar aquí. No la vuelvas a publicar."
        );
      }

      await new Promise((resolve) =>
        setTimeout(resolve, 1000)
      );
    }
  }
}
