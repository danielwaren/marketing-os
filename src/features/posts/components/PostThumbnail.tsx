import { useEffect, useState } from "react";
import { ImageOff } from "lucide-react";

import { supabase } from "@/lib/supabase";

interface Props {
  filePath: string | null;
}

export function PostThumbnail({ filePath }: Props) {
  const [url, setUrl] = useState("");

  useEffect(() => {
    let active = true;

    setUrl("");

    async function load() {
      if (!filePath) return;

      const { data } = await supabase.storage
        .from("media")
        .createSignedUrl(filePath, 3600);

      if (active && data?.signedUrl) {
        setUrl(data.signedUrl);
      }
    }

    load();

    return () => {
      active = false;
    };
  }, [filePath]);

  const isVideo =
    filePath !== null &&
    /\.(mp4|mov|m4v)$/i.test(filePath);

  return (
    <div className="flex h-24 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground">
      {!filePath && (
        <ImageOff className="size-5" aria-label="Sin foto" />
      )}

      {/* #t=0.1 hace que el teléfono muestre el primer cuadro. */}
      {url && isVideo && (
        <video
          src={`${url}#t=0.1`}
          preload="metadata"
          muted
          playsInline
          aria-hidden="true"
          className="size-full object-cover"
        />
      )}

      {url && !isVideo && (
        <img
          src={url}
          alt=""
          loading="lazy"
          className="size-full object-cover"
        />
      )}
    </div>
  );
}
