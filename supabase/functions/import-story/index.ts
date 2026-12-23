// Copia al banco de contenido un archivo ya subido a Metricool y, si se
// pide, comprueba que Instagram lo acepta como historia SIN publicarlo.
// Solo responde a quien tenga el secreto del cron.
declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(
    handler: (
      request: Request
    ) => Response | Promise<Response>
  ): void;
};

const SUPABASE_URL =
  Deno.env.get("SUPABASE_URL") ?? "";
const KEY =
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const GRAPH = "https://graph.instagram.com/v21.0";
const SOURCE = "https://static.metricool.com/planner/";

const TYPES: Record<string, string> = {
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  mp4: "video/mp4",
};

const headers = {
  apikey: KEY,
  Authorization: `Bearer ${KEY}`,
  "Content-Type": "application/json",
};

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function checkWithInstagram(
  workspaceId: string,
  path: string,
  isVideo: boolean
) {
  const connections = await (
    await fetch(
      `${SUPABASE_URL}/rest/v1/instagram_connections?workspace_id=eq.${workspaceId}&select=ig_user_id,access_token`,
      { headers }
    )
  ).json() as Array<{
    ig_user_id: string;
    access_token: string;
  }>;
  const connection = connections[0];

  if (!connection) return "sin_conexion";

  const signed = await (
    await fetch(
      `${SUPABASE_URL}/storage/v1/object/sign/media/${path}`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ expiresIn: 3600 }),
      }
    )
  ).json() as { signedURL: string };

  const container = await (
    await fetch(
      `${GRAPH}/${connection.ig_user_id}/media`,
      {
        method: "POST",
        body: new URLSearchParams({
          media_type: "STORIES",
          [isVideo ? "video_url" : "image_url"]:
            `${SUPABASE_URL}/storage/v1${signed.signedURL}`,
          access_token: connection.access_token,
        }),
      }
    )
  ).json() as {
    id?: string;
    error?: { message?: string };
  };

  if (!container.id) {
    return container.error?.message ?? "rechazada";
  }

  let status = "IN_PROGRESS";

  for (
    let i = 0;
    i < 45 && status === "IN_PROGRESS";
    i++
  ) {
    await new Promise((r) => setTimeout(r, 2000));

    const data = await (
      await fetch(
        `${GRAPH}/${container.id}?${new URLSearchParams({
          fields: "status_code",
          access_token: connection.access_token,
        })}`
      )
    ).json() as { status_code?: string };

    status = data.status_code ?? "ERROR";
  }

  return status;
}

Deno.serve(async (request) => {
  const allowed = await fetch(
    `${SUPABASE_URL}/rest/v1/rpc/verify_ig_cron_secret`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        candidate:
          request.headers.get("x-cron-secret") ?? "",
      }),
    }
  );

  if (
    !allowed.ok ||
    (await allowed.json()) !== true
  ) {
    return reply({ error: "No autorizado." }, 401);
  }

  const { url, workspaceId, check } =
    await request.json() as {
      url: string;
      workspaceId: string;
      check?: boolean;
    };
  const name = url.split("/").pop() ?? "";
  const type = TYPES[name.split(".").pop() ?? ""];

  if (!url.startsWith(SOURCE) || !type) {
    return reply({ error: "Archivo no admitido." }, 400);
  }

  const isVideo = type.startsWith("video");
  const path = `${workspaceId}/metricool/${name}`;
  const file = await fetch(url);

  if (!file.ok) {
    return reply({ error: "No se pudo descargar." }, 502);
  }

  const bytes = await file.arrayBuffer();
  const upload = await fetch(
    `${SUPABASE_URL}/storage/v1/object/media/${path}`,
    {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": type,
        "x-upsert": "true",
      },
      body: bytes,
    }
  );

  if (!upload.ok) {
    return reply({ error: await upload.text() }, 502);
  }

  const existing = await (
    await fetch(
      `${SUPABASE_URL}/rest/v1/media?file_path=eq.${path}&select=id`,
      { headers }
    )
  ).json() as Array<{ id: string }>;
  let mediaId = existing[0]?.id;

  if (!mediaId) {
    const inserted = await fetch(
      `${SUPABASE_URL}/rest/v1/media`,
      {
        method: "POST",
        headers: {
          ...headers,
          Prefer: "return=representation",
        },
        body: JSON.stringify({
          workspace_id: workspaceId,
          file_name: name,
          file_path: path,
          file_type: isVideo ? "video" : "image",
          mime_type: type,
          file_size: bytes.byteLength,
        }),
      }
    );

    if (!inserted.ok) {
      return reply(
        { error: await inserted.text() },
        502
      );
    }

    mediaId = (await inserted.json())[0].id;
  }

  return reply({
    mediaId,
    bytes: bytes.byteLength,
    instagram: check
      ? await checkWithInstagram(
          workspaceId,
          path,
          isVideo
        )
      : null,
  });
});
