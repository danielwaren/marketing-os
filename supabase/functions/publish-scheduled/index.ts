import {
  createSignedImageUrl,
  getConnection,
  isVideoPath,
  markPostPublished,
  noActiveAttemptFilter,
  patchPost,
  publishImagePost,
  publishVideoStory,
  refreshExpiringTokens,
  restHeaders,
  SUPABASE_URL,
  UNCONFIRMED_MESSAGE,
  UnconfirmedPublishError,
} from "../_shared/instagram.ts";

declare const Deno: {
  serve(
    handler: (
      request: Request
    ) => Response | Promise<Response>
  ): void;
};

function jsonResponse(
  body: Record<string, unknown>,
  status = 200
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function isValidCronSecret(
  candidate: string | null
) {
  if (!candidate) {
    return false;
  }

  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/rpc/verify_ig_cron_secret`,
    {
      method: "POST",
      headers: restHeaders(),
      body: JSON.stringify({ candidate }),
    }
  );

  if (!response.ok) {
    return false;
  }

  return (await response.json()) === true;
}

interface DuePostRow {
  id: string;
  workspace_id: string;
  content: string;
  scheduled_at: string;
  publish_attempts: number;
  publish_started_at: string | null;
  publish_error: string | null;
  format: "post" | "story" | null;
  menu: {
    media: { file_path: string } | null;
  } | null;
  media: { file_path: string } | null;
}

async function getDuePosts() {
  const url = new URL(
    `${SUPABASE_URL}/rest/v1/posts`
  );

  url.searchParams.set("status", "eq.scheduled");
  url.searchParams.set("platform", "eq.instagram");
  url.searchParams.set(
    "scheduled_at",
    `lte.${new Date().toISOString()}`
  );
  url.searchParams.set(
    "select",
    "id,workspace_id,content,scheduled_at,publish_attempts,publish_started_at,publish_error,format,menu:menu_id(media:media_id(file_path)),media:media_id(file_path)"
  );
  url.searchParams.set("or", noActiveAttemptFilter());
  url.searchParams.set("order", "scheduled_at.asc");
  url.searchParams.set("limit", "20");

  const response = await fetch(url, {
    headers: restHeaders(),
  });

  if (!response.ok) {
    throw new Error(
      `No fue posible leer lo programado: ${await response.text()}`
    );
  }

  return (await response.json()) as DuePostRow[];
}

const MAX_ATTEMPTS = 3;
const MAX_DELAY_MINUTES = 60;

// La función se corta a los 150 segundos y un video puede tardar 100:
// pasado este tiempo, lo que quede lo toma la ejecución siguiente.
const START_LIMIT_MS = 40 * 1000;

// Reserva la publicación antes de enviarla a Instagram, para que otra
// ejecución del cron o un clic en la app no la publiquen a la vez.
async function claimPost(post: DuePostRow) {
  return patchPost(
    post.id,
    {
      publish_started_at: new Date().toISOString(),
      publish_attempts: post.publish_attempts + 1,
      publish_error: null,
    },
    {
      status: "eq.scheduled",
      scheduled_at: `eq.${post.scheduled_at}`,
      publish_attempts: `eq.${post.publish_attempts}`,
      or: noActiveAttemptFilter(),
    }
  );
}

async function failPost(
  post: DuePostRow,
  reason: string
) {
  await patchPost(
    post.id,
    { status: "failed", publish_error: reason },
    {
      status: "eq.scheduled",
      scheduled_at: `eq.${post.scheduled_at}`,
    }
  );
}

// Motivos por los que no sirve intentarlo (o volver a intentarlo).
function getBlockingReason(
  post: DuePostRow,
  filePath: string | undefined
) {
  if (post.publish_started_at && !post.publish_error) {
    return UNCONFIRMED_MESSAGE;
  }

  const delay =
    Date.now() - new Date(post.scheduled_at).getTime();

  if (delay > MAX_DELAY_MINUTES * 60 * 1000) {
    return post.publish_error ??
      "Pasó más de una hora de lo programado, así que no se publicó.";
  }

  if (!filePath) {
    return "No tiene foto ni video.";
  }

  if (isVideoPath(filePath) && post.format !== "story") {
    return "Por ahora los videos solo se pueden publicar como historia.";
  }

  return null;
}

// Devuelve null si publicó, el motivo si no pudo, o undefined si otra
// ejecución ya la tenía reservada.
async function processPost(
  post: DuePostRow
): Promise<string | null | undefined> {
  // Misma precedencia que instagram-publish: gana la foto propia del
  // post, porque el texto lo escribió la IA analizando ESA foto.
  const filePath =
    post.media?.file_path ??
    post.menu?.media?.file_path;
  const blockingReason = getBlockingReason(
    post,
    filePath
  );

  if (blockingReason || !filePath) {
    const reason =
      blockingReason ?? "No tiene foto ni video.";

    await failPost(post, reason);
    return reason;
  }

  if (!(await claimPost(post))) {
    return undefined;
  }

  try {
    const connection = await getConnection(
      post.workspace_id
    );

    if (!connection) {
      throw new Error("Instagram no está conectado.");
    }

    const mediaUrl = await createSignedImageUrl(
      filePath
    );

    if (isVideoPath(filePath)) {
      await publishVideoStory({
        igUserId: connection.ig_user_id,
        accessToken: connection.access_token,
        videoUrl: mediaUrl,
      });
    } else {
      await publishImagePost({
        igUserId: connection.ig_user_id,
        accessToken: connection.access_token,
        imageUrl: mediaUrl,
        caption: post.content,
        mediaType:
          post.format === "story"
            ? "stories"
            : undefined,
      });
    }

    await markPostPublished(post.id);

    return null;
  } catch (error) {
    const reason =
      error instanceof Error
        ? error.message
        : "Error desconocido.";

    if (
      error instanceof UnconfirmedPublishError ||
      post.publish_attempts + 1 >= MAX_ATTEMPTS
    ) {
      await failPost(post, reason);
    } else {
      await patchPost(post.id, {
        publish_error: reason,
      });
    }

    return reason;
  }
}

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return jsonResponse(
      { error: "Método no permitido." },
      405
    );
  }

  const valid = await isValidCronSecret(
    request.headers.get("x-cron-secret")
  );

  if (!valid) {
    return jsonResponse(
      { error: "No autorizado." },
      401
    );
  }

  const startedAt = Date.now();

  // Una vez por hora basta para renovar tokens por vencer.
  const tokens =
    new Date().getUTCMinutes() === 0
      ? await refreshExpiringTokens()
      : null;

  const duePosts = await getDuePosts();
  const results: Array<{
    postId: string;
    published: boolean;
    error?: string;
  }> = [];

  for (const post of duePosts) {
    if (Date.now() - startedAt > START_LIMIT_MS) {
      break;
    }

    // Un problema con una publicación no debe frenar a las demás.
    try {
      const error = await processPost(post);

      if (error !== undefined) {
        results.push({
          postId: post.id,
          published: error === null,
          ...(error ? { error } : {}),
        });
      }
    } catch (error) {
      results.push({
        postId: post.id,
        published: false,
        error:
          error instanceof Error
            ? error.message
            : "error_desconocido",
      });
    }
  }

  return jsonResponse({
    processed: duePosts.length,
    published: results.filter((r) => r.published)
      .length,
    tokens,
    results,
  });
});
