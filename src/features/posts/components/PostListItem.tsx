import { useState } from "react";

import { Button } from "@/components/ui/button";
import { PostScheduler } from "@/features/calendar/components/PostScheduler";

import { PostThumbnail } from "./PostThumbnail";

import type { Post } from "../types/post";

const platformLabels: Record<Post["platform"], string> = {
  instagram: "Instagram",
  facebook: "Facebook",
  whatsapp: "WhatsApp",
};

function formatDate(value: string) {
  return new Intl.DateTimeFormat("es-CL", {
    day: "numeric",
    month: "long",
  }).format(new Date(value));
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat("es-CL", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

// Lo primero que se lee en cada fila: si sale, cuándo.
function getHeadline(post: Post) {
  if (post.status === "scheduled") {
    return post.scheduled_at
      ? formatTime(post.scheduled_at)
      : "Sin hora";
  }

  if (post.status === "published") {
    return post.published_at
      ? `Salió el ${formatDate(post.published_at)}, ${formatTime(post.published_at)}`
      : "Publicada";
  }

  if (post.status === "failed") {
    return post.scheduled_at
      ? `No salió el ${formatDate(post.scheduled_at)}, ${formatTime(post.scheduled_at)}`
      : "No salió";
  }

  return "No se va a publicar";
}

interface Props {
  post: Post;
  instagramConnected: boolean;
  busy: boolean;
  publishing: boolean;
  onPreview(): void;
  onSchedule(scheduledAt: string): Promise<unknown>;
  onUnschedule(): void;
  onPublish(mediaType: "feed" | "stories"): void;
  onCarousel(): void;
  onEdit(): void;
  onDuplicate(): void;
  onMarkPublished(): void;
  onMarkDraft(): void;
  onDelete(): void;
}

export function PostListItem({
  post,
  instagramConnected,
  busy,
  publishing,
  onPreview,
  onSchedule,
  onUnschedule,
  onPublish,
  onCarousel,
  onEdit,
  onDuplicate,
  onMarkPublished,
  onMarkDraft,
  onDelete,
}: Props) {
  const [scheduling, setScheduling] = useState(false);
  const [showMore, setShowMore] = useState(false);

  const photo = post.menu?.media ?? post.media;
  const isStory = post.format === "story";
  const isInstagram = post.platform === "instagram";
  const editable =
    post.status === "draft" || post.status === "failed";
  const canPublish =
    instagramConnected &&
    isInstagram &&
    post.status !== "published";

  async function handleSchedule(scheduledAt: string) {
    await onSchedule(scheduledAt);
    setScheduling(false);
  }

  return (
    <li className="flex gap-4 rounded-xl border bg-card p-4 shadow-xs">
      <PostThumbnail filePath={photo?.file_path ?? null} />

      <div className="min-w-0 flex-1 space-y-3">
        <div>
          <p
            className={
              post.status === "scheduled"
                ? "text-xl font-semibold tabular-nums"
                : post.status === "failed"
                  ? "text-sm font-medium text-destructive"
                  : "text-sm font-medium text-muted-foreground"
            }
          >
            {getHeadline(post)}
          </p>

          <p className="break-words font-medium">
            {post.title}
          </p>

          <p className="text-sm text-muted-foreground">
            {isStory ? "Historia de " : ""}
            {platformLabels[post.platform]}
            {post.status === "draft" &&
              ` · creada el ${formatDate(post.created_at)}`}
          </p>

          {post.content && (
            <p className="mt-1 line-clamp-2 text-sm text-foreground/90">
              {post.content}
            </p>
          )}

          {post.publish_error && editable && (
            <p className="mt-1 text-sm text-destructive">
              {post.publish_error}
            </p>
          )}

          {post.publish_error &&
            post.status === "scheduled" && (
              <p className="mt-1 text-sm text-destructive">
                Falló el último intento: {post.publish_error}
              </p>
            )}

          {post.status === "scheduled" &&
            (!instagramConnected || !photo) && (
              <p className="mt-1 text-sm text-warning-foreground">
                {!photo
                  ? "No saldrá sola: le falta la foto."
                  : "No saldrá sola: conecta Instagram."}
              </p>
            )}
        </div>

        <div className="flex flex-wrap gap-2">
          {isInstagram && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={onPreview}
            >
              Ver
            </Button>
          )}

          {post.status !== "published" && (
            <Button
              variant="outline"
              disabled={busy}
              aria-expanded={scheduling}
              onClick={() => setScheduling(!scheduling)}
            >
              {post.status === "scheduled"
                ? "Cambiar hora"
                : "Programar"}
            </Button>
          )}

          {post.status === "scheduled" && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={onUnschedule}
            >
              No publicar
            </Button>
          )}

          <Button
            variant="ghost"
            disabled={busy}
            aria-expanded={showMore}
            onClick={() => setShowMore(!showMore)}
          >
            {showMore ? "Menos opciones" : "Más opciones"}
          </Button>
        </div>

        {scheduling && (
          <PostScheduler
            initialValue={
              post.status === "scheduled"
                ? (post.scheduled_at ?? undefined)
                : undefined
            }
            label="Guardar"
            savingLabel="Guardando..."
            disabled={busy}
            onSchedule={handleSchedule}
          />
        )}

        {showMore && (
          <div className="flex flex-wrap gap-2 border-t pt-3">
            {canPublish && photo && !isStory && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => onPublish("feed")}
              >
                Publicar ahora
              </Button>
            )}

            {canPublish && photo && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => onPublish("stories")}
              >
                {isStory
                  ? "Publicar ahora"
                  : "Publicar como historia"}
              </Button>
            )}

            {canPublish && !isStory && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={onCarousel}
              >
                Publicar carrusel
              </Button>
            )}

            {editable && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={onEdit}
              >
                Editar
              </Button>
            )}

            <Button
              variant="outline"
              disabled={busy}
              onClick={onDuplicate}
            >
              Duplicar
            </Button>

            {post.status === "draft" && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={onMarkPublished}
              >
                Ya la publiqué yo
              </Button>
            )}

            {(post.status === "published" ||
              post.status === "failed") && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={onMarkDraft}
              >
                Pasar a borrador
              </Button>
            )}

            {editable && (
              <Button
                variant="destructive"
                disabled={busy}
                onClick={onDelete}
              >
                Eliminar
              </Button>
            )}
          </div>
        )}

        {publishing && (
          <p className="text-sm text-muted-foreground">
            Publicando en Instagram...
          </p>
        )}
      </div>
    </li>
  );
}
