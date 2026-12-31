// Arma la historia (imagen y video de 15 s con música lofi) que se pide por
// WhatsApp. Las funciones de Supabase no pueden correr ffmpeg; esta sí.
//
// No recibe datos ni enlaces de afuera: solo el id del pedido y su clave de
// un uso. Con eso le pide a Supabase qué armar y dónde guardarlo.
import { Resvg } from "@resvg/resvg-js";
import ffmpegPath from "ffmpeg-static";
import { execFile } from "node:child_process";
import {
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const ASSETS = join(process.cwd(), "api", "_historia");
const UUID = /^[0-9a-f-]{36}$/;

const FONTS = [
  "Bricolage-700.ttf",
  "Bricolage-800.ttf",
  "DMSans-400.ttf",
].map((name) => join(ASSETS, name));

const MUSIC = [
  "austral",
  "base",
  "fogon",
  "lluvia",
  "muelle",
  "neblina",
  "noche",
];

export interface MenuPoster {
  starter: string | null;
  mainCourse: string;
  dessert: string | null;
  // Línea bajo el título, por ejemplo "13:00 a 16:00 · $11.000".
  details: string;
  extras: string | null;
  handle: string | null;
}

interface RenderJob {
  menu: MenuPoster | null;
  photoUrl: string | null;
  // Número que cambia cada día, para ir variando la música.
  day: number;
  imageUpload: string;
  videoUpload: string;
}

const escapeXml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

interface TextStyle {
  size: number;
  weight?: number;
  spacing?: number;
  family?: string;
}

function textElement(
  text: string,
  y: number,
  { size, weight = 700, spacing = 0, family }: TextStyle
) {
  // El espaciado también se suma tras la última letra: se compensa la mitad.
  const x = 540 + (spacing * size) / 2;

  return `<text x="${x}" y="${y}" text-anchor="middle" fill="#fff" font-family="${
    family ?? "Bricolage Grotesque"
  }" font-weight="${weight}" font-size="${size}" letter-spacing="${
    spacing * size
  }">${escapeXml(text)}</text>`;
}

function toSvg(content: string) {
  return new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920">${content}</svg>`,
    {
      font: {
        fontFiles: FONTS,
        loadSystemFonts: false,
        defaultFontFamily: "Bricolage Grotesque",
      },
    }
  );
}

function textWidth(text: string, style: TextStyle) {
  return (
    toSvg(textElement(text, 900, style)).getBBox()
      ?.width ?? 0
  );
}

const MAX_WIDTH = 940;

// En una línea si cabe con letra de buen tamaño; si no, en dos parejas.
// Achica la letra antes que cortar el texto.
export function fitText(
  text: string,
  size: number,
  { spacing = 0, minOneLine = size * 0.82 } = {}
): { lines: string[]; style: TextStyle } {
  const clean = text.trim().replace(/\s+/g, " ");
  const words = clean.split(" ");
  const base = textWidth(clean, { size, spacing });
  const oneLine = Math.min(
    size,
    Math.floor((size * MAX_WIDTH) / base)
  );

  if (oneLine >= minOneLine || words.length === 1) {
    return {
      lines: [clean],
      style: { size: oneLine, spacing },
    };
  }

  let best = { lines: [clean], width: Infinity };

  for (let cut = 1; cut < words.length; cut++) {
    const lines = [
      words.slice(0, cut).join(" "),
      words.slice(cut).join(" "),
    ];
    const width = Math.max(
      ...lines.map((line) =>
        textWidth(line, { size, spacing })
      )
    );

    if (width < best.width) best = { lines, width };
  }

  return {
    lines: best.lines,
    style: {
      size: Math.min(
        size,
        Math.floor((size * MAX_WIDTH) / best.width)
      ),
      spacing,
    },
  };
}

// Mismo diseño que la plantilla "Menú del día" del Canva del hostal.
export function menuOverlay(menu: MenuPoster) {
  const parts = [
    '<rect width="1080" height="1920" fill="#000" fill-opacity="0.5"/>',
    textElement("¡BUEN DÍA!", 208, {
      size: 50,
      spacing: 0.142,
    }),
    textElement("MENÚ", 380, { size: 134, weight: 800 }),
    textElement("DEL DÍA", 503, {
      size: 134,
      weight: 800,
    }),
  ];
  const details = fitText(menu.details.toUpperCase(), 50, {
    spacing: 0.1,
    minOneLine: 0,
  });

  parts.push(
    textElement(details.lines.join(" "), 630, details.style)
  );

  let y = 790;

  for (const [label, dish] of [
    ["ENTRADA", menu.starter],
    ["FONDO", menu.mainCourse],
    ["POSTRE", menu.dessert],
  ] as const) {
    if (!dish) continue;

    parts.push(
      textElement(label, y, { size: 34, spacing: 0.2 })
    );
    y += 70;

    const { lines, style } = fitText(dish, 58);

    for (const line of lines) {
      parts.push(textElement(line, y, style));
      y += style.size * 1.1;
    }

    y += 48;
  }

  if (menu.extras) {
    const { lines, style } = fitText(menu.extras, 42);

    y += 10;

    for (const line of lines) {
      parts.push(textElement(line, y, style));
      y += style.size * 1.2;
    }
  }

  if (menu.handle) {
    parts.push(
      textElement(`@${menu.handle}`, 1776, {
        size: 31,
        weight: 400,
        spacing: 0.107,
        family: "DM Sans",
      })
    );
  }

  return toSvg(parts.join("")).render().asPng();
}

async function ffmpeg(args: string[]) {
  if (!ffmpegPath) throw new Error("Falta ffmpeg.");

  await run(
    ffmpegPath,
    ["-hide_banner", "-loglevel", "error", "-y", ...args],
    { timeout: 90_000 }
  );
}

const COVER =
  "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920";

export async function renderStory(
  folder: string,
  job: Pick<RenderJob, "menu" | "day"> & {
    photo: Uint8Array | null;
  }
) {
  const image = join(folder, "historia.jpg");
  const video = join(folder, "historia.mp4");
  let photo = join(ASSETS, "fondo.jpg");

  if (job.photo) {
    photo = join(folder, "foto");
    await writeFile(photo, job.photo);
  }

  if (job.menu) {
    const overlay = join(folder, "texto.png");

    await writeFile(overlay, menuOverlay(job.menu));
    await ffmpeg([
      "-i", photo, "-i", overlay,
      "-filter_complex",
      `[0:v]${COVER}[b];[b][1:v]overlay=format=auto`,
      "-frames:v", "1", "-q:v", "2", image,
    ]);
  } else {
    // La foto entera, sobre una copia desenfocada que llena la pantalla.
    await ffmpeg([
      "-i", photo,
      "-filter_complex",
      `[0:v]split[a][c];[a]${COVER},gblur=sigma=40,eq=brightness=-0.15[b];[c]scale=1080:1920:force_original_aspect_ratio=decrease[f];[b][f]overlay=(W-w)/2:(H-h)/2`,
      "-frames:v", "1", "-q:v", "2", image,
    ]);
  }

  const music = MUSIC[Math.abs(job.day) % MUSIC.length];

  await ffmpeg([
    "-loop", "1", "-framerate", "30", "-i", image,
    "-i", join(ASSETS, "musica", `${music}.m4a`),
    "-t", "15",
    "-vf",
    "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
    "-c:v", "libx264", "-preset", "veryfast",
    "-tune", "stillimage", "-crf", "20",
    "-profile:v", "high", "-level", "4.0", "-g", "60",
    "-colorspace", "bt709", "-color_primaries", "bt709",
    "-color_trc", "bt709", "-color_range", "tv",
    "-c:a", "copy", "-movflags", "+faststart", video,
  ]);

  return { image, video };
}

async function upload(
  url: string,
  path: string,
  type: string
) {
  const response = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": type },
    body: await readFile(path),
  });

  if (!response.ok) {
    throw new Error(
      `No se pudo guardar ${type}: ${response.status}`
    );
  }
}

export async function POST(request: Request) {
  const { id, token } = (await request
    .json()
    .catch(() => ({}))) as {
    id?: string;
    token?: string;
  };

  if (!UUID.test(id ?? "") || !UUID.test(token ?? "")) {
    return Response.json(
      { error: "Pedido no válido." },
      { status: 400 }
    );
  }

  const response = await fetch(
    `${process.env.PUBLIC_SUPABASE_URL}/functions/v1/whatsapp`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-render-token": token!,
      },
      body: JSON.stringify({ id }),
    }
  );

  if (!response.ok) {
    return Response.json(
      { error: "Pedido no encontrado." },
      { status: 404 }
    );
  }

  const job = (await response.json()) as RenderJob;
  const folder = await mkdtemp(join(tmpdir(), "historia-"));

  try {
    let photo: Uint8Array | null = null;

    if (job.photoUrl) {
      const file = await fetch(job.photoUrl);

      if (!file.ok) {
        throw new Error("No se pudo leer la foto.");
      }

      photo = new Uint8Array(await file.arrayBuffer());
    }

    const { image, video } = await renderStory(folder, {
      ...job,
      photo,
    });

    await Promise.all([
      upload(job.imageUpload, image, "image/jpeg"),
      upload(job.videoUpload, video, "video/mp4"),
    ]);

    return Response.json({ ok: true });
  } catch (error) {
    console.error("historia", error);

    return Response.json(
      { error: "No se pudo armar la historia." },
      { status: 500 }
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

// Muestra para revisar una vista previa del repo (están protegidas por
// Vercel). En producción no existe.
export async function GET() {
  if (process.env.VERCEL_ENV === "production") {
    return new Response(null, { status: 404 });
  }

  const folder = await mkdtemp(join(tmpdir(), "historia-"));
  const startedAt = Date.now();

  try {
    const { image, video } = await renderStory(folder, {
      day: 0,
      photo: null,
      menu: {
        starter: "Carbonada",
        mainCourse: "Lomo de cerdo con puré",
        dessert: "Panqueques con dulce de frutilla",
        details: "13:00 a 16:00 · $11.000",
        extras: "Incluye jugo y pan amasado recién horneado",
        handle: "hostalmonchito",
      },
    });

    return Response.json({
      imageBytes: (await readFile(image)).length,
      videoBytes: (await readFile(video)).length,
      seconds: (Date.now() - startedAt) / 1000,
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
