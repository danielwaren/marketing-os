import { useEffect, useState } from "react";

import { PageHeader } from "@/components/common/PageHeader";
import { EmptyState } from "@/components/common/EmptyState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { useConfirm } from "@/hooks/useConfirm";

import { usePosts } from "../hooks/usePosts";
import { PostForm } from "./PostForm";
import { InstagramPostPreview } from "./InstagramPostPreview";
import { PostListItem } from "./PostListItem";

import { useDailyMenu } from "@/features/menu/hooks/useDailyMenu";
import { useInstagramConnection } from "@/features/instagram/hooks/useInstagramConnection";
import {
  publishInstagramCarousel,
  publishInstagramPost,
} from "@/features/instagram/services/instagram.service";
import { CarouselPickerDialog } from "@/features/instagram/components/CarouselPickerDialog";

import type {
  Post,
  PostStatus,
} from "../types/post";
import type { PostSchema } from "../schemas/post.schema";
import type {
  GeneratePostInput,
} from "@/features/ai/types/ai";
import {
  clearStashedSuggestion,
  readStashedSuggestion,
} from "@/features/dashboard/services/suggestions.service";
import type { SuggestionFormat } from "@/features/dashboard/services/suggestions.service";

const platformLabels: Record<Post["platform"], string> = {
  instagram: "Instagram",
  facebook: "Facebook",
  whatsapp: "WhatsApp",
};

const postFilters: Array<{
  value: PostStatus;
  label: string;
  empty: string;
}> = [
  {
    value: "scheduled",
    label: "Van a salir",
    empty: "No hay nada programado.",
  },
  {
    value: "draft",
    label: "Borradores",
    empty: "No hay borradores.",
  },
  {
    value: "published",
    label: "Publicadas",
    empty: "Todavía no se ha publicado nada.",
  },
  {
    value: "failed",
    label: "Con fallos",
    empty: "Ninguna publicación falló.",
  },
];

// Lo programado va por orden de salida; el resto, lo más nuevo primero.
function comparePosts(a: Post, b: Post) {
  if (a.status === "scheduled") {
    return (a.scheduled_at ?? "").localeCompare(
      b.scheduled_at ?? ""
    );
  }

  return (b.published_at ?? b.created_at).localeCompare(
    a.published_at ?? a.created_at
  );
}

function getDayLabel(post: Post) {
  if (post.status !== "scheduled") return "";
  if (!post.scheduled_at) return "Sin fecha";

  const date = new Date(post.scheduled_at);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);

  const label = new Intl.DateTimeFormat("es-CL", {
    weekday: "long",
    day: "numeric",
    month: "long",
  })
    .format(date)
    .replace(",", "");

  if (date.toDateString() === new Date().toDateString()) {
    return `Hoy, ${label}`;
  }

  if (date.toDateString() === tomorrow.toDateString()) {
    return `Mañana, ${label}`;
  }

  return label.charAt(0).toUpperCase() + label.slice(1);
}

function groupByDay(posts: Post[]) {
  const groups: Array<{ label: string; posts: Post[] }> = [];

  for (const post of posts) {
    const label = getDayLabel(post);
    const last = groups[groups.length - 1];

    if (last?.label === label) {
      last.posts.push(post);
    } else {
      groups.push({ label, posts: [post] });
    }
  }

  return groups;
}

export default function PostsPage() {
  const {
    workspace,
    posts,
    loading,
    create,
    update,
    remove,
    refresh,
  } = usePosts();

  const { confirm, dialog: confirmDialog } = useConfirm();

  const {
    menu,
  } = useDailyMenu();

  const { status: instagramStatus } =
    useInstagramConnection(workspace?.id ?? null);

  const instagramConnected =
    instagramStatus?.connected ?? false;

  const [publishing, setPublishing] =
    useState<{
      postId: string;
      mediaType: "feed" | "stories" | "carousel";
    } | null>(null);

  const [carouselPost, setCarouselPost] =
    useState<Post | null>(null);

  const [publishFeedback, setPublishFeedback] =
    useState<{
      type: "success" | "error";
      message: string;
    } | null>(null);

  const [creating, setCreating] =
    useState(false);

  const [editingPost, setEditingPost] =
    useState<Post | null>(null);

  const [previewPost, setPreviewPost] =
    useState<Post | null>(null);

  const [previewError, setPreviewError] =
    useState<string | null>(null);

  const [deletingPostId, setDeletingPostId] =
    useState<string | null>(null);

  const [duplicatingPostId, setDuplicatingPostId] =
    useState<string | null>(null);

  const [updatingStatusPostId, setUpdatingStatusPostId] =
    useState<string | null>(null);

  const [statusFilter, setStatusFilter] =
    useState<PostStatus | null>(null);

  const [searchQuery, setSearchQuery] =
    useState("");

  const [suggestedFormat, setSuggestedFormat] =
    useState<SuggestionFormat | null>(null);

  // Al llegar desde una sugerencia del dashboard, abre el editor
  // directamente y recuerda si se pidió un post o una historia.
  useEffect(() => {
    const stashed = readStashedSuggestion();

    if (stashed) {
      setSuggestedFormat(stashed.format);
      setCreating(true);
      clearStashedSuggestion();
    }
  }, []);

  if (loading) {
    return <p>Cargando...</p>;
  }

  async function handleCreate(data: PostSchema) {
    const result = await create(data);

    if (!result?.error) {
      setCreating(false);
      setSuggestedFormat(null);
      setStatusFilter("draft");
    }
  }

  async function handleUpdate(data: PostSchema) {
    if (!editingPost) return;

    const { error } = await update(
      editingPost.id,
      data
    );

    if (!error) {
      setEditingPost(null);
    }
  }

  async function handlePreviewNew(data: PostSchema) {
    const result = await create(data);

    if (result?.data) {
      setCreating(false);
      setSuggestedFormat(null);
      setPreviewError(null);
      setPreviewPost(result.data);
    }
  }

  async function handlePreviewEdit(data: PostSchema) {
    if (!editingPost) return;

    const { data: updated, error } = await update(
      editingPost.id,
      data
    );

    if (!error && updated) {
      setEditingPost(null);
      setPreviewError(null);
      setPreviewPost(updated);
    }
  }

  async function handlePreviewPublish(
    mediaType: "feed" | "stories"
  ) {
    if (!previewPost) return;

    // La Vista previa ya es el paso de revisión, así que no se pide una
    // segunda confirmación (además de evitar anidar dos diálogos).
    setPreviewError(null);

    const result = await performPublish(
      previewPost,
      mediaType
    );

    if (result?.error) {
      setPreviewError(result.error.message);
      return;
    }

    setPreviewPost(null);
  }

  async function handlePreviewSchedule(
    scheduledAt: string
  ) {
    if (!previewPost) return;

    setPreviewError(null);

    const result = await handleSchedule(
      previewPost.id,
      scheduledAt
    );

    if (result?.error) {
      setPreviewError(
        "No fue posible programar la publicación. Intenta de nuevo."
      );
      return;
    }

    setPreviewPost(null);
  }

  async function handleDelete(post: Post) {
    const confirmed = await confirm({
      title: "Eliminar borrador",
      description: `¿Eliminar el borrador "${post.title}"? Esta acción no se puede deshacer.`,
      confirmLabel: "Eliminar",
      variant: "destructive",
    });

    if (!confirmed) return;

    setDeletingPostId(post.id);

    await remove(post.id);

    setDeletingPostId(null);
  }

  async function handleStatusChange(
    postId: string,
    status: PostStatus
  ) {
    setUpdatingStatusPostId(postId);

    await update(
      postId,
      status === "published"
        ? {
            status,
            published_at: new Date().toISOString(),
            scheduled_at: null,
          }
        : {
            status,
            scheduled_at: null,
            published_at: null,
          }
    );

    setUpdatingStatusPostId(null);
  }

  async function handleSchedule(
    postId: string,
    scheduledAt: string
  ) {
    setUpdatingStatusPostId(postId);

    const result = await update(postId, {
      status: "scheduled",
      scheduled_at: scheduledAt,
    });

    setUpdatingStatusPostId(null);

    return result;
  }

  async function handleUnschedule(postId: string) {
    setUpdatingStatusPostId(postId);

    const result = await update(postId, {
      status: "draft",
      scheduled_at: null,
    });

    setPublishFeedback(
      result.error
        ? {
            type: "error",
            message:
              "No se pudo quitar. Sigue programada; intenta de nuevo.",
          }
        : {
            type: "success",
            message: "Ya no se va a publicar. Quedó en Borradores.",
          }
    );

    setUpdatingStatusPostId(null);
  }

  async function performPublish(
    post: Post,
    mediaType: "feed" | "stories"
  ) {
    if (!workspace) return;

    setPublishing({ postId: post.id, mediaType });
    setPublishFeedback(null);

    const result = await publishInstagramPost(
      workspace.id,
      post.id,
      mediaType
    );

    if (result.error) {
      setPublishFeedback({
        type: "error",
        message: result.error.message,
      });
    } else {
      setPublishFeedback({
        type: "success",
        message:
          mediaType === "stories"
            ? "Historia publicada en Instagram."
            : "Publicado en Instagram.",
      });

    }

    await refresh();

    setPublishing(null);

    return result;
  }

  // Usado por los botones de publicar directo en la tarjeta (sin vista
  // previa de por medio), así que sí pide confirmación.
  async function handlePublish(
    post: Post,
    mediaType: "feed" | "stories"
  ) {
    if (!workspace) return;

    const confirmed = await confirm({
      title:
        mediaType === "stories"
          ? "Publicar historia"
          : "Publicar en Instagram",
      description:
        mediaType === "stories"
          ? `¿Publicar "${post.title}" como historia de Instagram ahora?`
          : `¿Publicar "${post.title}" en Instagram ahora?`,
      confirmLabel: "Publicar",
    });

    if (!confirmed) return;

    await performPublish(post, mediaType);
  }

  async function handleConfirmCarousel(
    mediaIds: string[]
  ) {
    if (!workspace || !carouselPost) return;

    const post = carouselPost;

    const confirmed = await confirm({
      title: "Publicar carrusel",
      description: `¿Publicar "${post.title}" como carrusel de ${mediaIds.length} imágenes en Instagram ahora?`,
      confirmLabel: "Publicar",
    });

    if (!confirmed) return;

    setPublishing({
      postId: post.id,
      mediaType: "carousel",
    });
    setPublishFeedback(null);

    const result = await publishInstagramCarousel(
      workspace.id,
      post.id,
      mediaIds
    );

    if (result.error) {
      setPublishFeedback({
        type: "error",
        message: result.error.message,
      });
    } else {
      setPublishFeedback({
        type: "success",
        message: "Carrusel publicado en Instagram.",
      });

    }

    await refresh();

    setPublishing(null);
    setCarouselPost(null);
  }

  async function handleDuplicate(post: Post) {
    setDuplicatingPostId(post.id);

    const result = await create({
      menu_id: post.menu_id,
      title: `Copia de ${post.title}`,
      content: post.content,
      platform: post.platform,
    });

    if (!result?.error) {
      setStatusFilter("draft");
      setSearchQuery("");
    }

    setDuplicatingPostId(null);
  }

  const initialValues: PostSchema = {
    title: menu
      ? `Menú del ${new Intl.DateTimeFormat(
          "es-CL",
          { weekday: "long" }
        ).format(new Date())} - ${workspace?.name ?? "Hostal Monchito"}`
      : "",

    content: "",

    platform: "instagram",

    menu_id: menu?.id ?? null,
  };

  const generationContext:
    (
      Omit<GeneratePostInput, "platform" | "photo"> & {
        photoPath?: string | null;
      }
    ) | null =
      workspace && menu
        ? {
            workspace: {
              name: workspace.name,
              business_type:
                workspace.business_type,
              city: workspace.city,
              instagram_username:
                workspace.instagram_username,
              content_focus:
                workspace.content_focus,
              goal: workspace.goal,
            },
            menu: {
              starter: menu.starter,
              main_course: menu.main_course,
              dessert: menu.dessert,
              price: Number(menu.price),
            },
            photoPath:
              menu.media?.file_path ?? null,
          }
        : null;

  const normalizedSearchQuery = searchQuery
    .trim()
    .toLocaleLowerCase("es-CL");

  const countByStatus = (status: PostStatus) =>
    posts.filter((post) => post.status === status).length;

  const failedCount = countByStatus("failed");

  // Sin elegir pestaña, se abre lo que va a salir.
  const activeStatus: PostStatus =
    statusFilter ??
    (countByStatus("scheduled") > 0 ? "scheduled" : "draft");

  const filteredPosts = posts.filter((post) => {
    const matchesStatus = post.status === activeStatus;

    const searchableContent = [
      post.title,
      post.content,
      platformLabels[post.platform],
    ]
      .join(" ")
      .toLocaleLowerCase("es-CL");

    const matchesSearch =
      normalizedSearchQuery.length === 0 ||
      searchableContent.includes(
        normalizedSearchQuery
      );

    return matchesStatus && matchesSearch;
  }).sort(comparePosts);

  return (
    <div className="space-y-8">

      <PageHeader
        title="Publicaciones"
        description="Lo que va a salir, tus borradores y lo que ya se publicó."
        actions={
          !creating && !editingPost && (
            <Button
              onClick={() =>
                setCreating(true)
              }
            >
              Nueva publicación
            </Button>
          )
        }
      />

      {creating && suggestedFormat && (
        <div className="rounded-lg border border-warning/40 bg-warning/15 px-4 py-3 text-sm text-warning-foreground">
          {suggestedFormat === "story"
            ? "Estás creando una historia sugerida desde el banco de contenido. Recuerda adjuntar la foto sugerida al menú de hoy para publicarla."
            : "Estás creando un post sugerido desde el banco de contenido. Recuerda adjuntar la foto sugerida al menú de hoy para publicarlo."}
        </div>
      )}

      {creating && (
        <PostForm
          initialValues={initialValues}
          generationContext={generationContext}
          mode="create"
          onSubmit={handleCreate}
          onPreview={handlePreviewNew}
        />
      )}

      {editingPost && (
        <PostForm
          initialValues={{
            title: editingPost.title,
            content: editingPost.content,
            platform: editingPost.platform,
            menu_id: editingPost.menu_id,
          }}
          generationContext={generationContext}
          mode="edit"
          onSubmit={handleUpdate}
          onPreview={handlePreviewEdit}
        />
      )}

      {!creating &&
        !editingPost &&
        posts.length > 0 && (
          <div className="space-y-3">
            <Input
              type="search"
              value={searchQuery}
              onChange={(event) =>
                setSearchQuery(event.target.value)
              }
              placeholder="Buscar por título, contenido o plataforma"
              aria-label="Buscar publicaciones"
              className="max-w-xl"
            />

            <div
              className="flex flex-wrap gap-2"
              role="group"
              aria-label="Filtrar publicaciones"
            >
              {postFilters
                .filter(
                  (filter) =>
                    filter.value !== "failed" ||
                    failedCount > 0 ||
                    activeStatus === "failed"
                )
                .map((filter) => (
                <Button
                  key={filter.value}
                  aria-pressed={activeStatus === filter.value}
                  variant={
                    activeStatus === filter.value
                      ? "default"
                      : "outline"
                  }
                  onClick={() => {
                    setStatusFilter(filter.value);
                    setPublishFeedback(null);
                  }}
                >
                  {filter.label} ({countByStatus(filter.value)})
                </Button>
              ))}
            </div>

            {failedCount > 0 && activeStatus !== "failed" && (
              <p className="text-sm font-medium text-destructive">
                {failedCount === 1
                  ? "Una publicación no salió."
                  : `${failedCount} publicaciones no salieron.`}{" "}
                {failedCount === 1 ? "Mírala" : "Míralas"} en «Con
                fallos».
              </p>
            )}
          </div>
        )}

      {publishFeedback && (
        <p
          role="status"
          className={`text-sm font-medium ${
            publishFeedback.type === "success"
              ? "text-success"
              : "text-destructive"
          }`}
        >
          {publishFeedback.message}
        </p>
      )}

      {!creating && !editingPost &&
        posts.length === 0 && (
          <EmptyState
            title="No existen publicaciones"
            description="Crea tu primer borrador."
          />
        )}

      {!creating &&
        !editingPost &&
        posts.length > 0 &&
        filteredPosts.length === 0 && (
          <EmptyState
            title={
              normalizedSearchQuery
                ? "Sin resultados"
                : (postFilters.find(
                    (filter) => filter.value === activeStatus
                  )?.empty ?? "")
            }
            description={
              normalizedSearchQuery
                ? "Nada coincide con la búsqueda en esta pestaña."
                : "Revisa las otras pestañas o crea una nueva."
            }
          />
        )}

      {!creating &&
        !editingPost &&
        filteredPosts.length > 0 && (
          <div className="max-w-3xl space-y-6">
            {groupByDay(filteredPosts).map((group) => (
              <section
                key={group.label}
                className="space-y-3"
              >
                {group.label && (
                  <h2 className="font-heading text-base font-semibold">
                    {group.label}
                  </h2>
                )}

                <ul className="space-y-3">
                  {group.posts.map((post) => (
                    <PostListItem
                      key={post.id}
                      post={post}
                      instagramConnected={instagramConnected}
                      busy={
                        publishing?.postId === post.id ||
                        updatingStatusPostId === post.id ||
                        deletingPostId === post.id ||
                        duplicatingPostId === post.id
                      }
                      publishing={
                        publishing?.postId === post.id
                      }
                      onPreview={() => setPreviewPost(post)}
                      onSchedule={(scheduledAt) =>
                        handleSchedule(post.id, scheduledAt)
                      }
                      onUnschedule={() =>
                        handleUnschedule(post.id)
                      }
                      onPublish={(mediaType) =>
                        handlePublish(post, mediaType)
                      }
                      onCarousel={() => setCarouselPost(post)}
                      onEdit={() => setEditingPost(post)}
                      onDuplicate={() => handleDuplicate(post)}
                      onMarkPublished={() =>
                        handleStatusChange(post.id, "published")
                      }
                      onMarkDraft={() =>
                        handleStatusChange(post.id, "draft")
                      }
                      onDelete={() => handleDelete(post)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}

      <InstagramPostPreview
        post={previewPost}
        workspaceName={
          workspace?.name ?? "Tu negocio"
        }
        instagramUsername={
          workspace?.instagram_username ?? null
        }
        onClose={() => {
          setPreviewPost(null);
          setPreviewError(null);
        }}
        instagramConnected={instagramConnected}
        publishing={
          previewPost &&
          publishing?.postId === previewPost.id &&
          publishing.mediaType !== "carousel"
            ? publishing.mediaType
            : null
        }
        error={previewError}
        onPublish={
          previewPost?.status === "scheduled"
            ? undefined
            : handlePreviewPublish
        }
        onSchedule={handlePreviewSchedule}
      />

      <CarouselPickerDialog
        open={carouselPost !== null}
        publishing={
          publishing?.mediaType === "carousel"
        }
        onClose={() => setCarouselPost(null)}
        onConfirm={handleConfirmCarousel}
      />

      {confirmDialog}
    </div>
  );
}
