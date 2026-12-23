// Copia al banco de contenido un archivo ya subido a Metricool, o registra
// un video subido con un enlace temporal, y, si se pide, comprueba que
// Instagram lo acepta como historia SIN publicarlo.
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
  let detail = status;

  for (
    let i = 0;
    i < 45 && status === "IN_PROGRESS";
    i++
  ) {
    await new Promise((r) => setTimeout(r, 2000));

    const data = await (
      await fetch(
        `${GRAPH}/${container.id}?${new URLSearchParams({
          fields: "status_code,status",
          access_token: connection.access_token,
        })}`
      )
    ).json() as {
      status_code?: string;
      status?: string;
    };

    status = data.status_code ?? "ERROR";
    detail = data.status ?? status;
  }

  // El detalle explica por qué Instagram rechazó el archivo.
  return status === "ERROR" ? detail : status;
}

const VIDEO_NAME = /^[a-z0-9-]+\.mp4$/;

async function signLinks(
  workspaceId: string,
  links: { download: string[]; upload: string[] }
) {
  const sign = async (route: string, body: unknown) => {
    const response = await fetch(
      `${SUPABASE_URL}/storage/v1/object/${route}`,
      { method: "POST", headers, body: JSON.stringify(body) }
    );
    const data = await response.json() as {
      signedURL?: string;
      url?: string;
    };
    const path = data.signedURL ?? data.url;

    return path
      ? `${SUPABASE_URL}/storage/v1${path}`
      : null;
  };

  return {
    download: await Promise.all(
      links.download.map((name) =>
        sign(`sign/media/${workspaceId}/metricool/${name}`, {
          expiresIn: 1800,
        })
      )
    ),
    upload: await Promise.all(
      links.upload.map((name) =>
        VIDEO_NAME.test(name)
          ? sign(
              `upload/sign/media/${workspaceId}/historias/${name}`,
              {}
            )
          : null
      )
    ),
  };
}

async function registerMedia(
  workspaceId: string,
  path: string,
  type: string,
  size: number
) {
  const existing = await (
    await fetch(
      `${SUPABASE_URL}/rest/v1/media?file_path=eq.${path}&select=id`,
      { headers }
    )
  ).json() as Array<{ id: string }>;

  if (existing[0]) return existing[0].id;

  const inserted = await fetch(
    `${SUPABASE_URL}/rest/v1/media`,
    {
      method: "POST",
      headers: { ...headers, Prefer: "return=representation" },
      body: JSON.stringify({
        workspace_id: workspaceId,
        file_name: path.split("/").pop(),
        file_path: path,
        file_type: type.startsWith("video") ? "video" : "image",
        mime_type: type,
        file_size: size,
      }),
    }
  );

  if (!inserted.ok) throw new Error(await inserted.text());

  return (await inserted.json())[0].id as string;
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

  const { url, workspaceId, check, prepare, uploaded } =
    await request.json() as {
      url: string;
      workspaceId: string;
      check?: boolean;
      prepare?: { download: string[]; upload: string[] };
      uploaded?: string;
    };

  // Enlaces temporales para convertir fotos en video fuera de aquí.
  if (prepare) {
    return reply(await signLinks(workspaceId, prepare));
  }

  // Registra un video ya subido con uno de esos enlaces.
  if (uploaded) {
    if (!VIDEO_NAME.test(uploaded)) {
      return reply({ error: "Archivo no admitido." }, 400);
    }

    const path = `${workspaceId}/historias/${uploaded}`;
    const stored = await fetch(
      `${SUPABASE_URL}/storage/v1/object/media/${path}`,
      { method: "HEAD", headers }
    );

    if (!stored.ok) {
      return reply({ error: "El archivo no está subido." }, 404);
    }

    return reply({
      mediaId: await registerMedia(
        workspaceId,
        path,
        "video/mp4",
        Number(stored.headers.get("content-length") ?? 0)
      ),
      instagram: check
        ? await checkWithInstagram(workspaceId, path, true)
        : null,
    });
  }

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

  const mediaId = await registerMedia(
    workspaceId,
    path,
    type,
    bytes.byteLength
  );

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
