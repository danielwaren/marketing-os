// Acciones que Duet (o cualquier Claude con el conector) puede usar.
// Todas trabajan con la sesión de la persona, así que la base solo deja
// ver y cambiar lo de su propio negocio.

const TIME_ZONE = "America/Punta_Arenas";
// Magallanes usa UTC-3 todo el año.
const UTC_OFFSET = "-03:00";
const MAX_BYTES = 50 * 1024 * 1024;
// Margen para no tocar una publicación que ya podría estar saliendo.
const LOCK_MINUTES = 2;
const SAME_SLOT_MINUTES = 10;
// Solo se descargan archivos exportados desde Canva.
const ALLOWED_HOSTS = ["export-download.canva.com"];

const FILE_TYPES = {
  "image/jpeg": { extension: "jpg", kind: "image" },
  "video/mp4": { extension: "mp4", kind: "video" },
} as const;

export class ToolError extends Error {}

export interface ToolContext {
  supabaseUrl: string;
  anonKey: string;
  token: string;
  now: () => number;
}

interface MediaRow {
  id: string;
  file_name: string;
  file_path: string;
  file_type: string;
  created_at?: string;
}

interface PostRow {
  id: string;
  title: string;
  status: string;
  format: string | null;
  scheduled_at: string | null;
  published_at: string | null;
  media_id: string | null;
  media: MediaRow | null;
  [column: string]: unknown;
}

type Args = Record<string, unknown>;

const POST_SELECT =
  "*,media:media_id(id,file_name,file_path,file_type)";

async function api<T>(
  context: ToolContext,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const response = await fetch(
    `${context.supabaseUrl}${path}`,
    {
      ...init,
      headers: {
        apikey: context.anonKey,
        Authorization: `Bearer ${context.token}`,
        "Content-Type": "application/json",
        ...(init.headers as Record<string, string>),
      },
    }
  );

  if (!response.ok) {
    console.error(path, response.status, await response.text());
    throw new ToolError(
      "marketing-OS no pudo completar la acción. Intenta de nuevo."
    );
  }

  const text = await response.text();

  return (text ? JSON.parse(text) : null) as T;
}

function rest<T>(
  context: ToolContext,
  table: string,
  params: Record<string, string | string[]>,
  init: RequestInit = {}
) {
  const query = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    for (const item of [value].flat()) query.append(key, item);
  }

  return api<T>(context, `/rest/v1/${table}?${query}`, {
    ...init,
    headers: {
      Prefer: "return=representation",
      ...(init.headers as Record<string, string>),
    },
  });
}

async function getWorkspace(context: ToolContext) {
  const rows = await rest<{ id: string; name: string }[]>(
    context,
    "workspaces",
    { select: "id,name", limit: "2" }
  );

  if (rows.length !== 1) {
    throw new ToolError(
      "Esta cuenta no tiene un negocio configurado en marketing-OS."
    );
  }

  return rows[0];
}

function text(args: Args, key: string, max = 200) {
  const value = args[key];

  if (typeof value !== "string" || !value.trim()) {
    throw new ToolError(`Falta «${key}».`);
  }

  if (value.length > max) {
    throw new ToolError(`«${key}» es demasiado largo.`);
  }

  return value.trim();
}

function id(args: Args, key: string) {
  const value = text(args, key);

  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    throw new ToolError(`«${key}» no es un identificador válido.`);
  }

  return value;
}

// Convierte "2027-01-04" y "18:00" (hora de Magallanes) a una fecha real.
export function parseLocal(date: string, time = "00:00") {
  const parsed = new Date(`${date}T${time}:00${UTC_OFFSET}`);

  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !/^\d{2}:\d{2}$/.test(time) ||
    Number.isNaN(parsed.getTime()) ||
    // Evita que un 31 de febrero se corra a marzo.
    new Date(parsed.getTime() - 3 * 3600_000)
      .toISOString()
      .slice(0, 16) !== `${date}T${time}`
  ) {
    throw new ToolError(
      "Usa la fecha como AAAA-MM-DD y la hora como HH:MM."
    );
  }

  return parsed;
}

function formatLocal(value: string | null) {
  if (!value) return null;

  return new Intl.DateTimeFormat("es-CL", {
    timeZone: TIME_ZONE,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
}

const STATUS_NAMES: Record<string, string> = {
  draft: "borrador",
  scheduled: "programada",
  published: "publicada",
  failed: "falló",
};

function describePost(post: PostRow) {
  return {
    publicacion_id: post.id,
    titulo: post.title,
    estado: STATUS_NAMES[post.status] ?? post.status,
    formato: post.format === "story" ? "historia" : "feed",
    hora: formatLocal(post.scheduled_at ?? post.published_at),
    archivo: post.media?.file_name ?? null,
    ...(post.publish_error ? { motivo: post.publish_error } : {}),
  };
}

async function getPost(context: ToolContext, postId: string) {
  const rows = await rest<PostRow[]>(context, "posts", {
    id: `eq.${postId}`,
    select: POST_SELECT,
  });

  if (!rows[0]) {
    throw new ToolError("No encontré esa publicación.");
  }

  return rows[0];
}

function assertNotGoingOut(context: ToolContext, post: PostRow) {
  if (
    post.status === "scheduled" &&
    post.scheduled_at &&
    new Date(post.scheduled_at).getTime() <
      context.now() + LOCK_MINUTES * 60_000
  ) {
    throw new ToolError(
      "Esa publicación está saliendo en este momento y ya no se puede cambiar."
    );
  }
}

async function signedLink(context: ToolContext, path: string) {
  const data = await api<{ signedURL: string }>(
    context,
    `/storage/v1/object/sign/media/${path}`,
    { method: "POST", body: JSON.stringify({ expiresIn: 3600 }) }
  );

  return `${context.supabaseUrl}/storage/v1${data.signedURL}`;
}

async function viewCalendar(context: ToolContext, args: Args) {
  const today = new Date(context.now() - 3 * 3600_000)
    .toISOString()
    .slice(0, 10);
  const from = parseLocal(
    args.desde === undefined ? today : text(args, "desde")
  );
  const to =
    args.hasta === undefined
      ? new Date(from.getTime() + 14 * 86_400_000)
      : new Date(
          parseLocal(text(args, "hasta")).getTime() + 86_400_000
        );
  const range = [
    `gte.${from.toISOString()}`,
    `lt.${to.toISOString()}`,
  ];
  const workspace = await getWorkspace(context);
  const base = {
    workspace_id: `eq.${workspace.id}`,
    select: POST_SELECT,
    limit: "200",
  };
  const [dated, undated] = await Promise.all([
    rest<PostRow[]>(context, "posts", {
      ...base,
      scheduled_at: range,
      order: "scheduled_at.asc",
    }),
    rest<PostRow[]>(context, "posts", {
      ...base,
      scheduled_at: "is.null",
      status: "eq.draft",
      order: "created_at.desc",
      limit: "20",
    }),
  ]);

  return {
    negocio: workspace.name,
    zona_horaria: TIME_ZONE,
    publicaciones: dated.map(describePost),
    borradores_sin_fecha: undated.map(describePost),
  };
}

async function viewFiles(context: ToolContext) {
  const workspace = await getWorkspace(context);
  const rows = await rest<MediaRow[]>(context, "media", {
    workspace_id: `eq.${workspace.id}`,
    select: "id,file_name,file_path,file_type,created_at",
    order: "created_at.desc",
    limit: "30",
  });

  return {
    archivos: rows.map((file) => ({
      archivo_id: file.id,
      nombre: file.file_name,
      tipo: file.file_type === "video" ? "video" : "imagen",
      subido: formatLocal(file.created_at ?? null),
    })),
  };
}

function detectType(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg" as const;
  }

  if (String.fromCharCode(...bytes.slice(4, 8)) === "ftyp") {
    return "video/mp4" as const;
  }

  throw new ToolError(
    "El archivo tiene que ser JPG o MP4. Expórtalo de nuevo desde Canva en ese formato, a 1080 x 1920."
  );
}

async function download(link: string) {
  let url: URL;

  try {
    url = new URL(link);
  } catch {
    throw new ToolError("El enlace no es válido.");
  }

  if (
    url.protocol !== "https:" ||
    url.port ||
    !ALLOWED_HOSTS.includes(url.hostname)
  ) {
    throw new ToolError(
      "Solo se aceptan enlaces de descarga de Canva (export-download.canva.com)."
    );
  }

  const response = await fetch(url, { redirect: "error" }).catch(
    () => null
  );

  if (!response?.ok || !response.body) {
    throw new ToolError(
      "No pude descargar el archivo. El enlace de Canva puede estar vencido: expórtalo de nuevo."
    );
  }

  const chunks: Uint8Array[] = [];
  let size = 0;

  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;

    if (size > MAX_BYTES) {
      throw new ToolError("El archivo pesa más de 50 MB.");
    }

    chunks.push(chunk);
  }

  const bytes = new Uint8Array(size);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

async function uploadFile(context: ToolContext, args: Args) {
  const name = text(args, "nombre", 80);
  const link = text(args, "enlace", 4000);
  const workspace = await getWorkspace(context);
  const bytes = await download(link);
  const mime = detectType(bytes);
  const { extension, kind } = FILE_TYPES[mime];
  const slug =
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "archivo";
  const path = `${workspace.id}/conector/${context.now()}-${slug}.${extension}`;

  await api(context, `/storage/v1/object/media/${path}`, {
    method: "POST",
    headers: { "Content-Type": mime },
    body: bytes as unknown as BodyInit,
  });

  const [file] = await rest<MediaRow[]>(
    context,
    "media",
    { select: "id,file_name,file_path,file_type" },
    {
      method: "POST",
      body: JSON.stringify({
        workspace_id: workspace.id,
        file_name: `${slug}.${extension}`,
        file_path: path,
        file_type: kind,
        mime_type: mime,
        file_size: bytes.byteLength,
      }),
    }
  );

  return {
    archivo_id: file.id,
    nombre: file.file_name,
    ver: await signedLink(context, path),
  };
}

async function createDraft(context: ToolContext, args: Args) {
  const title = text(args, "titulo", 120);
  const mediaId = id(args, "archivo_id");
  const workspace = await getWorkspace(context);
  const [file] = await rest<MediaRow[]>(context, "media", {
    id: `eq.${mediaId}`,
    workspace_id: `eq.${workspace.id}`,
    select: "id,file_name,file_path,file_type",
  });

  if (!file) throw new ToolError("No encontré ese archivo.");

  const [post] = await rest<PostRow[]>(
    context,
    "posts",
    { select: POST_SELECT },
    {
      method: "POST",
      body: JSON.stringify({
        workspace_id: workspace.id,
        title,
        content: "",
        platform: "instagram",
        format: "story",
        status: "draft",
        media_id: file.id,
      }),
    }
  );

  return {
    ...describePost(post),
    ver: await signedLink(context, file.file_path),
    siguiente_paso:
      "Muestra la historia a la persona y pregúntale día y hora. No la programes sin su sí.",
  };
}

async function schedule(context: ToolContext, args: Args) {
  const postId = id(args, "publicacion_id");
  const at = parseLocal(text(args, "fecha"), text(args, "hora"));

  if (at.getTime() < context.now() + 5 * 60_000) {
    throw new ToolError(
      "La hora tiene que ser al menos 5 minutos después de ahora."
    );
  }

  const post = await getPost(context, postId);

  if (post.status !== "draft" && post.status !== "scheduled") {
    throw new ToolError(
      `Esa publicación está «${STATUS_NAMES[post.status] ?? post.status}» y no se puede programar desde aquí.`
    );
  }

  if (post.format !== "story" || !post.media) {
    throw new ToolError(
      "Desde aquí solo se programan historias que ya tengan su imagen o video."
    );
  }

  assertNotGoingOut(context, post);

  // La misma imagen el mismo día, u otra historia a la misma hora, casi
  // siempre es una repetición por error.
  const day = new Date(at.getTime() - 3 * 3600_000)
    .toISOString()
    .slice(0, 10);
  const dayStart = parseLocal(day);
  const sameDay = await rest<PostRow[]>(context, "posts", {
    workspace_id: `eq.${String(post.workspace_id)}`,
    platform: "eq.instagram",
    status: "in.(scheduled,published)",
    id: `neq.${post.id}`,
    scheduled_at: [
      `gte.${dayStart.toISOString()}`,
      `lt.${new Date(dayStart.getTime() + 86_400_000).toISOString()}`,
    ],
    select: POST_SELECT,
  });
  const clash = sameDay.find(
    (other) =>
      other.media_id === post.media_id ||
      Math.abs(
        new Date(other.scheduled_at ?? 0).getTime() - at.getTime()
      ) <
        SAME_SLOT_MINUTES * 60_000
  );

  if (clash) {
    throw new ToolError(
      `No la programé: ese día ya está «${clash.title}» (${formatLocal(clash.scheduled_at)}) con el mismo archivo o casi a la misma hora. Elige otra hora o quita esa primero.`
    );
  }

  const updated = await rest<PostRow[]>(
    context,
    "posts",
    {
      id: `eq.${post.id}`,
      status: `eq.${post.status}`,
      scheduled_at: post.scheduled_at
        ? `eq.${post.scheduled_at}`
        : "is.null",
      select: POST_SELECT,
    },
    {
      method: "PATCH",
      body: JSON.stringify({
        status: "scheduled",
        scheduled_at: at.toISOString(),
        updated_at: new Date(context.now()).toISOString(),
        // Estas columnas llegan con la migración track_publish_attempts.
        ...("publish_attempts" in post
          ? {
              publish_attempts: 0,
              publish_started_at: null,
              publish_error: null,
            }
          : {}),
      }),
    }
  );

  if (!updated[0]) {
    throw new ToolError(
      "La publicación cambió mientras tanto. Mira el calendario e intenta de nuevo."
    );
  }

  return describePost(updated[0]);
}

async function unschedule(context: ToolContext, args: Args) {
  const post = await getPost(context, id(args, "publicacion_id"));

  if (post.status !== "scheduled") {
    throw new ToolError("Esa publicación no está programada.");
  }

  assertNotGoingOut(context, post);

  const updated = await rest<PostRow[]>(
    context,
    "posts",
    {
      id: `eq.${post.id}`,
      status: "eq.scheduled",
      scheduled_at: `eq.${post.scheduled_at}`,
      select: POST_SELECT,
    },
    {
      method: "PATCH",
      body: JSON.stringify({
        status: "draft",
        scheduled_at: null,
        updated_at: new Date(context.now()).toISOString(),
      }),
    }
  );

  if (!updated[0]) {
    throw new ToolError(
      "La publicación cambió mientras tanto. Mira el calendario e intenta de nuevo."
    );
  }

  return describePost(updated[0]);
}

const string = (description: string) => ({
  type: "string",
  description,
});

function schema(
  properties: Record<string, unknown> = {},
  required: string[] = []
) {
  return {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  };
}

const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};
// Estas dos cambian lo que sale en Instagram: Claude pide permiso antes.
const PUBLIC = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: true,
};

export const TOOLS = [
  {
    name: "ver_calendario",
    title: "Ver el calendario",
    description:
      "Muestra las publicaciones de Instagram programadas, publicadas, fallidas y en borrador. Sin fechas, muestra los próximos 14 días. Úsala antes de programar.",
    inputSchema: schema({
      desde: string("Primer día, AAAA-MM-DD."),
      hasta: string("Último día, AAAA-MM-DD."),
    }),
    annotations: READ,
    run: viewCalendar,
  },
  {
    name: "ver_archivos",
    title: "Ver los archivos subidos",
    description:
      "Lista las 30 imágenes y videos más recientes del banco de contenido, con el archivo_id para crear una historia.",
    inputSchema: schema(),
    annotations: READ,
    run: viewFiles,
  },
  {
    name: "subir_archivo",
    title: "Subir un archivo desde Canva",
    description:
      "Copia al banco de contenido un diseño exportado desde Canva. Exporta en JPG o MP4 a 1080 x 1920 y pasa el enlace de descarga. No publica nada. La imagen se sube sin música; para que suene, el MP4 ya debe traerla.",
    inputSchema: schema(
      {
        enlace: string("Enlace de descarga de la exportación de Canva."),
        nombre: string("Nombre corto, por ejemplo «Menú lunes 4»."),
      },
      ["enlace", "nombre"]
    ),
    annotations: WRITE,
    run: uploadFile,
  },
  {
    name: "crear_borrador",
    title: "Crear una historia en borrador",
    description:
      "Crea una historia de Instagram en borrador con un archivo del banco. No se publica. Después muéstrala a la persona y espera su aprobación.",
    inputSchema: schema(
      {
        archivo_id: string("Lo entregan subir_archivo y ver_archivos."),
        titulo: string("Título para reconocerla en el calendario."),
      },
      ["archivo_id", "titulo"]
    ),
    annotations: WRITE,
    run: createDraft,
  },
  {
    name: "programar",
    title: "Programar o cambiar la hora",
    description:
      "Programa un borrador, o cambia la hora de una historia ya programada. Saldrá sola en Instagram a esa hora. Úsala solo cuando la persona haya visto la historia y aprobado el día y la hora.",
    inputSchema: schema(
      {
        publicacion_id: string("Lo entregan crear_borrador y ver_calendario."),
        fecha: string("AAAA-MM-DD, en Chile (Magallanes)."),
        hora: string("HH:MM de 24 horas, en Chile (Magallanes)."),
      },
      ["publicacion_id", "fecha", "hora"]
    ),
    annotations: PUBLIC,
    run: schedule,
  },
  {
    name: "quitar_del_calendario",
    title: "Quitar del calendario",
    description:
      "Devuelve una historia programada a borrador para que no se publique. No borra nada. Úsala solo si la persona lo pide.",
    inputSchema: schema(
      { publicacion_id: string("Lo entrega ver_calendario.") },
      ["publicacion_id"]
    ),
    annotations: PUBLIC,
    run: unschedule,
  },
];
