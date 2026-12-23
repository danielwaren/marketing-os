import {
  createSignedImageUrl,
  getConnection,
  isVideoPath,
  markPostPublished,
  publishImagePost,
  publishVideoStory,
  refreshExpiringTokens,
  restHeaders,
  SUPABASE_URL,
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
    "id,workspace_id,content,scheduled_at,format,menu:menu_id(media:media_id(file_path)),media:media_id(file_path)"
  );
  url.searchParams.set("order", "scheduled_at.asc");
  url.searchParams.set("limit", "20");

  const response = await fetch(url, {
    headers: restHeaders(),
  });

  return (await response.json()) as DuePostRow[];
}

const RETRY_MINUTES = 10;

// Reserva la publicación antes de enviarla a Instagram. El cron corre
// cada minuto y un video puede tardar más que eso: sin la reserva, la
// siguiente ejecución la publicaría otra vez. Si falla, se reintenta
// cuando vence la reserva.
async function claimPost(post: DuePostRow) {
  const url = new URL(
    `${SUPABASE_URL}/rest/v1/posts`
  );

  url.searchParams.set("id", `eq.${post.id}`);
  url.searchParams.set("status", "eq.scheduled");
  url.searchParams.set(
    "scheduled_at",
    `eq.${post.scheduled_at}`
  );
  url.searchParams.set("select", "id");

  const response = await fetch(url, {
    method: "PATCH",
    headers: restHeaders({
      Prefer: "return=representation",
    }),
    body: JSON.stringify({
      scheduled_at: new Date(
        Date.now() + RETRY_MINUTES * 60 * 1000
      ).toISOString(),
    }),
  });

  if (!response.ok) {
    return false;
  }

  const rows =
    await response.json() as Array<{ id: string }>;

  return rows.length === 1;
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
    // Misma precedencia que instagram-publish: gana la foto propia del
    // post, porque el texto lo escribió la IA analizando ESA foto.
    const filePath =
      post.media?.file_path ??
      post.menu?.media?.file_path;

    if (!filePath) {
      results.push({
        postId: post.id,
        published: false,
        error: "sin_fotografia",
      });
      continue;
    }

    const connection = await getConnection(
      post.workspace_id
    );

    if (!connection) {
      results.push({
        postId: post.id,
        published: false,
        error: "sin_conexion",
      });
      continue;
    }

    const isVideo = isVideoPath(filePath);

    if (isVideo && post.format !== "story") {
      results.push({
        postId: post.id,
        published: false,
        error: "video_solo_en_historias",
      });
      continue;
    }

    if (!(await claimPost(post))) {
      continue;
    }

    try {
      const mediaUrl = await createSignedImageUrl(
        filePath
      );

      if (isVideo) {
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

      results.push({
        postId: post.id,
        published: true,
      });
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
