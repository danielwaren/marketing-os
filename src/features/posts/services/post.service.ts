import { supabase } from "@/lib/supabase";

import type {
  CreatePostDto,
  UpdatePostDto,
} from "../types/post";

const postSelect = `
  *,
  menu:menu_id (
    media:media_id (
      file_path,
      file_name
    )
  ),
  media:media_id (
    file_path,
    file_name
  )
`;

export async function getPosts(
  workspaceId: string
) {
  return await supabase
    .from("posts")
    .select(postSelect)
    .eq("workspace_id", workspaceId)
    .order("created_at", {
      ascending: false,
    });
}

export async function createPost(
  workspaceId: string,
  post: CreatePostDto
) {
  return await supabase
    .from("posts")
    .insert({
      workspace_id: workspaceId,
      menu_id: post.menu_id,
      media_id: post.media_id ?? null,
      title: post.title,
      content: post.content,
      platform: post.platform,
      format: post.format ?? null,
    })
    .select(postSelect)
    .single();
}

export async function updatePost(
  id: string,
  post: UpdatePostDto
) {
  return await supabase
    .from("posts")
    .update({
      ...post,
      // Al programar de nuevo, los intentos anteriores ya no cuentan.
      ...(post.status === "scheduled"
        ? {
            publish_attempts: 0,
            publish_started_at: null,
            publish_error: null,
          }
        : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .select(postSelect)
    .single();
}

export async function deletePost(
  id: string
) {
  return await supabase
    .from("posts")
    .delete()
    .eq("id", id);
}
