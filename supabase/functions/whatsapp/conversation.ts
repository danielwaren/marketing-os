import {
  ConflictError,
  downloadLink,
  fileSize,
  insert,
  saveFile,
  select,
  update,
  uploadLink,
  type ScheduledPost,
  type Settings,
  type Story,
} from "./db.ts";
import {
  askMenu,
  downloadPhoto,
  isWindowOpen,
  PHOTO_TYPES,
  sendPreview,
  sendText,
  type Button,
} from "./meta.ts";
import {
  addDays,
  dayNumber,
  describe,
  describeDate,
  localNow,
  toUtc,
} from "./time.ts";
import { understand, type Order } from "./understand.ts";

declare const Deno: {
  env: { get(name: string): string | undefined };
};

const RENDER_URL =
  Deno.env.get("STORY_RENDER_URL") ??
  "https://marketing-os-n1gi.vercel.app/api/historia";
const RENDER_LIMIT_MS = 100_000;
const MAX_DAYS_AHEAD = 60;

const HELP = `Puedo ayudarte con esto:
• Mándame el menú (entrada, fondo y postre) y te muestro la historia antes de publicarla.
• Mándame una foto para ponerla de fondo del menú o publicarla como historia.
• «¿Qué hay programado?», «quita la 2» o «pasa la 1 a las 19:00».
• «Hoy no hay menú» o «no me preguntes hasta el lunes».`;

export interface IncomingMessage {
  id: string;
  from: string;
  type: string;
  text?: { body: string };
  image?: { id: string; mime_type: string; caption?: string };
  button?: { text: string };
  interactive?: {
    button_reply?: { id: string; title: string };
  };
}

export function messageText(message: IncomingMessage) {
  return (
    message.text?.body ??
    message.image?.caption ??
    message.interactive?.button_reply?.title ??
    message.button?.text ??
    ""
  )
    .trim()
    .slice(0, 1500);
}

const getOpenStory = async (workspaceId: string) =>
  (
    await select<Story>("whatsapp_stories", {
      workspace_id: `eq.${workspaceId}`,
      status: "in.(collecting,rendering,ready)",
      limit: "1",
    })
  )[0] ?? null;

const getScheduled = (workspaceId: string) =>
  select<ScheduledPost>("posts", {
    workspace_id: `eq.${workspaceId}`,
    platform: "eq.instagram",
    status: "eq.scheduled",
    select: "id,title,scheduled_at",
    order: "scheduled_at.asc,id.asc",
    limit: "15",
  });

async function patchStory(
  story: Story,
  changes: Partial<Story>
) {
  const [updated] = await update<Story>(
    "whatsapp_stories",
    {
      id: `eq.${story.id}`,
      status: "in.(collecting,rendering,ready)",
    },
    { ...changes, updated_at: new Date().toISOString() }
  );

  if (!updated) throw new Error("La historia ya se cerró.");

  return updated;
}

// Completa la historia abierta, o abre una. Dos mensajes a la vez pueden
// intentar abrirla: la base deja pasar una sola y el otro la completa.
async function saveStory(
  settings: Settings,
  changes: Partial<Story>
): Promise<Story> {
  const open = await getOpenStory(settings.workspace_id);

  if (open) return patchStory(open, changes);

  try {
    return await insert<Story>("whatsapp_stories", {
      workspace_id: settings.workspace_id,
      kind: "menu",
      ...changes,
    });
  } catch (error) {
    if (error instanceof ConflictError) {
      return saveStory(settings, changes);
    }

    throw error;
  }
}

const filesOf = (story: Story) => {
  const base = `${story.workspace_id}/whatsapp/${story.id}-${story.render_token}`;

  return { image: `${base}.jpg`, video: `${base}.mp4` };
};

const money = (value: number) =>
  `$${String(value).replace(/\B(?=(\d{3})+$)/g, ".")}`;

// Lo que pide /api/historia para armar la imagen y el video.
export async function getRenderJob(
  id: string,
  token: string
) {
  const [story] = await select<Story>("whatsapp_stories", {
    id: `eq.${id}`,
    render_token: `eq.${token}`,
    status: "eq.rendering",
  });

  if (!story) return null;

  const [[settings], [workspace]] = await Promise.all([
    select<Settings>("whatsapp_settings", {
      workspace_id: `eq.${story.workspace_id}`,
    }),
    select<{ instagram_username: string | null }>(
      "workspaces",
      {
        id: `eq.${story.workspace_id}`,
        select: "instagram_username",
      }
    ),
  ]);
  const files = filesOf(story);

  return {
    menu:
      story.kind === "menu"
        ? {
            starter: story.starter || null,
            mainCourse: story.main_course,
            dessert: story.dessert || null,
            details: `${settings.service_hours} · ${money(
              story.price ?? settings.price
            )}`,
            extras: settings.extras,
            handle:
              workspace.instagram_username?.replace(
                /^@/,
                ""
              ) ?? null,
          }
        : null,
    photoUrl: story.photo_path
      ? await downloadLink(story.photo_path)
      : null,
    day: dayNumber(localNow(settings.timezone).date),
    imageUpload: await uploadLink(files.image),
    videoUpload: await uploadLink(files.video),
  };
}

const isFuture = (moment: string | null) =>
  moment !== null && new Date(moment).getTime() > Date.now();

// Arma la historia y se la muestra. Nada se programa sin su sí.
async function showPreview(settings: Settings, story: Story) {
  const token = crypto.randomUUID();

  await patchStory(story, {
    status: "rendering",
    render_token: token,
  });

  let failure: unknown = null;

  try {
    const response = await fetch(RENDER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: story.id, token }),
      signal: AbortSignal.timeout(RENDER_LIMIT_MS),
    });

    if (!response.ok) {
      failure = `${response.status} ${await response.text()}`;
    }
  } catch (error) {
    failure = error;
  }

  // Si entre medio corrigió algo, esta versión ya no sirve: la nueva se
  // muestra sola.
  const [ready] = await update<Story>(
    "whatsapp_stories",
    {
      id: `eq.${story.id}`,
      render_token: `eq.${token}`,
      status: "eq.rendering",
    },
    {
      status: failure ? "collecting" : "ready",
      updated_at: new Date().toISOString(),
    }
  );

  if (!ready) return;

  if (failure) {
    console.error("render", failure);
    await sendText(
      settings,
      "No pude armar la historia. Escríbeme «intenta de nuevo» en un momento."
    );
    return;
  }

  const { timezone } = settings;
  const version = `${ready.id}:${token}`;
  const buttons: Button[] = [];
  let text: string;

  if (isFuture(ready.publish_at)) {
    const time = localNow(
      timezone,
      new Date(ready.publish_at!)
    ).time;

    text = `Así queda. ¿La programo para ${describe(
      ready.publish_at!,
      timezone
    )}?`;
    buttons.push({
      id: `ok:${version}`,
      title: `Sí, a las ${time}`,
    });
  } else {
    text = "Así queda. ¿La publico ahora?";
  }

  buttons.push(
    { id: `now:${version}`, title: "Publicar ahora" },
    { id: `drop:${version}`, title: "Descartar" }
  );

  await sendPreview(
    settings,
    await downloadLink(filesOf(ready).image),
    `${text} Si quieres cambiar algo o ponerle otra hora, escríbemelo.`,
    buttons
  );
}

async function schedule(
  settings: Settings,
  story: Story,
  moment: Date
) {
  const [claimed] = await update<Story>(
    "whatsapp_stories",
    {
      id: `eq.${story.id}`,
      render_token: `eq.${story.render_token}`,
      status: "eq.ready",
    },
    {
      status: "scheduled",
      publish_at: moment.toISOString(),
      updated_at: new Date().toISOString(),
    }
  );

  // Tocó el botón dos veces, o la historia cambió recién.
  if (!claimed) return;

  try {
    const { video } = filesOf(claimed);
    const media = await insert<{ id: string }>("media", {
      workspace_id: claimed.workspace_id,
      file_name: video.split("/").pop(),
      file_path: video,
      file_type: "video",
      mime_type: "video/mp4",
      file_size: await fileSize(video),
    });
    const post = await insert<{ id: string }>("posts", {
      workspace_id: claimed.workspace_id,
      media_id: media.id,
      title:
        claimed.kind === "menu"
          ? `Menú del día: ${claimed.main_course}`
          : "Foto enviada por WhatsApp",
      content: "",
      platform: "instagram",
      format: "story",
      status: "scheduled",
      scheduled_at: moment.toISOString(),
    });

    await update(
      "whatsapp_stories",
      { id: `eq.${claimed.id}` },
      { post_id: post.id }
    );
  } catch (error) {
    // No alcanzó a quedar en el calendario: vuelve a esperar su sí.
    await update(
      "whatsapp_stories",
      { id: `eq.${claimed.id}`, post_id: "is.null" },
      { status: "ready" }
    );
    throw error;
  }

  await sendText(
    settings,
    moment.getTime() <= Date.now()
      ? "Listo, la estoy publicando. Te aviso cuando salga."
      : `Listo, sale ${describe(moment, settings.timezone)}.`
  );
}

// Lee el día y la hora de la orden. Devuelve un texto si no se puede.
function readMoment(
  settings: Settings,
  order: Order,
  fallback: string | null
): Date | string | null {
  if (!order.hora && !order.fecha) return null;

  const { timezone } = settings;
  const now = localNow(timezone);
  const previous =
    fallback && localNow(timezone, new Date(fallback));
  const time =
    order.hora ?? (previous ? previous.time : null);

  if (!time) return "¿A qué hora la quieres?";

  const date =
    order.fecha ??
    (previous && previous.date > now.date
      ? previous.date
      : now.date);
  const moment = toUtc(date, time, timezone);

  if (moment.getTime() <= Date.now()) {
    return `Las ${time} de ${describeDate(
      date,
      now.date
    )} ya pasaron. Dime otra hora, o «ahora» para publicarla al tiro.`;
  }

  if (date > addDays(now.date, MAX_DAYS_AHEAD)) {
    return `Solo puedo programar hasta ${MAX_DAYS_AHEAD} días más adelante.`;
  }

  return moment;
}

async function handleButton(
  settings: Settings,
  id: string
) {
  const [action, storyId, token] = id.split(":");
  const story = await getOpenStory(settings.workspace_id);

  if (
    !story ||
    story.id !== storyId ||
    story.render_token !== token ||
    story.status !== "ready"
  ) {
    await sendText(
      settings,
      "Ese botón es de una historia anterior. Usa los de la última que te mandé."
    );
    return;
  }

  if (action === "drop") {
    await patchStory(story, { status: "cancelled" });
    await sendText(
      settings,
      "Descartada, no se publica nada."
    );
  } else if (action === "now") {
    await schedule(settings, story, new Date());
  } else if (isFuture(story.publish_at)) {
    await schedule(
      settings,
      story,
      new Date(story.publish_at!)
    );
  } else {
    await sendText(
      settings,
      "Esa hora ya pasó. Dime otra, o «ahora» para publicarla al tiro."
    );
  }
}

function missingDishes(story: Story) {
  return [
    story.starter === null && "la entrada",
    story.main_course === null && "el fondo",
    story.dessert === null && "el postre",
  ].filter((dish): dish is string => Boolean(dish));
}

const joinWords = (words: string[]) =>
  words.length > 1
    ? `${words.slice(0, -1).join(", ")} y ${words.at(-1)}`
    : words[0];

async function continueStory(
  settings: Settings,
  story: Story
) {
  if (story.kind === "menu") {
    const missing = missingDishes(story);

    if (missing.length > 0) {
      await sendText(
        settings,
        `Anotado. Me falta ${joinWords(
          missing
        )}. Si hoy no hay, dímelo también.`
      );
      return;
    }
  }

  await sendText(settings, "Dame un momento, la estoy armando.");
  await showPreview(settings, story);
}

function defaultMoment(settings: Settings) {
  const { timezone, story_at } = settings;
  const moment = toUtc(
    localNow(timezone).date,
    story_at.slice(0, 5),
    timezone
  );

  return moment.getTime() > Date.now()
    ? moment.toISOString()
    : null;
}

async function changeScheduled(
  settings: Settings,
  order: Order,
  scheduled: ScheduledPost[]
) {
  const post = scheduled[(order.numero ?? 0) - 1];

  if (!post) {
    await listScheduled(settings, scheduled);
    return;
  }

  // Si el publicador ya la tomó, es tarde para tocarla.
  const filter = {
    id: `eq.${post.id}`,
    status: "eq.scheduled",
    publish_started_at: "is.null",
  };
  const tooLate =
    "Esa ya se está publicando, no alcancé a cambiarla.";

  if (order.accion === "quitar_programada") {
    const changed = await update("posts", filter, {
      status: "draft",
    });

    if (changed.length > 0) {
      await update(
        "whatsapp_stories",
        { post_id: `eq.${post.id}` },
        { status: "cancelled" }
      );
    }

    await sendText(
      settings,
      changed.length > 0
        ? `Quité «${post.title}». Quedó como borrador en marketing-OS por si la quieres después.`
        : tooLate
    );
    return;
  }

  const moment = readMoment(
    settings,
    order,
    post.scheduled_at
  );

  if (!(moment instanceof Date)) {
    await sendText(
      settings,
      moment ?? `¿Para qué hora muevo «${post.title}»?`
    );
    return;
  }

  const changed = await update("posts", filter, {
    scheduled_at: moment.toISOString(),
  });

  await sendText(
    settings,
    changed.length > 0
      ? `Listo, «${post.title}» sale ${describe(
          moment,
          settings.timezone
        )}.`
      : tooLate
  );
}

async function listScheduled(
  settings: Settings,
  scheduled: ScheduledPost[]
) {
  await sendText(
    settings,
    scheduled.length === 0
      ? "No hay nada programado."
      : [
          "Esto está programado:",
          ...scheduled.map(
            (post, index) =>
              `${index + 1}. ${post.title}, ${describe(
                post.scheduled_at,
                settings.timezone
              )}`
          ),
        ].join("\n")
  );
}

async function pause(
  settings: Settings,
  until: string | null
) {
  await update(
    "whatsapp_settings",
    { workspace_id: `eq.${settings.workspace_id}` },
    { paused_until: until }
  );
}

async function savePhoto(
  settings: Settings,
  image: NonNullable<IncomingMessage["image"]>
) {
  const extension = PHOTO_TYPES[image.mime_type];

  if (!extension) return null;

  const path = `${settings.workspace_id}/whatsapp/foto-${crypto.randomUUID()}.${extension}`;

  await saveFile(
    path,
    image.mime_type,
    await downloadPhoto(image.id)
  );

  return path;
}

export async function handleMessage(
  settings: Settings,
  message: IncomingMessage
) {
  const button = message.interactive?.button_reply?.id;

  if (button) {
    await handleButton(settings, button);
    return;
  }

  const text = messageText(message);
  const photo = message.image
    ? await savePhoto(settings, message.image)
    : null;

  if (message.image && !photo) {
    await sendText(
      settings,
      "No pude leer esa foto. Mándamela en JPG o PNG."
    );
    return;
  }

  if (!text && !photo) {
    await sendText(
      settings,
      "Por ahora solo entiendo texto y fotos."
    );
    return;
  }

  const open = await getOpenStory(settings.workspace_id);

  // Una foto sola: fondo del menú que se está armando, o historia aparte.
  if (!text) {
    await continueStory(
      settings,
      await saveStory(settings, {
        photo_path: photo,
        ...(open ? {} : { kind: "photo" }),
      })
    );
    return;
  }

  const [scheduled, history] = await Promise.all([
    getScheduled(settings.workspace_id),
    select<{ direction: string; body: string }>(
      "whatsapp_messages",
      {
        workspace_id: `eq.${settings.workspace_id}`,
        id: `neq.${message.id}`,
        select: "direction,body",
        order: "created_at.desc",
        limit: "6",
      }
    ),
  ]);
  const order = await understand(settings, text, {
    hasPhoto: photo !== null,
    open,
    scheduled,
    history: history.reverse(),
  });

  switch (order.accion) {
    case "ver_programadas":
      return listScheduled(settings, scheduled);

    case "quitar_programada":
    case "mover_programada":
      return changeScheduled(settings, order, scheduled);

    case "sin_menu": {
      const { date } = localNow(settings.timezone);

      if (open?.kind === "menu") {
        await patchStory(open, { status: "cancelled" });
      }

      await update(
        "whatsapp_settings",
        { workspace_id: `eq.${settings.workspace_id}` },
        { last_asked_on: date }
      );
      return sendText(
        settings,
        "Entendido, hoy no hay historia del menú."
      );
    }

    case "pausar": {
      const { date } = localNow(settings.timezone);

      if (!order.fecha || order.fecha <= date) {
        return sendText(
          settings,
          "¿Hasta qué día no te pregunto?"
        );
      }

      await pause(settings, order.fecha);
      return sendText(
        settings,
        `Entendido. Te vuelvo a preguntar ${describeDate(
          order.fecha,
          date
        )}.`
      );
    }

    case "reanudar":
      await pause(settings, null);
      return sendText(
        settings,
        `Listo, te pregunto todos los días a las ${settings.ask_at.slice(
          0,
          5
        )}.`
      );

    case "descartar":
      if (!open) {
        return sendText(
          settings,
          "No hay ninguna historia armándose. Si quieres sacar una programada, pregúntame qué hay programado."
        );
      }

      await patchStory(open, { status: "cancelled" });
      return sendText(
        settings,
        "Descartada, no se publica nada."
      );

    case "menu":
    case "historia_foto":
      if (
        order.accion === "menu" ||
        photo ||
        open?.photo_path
      ) {
        return prepare(settings, order, open, photo);
      }

      return sendText(settings, "Mándame la foto.");

    case "confirmar":
    case "publicar_ahora":
    case "cambiar_hora":
      if (photo) {
        return prepare(settings, order, open, photo);
      }

      return approve(settings, order, open);

    default:
      if (photo) {
        return prepare(settings, order, open, photo);
      }

      return sendText(settings, HELP);
  }
}

async function prepare(
  settings: Settings,
  order: Order,
  open: Story | null,
  photo: string | null
) {
  const isMenu =
    order.accion === "menu" ||
    (open?.kind === "menu" &&
      order.accion !== "historia_foto");
  const moment = readMoment(
    settings,
    order,
    open?.publish_at ?? null
  );

  // Con una hora que no sirve igual se arma: la hora se corrige después.
  if (typeof moment === "string") {
    await sendText(settings, moment);
  }

  const dishes = {
    starter: order.entrada,
    main_course: order.fondo || null,
    dessert: order.postre,
    price: order.precio,
  };
  const story = await saveStory(settings, {
    kind: isMenu ? "menu" : "photo",
    ...Object.fromEntries(
      Object.entries(isMenu ? dishes : {}).filter(
        ([, value]) => value !== null
      )
    ),
    ...(photo ? { photo_path: photo } : {}),
    ...(moment instanceof Date
      ? { publish_at: moment.toISOString() }
      : isMenu && !open?.publish_at
        ? { publish_at: defaultMoment(settings) }
        : {}),
  });

  await continueStory(settings, story);
}

async function approve(
  settings: Settings,
  order: Order,
  open: Story | null
) {
  if (!open) {
    await sendText(
      settings,
      "No hay ninguna historia esperando tu sí. Mándame el menú o una foto y la armo."
    );
    return;
  }

  const moment =
    order.accion === "publicar_ahora"
      ? new Date()
      : readMoment(settings, order, open.publish_at);

  if (typeof moment === "string") {
    await sendText(settings, moment);
    return;
  }

  if (open.status !== "ready") {
    const waiting =
      open.status === "rendering" &&
      Date.now() - new Date(open.updated_at).getTime() <
        RENDER_LIMIT_MS + 20_000;

    if (moment && order.accion !== "publicar_ahora") {
      open = await patchStory(open, {
        publish_at: moment.toISOString(),
      });
    }

    if (waiting) {
      await sendText(
        settings,
        "Todavía la estoy armando. Apenas te la muestre, dime que sí."
      );
    } else {
      await continueStory(settings, open);
    }
    return;
  }

  if (moment) {
    await schedule(settings, open, moment);
  } else if (isFuture(open.publish_at)) {
    await schedule(
      settings,
      open,
      new Date(open.publish_at!)
    );
  } else {
    await sendText(
      settings,
      "¿A qué hora la publico? También puedes decirme «ahora»."
    );
  }
}

// Lo llama el cron cada pocos minutos.
export async function runTick() {
  const rows = await select<Settings>("whatsapp_settings", {
    enabled: "is.true",
  });
  const done: string[] = [];

  for (const settings of rows) {
    try {
      if (await askIfDue(settings)) done.push("pregunta");
      done.push(...(await reportResults(settings)));
    } catch (error) {
      console.error("tick", settings.workspace_id, error);
      done.push("error");
    }
  }

  return done;
}

const minutes = (time: string) =>
  Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

async function askIfDue(settings: Settings) {
  const { date, time } = localNow(settings.timezone);
  const late = minutes(time) - minutes(settings.ask_at);

  if (
    late < 0 ||
    late >= 60 ||
    settings.last_asked_on === date ||
    (settings.paused_until && date < settings.paused_until)
  ) {
    return false;
  }

  // Se marca antes de escribirle, para no preguntar dos veces.
  const claimed = await update(
    "whatsapp_settings",
    {
      workspace_id: `eq.${settings.workspace_id}`,
      last_asked_on: settings.last_asked_on
        ? `eq.${settings.last_asked_on}`
        : "is.null",
    },
    { last_asked_on: date }
  );

  if (claimed.length === 0) return false;

  // Un borrador de otro día no se mezcla con el menú de hoy.
  const startOfDay = toUtc(
    date,
    "00:00",
    settings.timezone
  ).toISOString();

  await update(
    "whatsapp_stories",
    {
      workspace_id: `eq.${settings.workspace_id}`,
      status: "in.(collecting,rendering,ready)",
      updated_at: `lt.${startOfDay}`,
    },
    { status: "cancelled" }
  );

  // Si ya mandó el menú por su cuenta, no hace falta preguntar.
  const today = await select<Story>("whatsapp_stories", {
    workspace_id: `eq.${settings.workspace_id}`,
    kind: "eq.menu",
    status: "neq.cancelled",
    created_at: `gte.${startOfDay}`,
    limit: "1",
  });

  if (today.length > 0) return false;

  try {
    await askMenu(settings);
    return true;
  } catch (error) {
    await update(
      "whatsapp_settings",
      { workspace_id: `eq.${settings.workspace_id}` },
      { last_asked_on: settings.last_asked_on }
    );
    throw error;
  }
}

async function reportResults(settings: Settings) {
  const stories = await select<
    Story & {
      post: {
        title: string;
        status: string;
        publish_error: string | null;
      };
    }
  >("whatsapp_stories", {
    workspace_id: `eq.${settings.workspace_id}`,
    status: "eq.scheduled",
    select:
      "*,post:posts!inner(title,status,publish_error)",
    "post.status": "in.(published,failed)",
  });
  const done: string[] = [];

  for (const { id, post } of stories) {
    const [claimed] = await update(
      "whatsapp_stories",
      { id: `eq.${id}`, status: "eq.scheduled" },
      { status: post.status }
    );

    // Fuera de la ventana de 24 horas no se le puede escribir gratis.
    if (!claimed || !isWindowOpen(settings)) continue;

    await sendText(
      settings,
      post.status === "published"
        ? `Ya salió en Instagram: «${post.title}».`
        : `No se pudo publicar «${post.title}». ${
            post.publish_error ?? ""
          }`.trim()
    );
    done.push(post.status);
  }

  return done;
}
