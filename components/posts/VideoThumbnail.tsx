"use client";

import { useEffect, useRef, useState } from "react";
import { Image as ImageIcon } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * Renders a video thumbnail for an uploaded Video.
 *
 * - If `preloadedUrl` (a stored JPEG thumbnail) exists → instant <img>.
 * - Otherwise → loads `/api/videos/[id]/stream` into a hidden <video>,
 *   captures the first frame to a JPEG, shows it immediately, AND uploads
 *   it to `/api/videos/[id]/thumb` so future loads are instant (server
 *   caches it as `thumbnailPath`). This is the same generation path the
 *   browser-upload flow uses; Drive-imported videos never run that flow,
 *   so this lazily backfills their thumbnails on first view.
 *
 * Shared by the grid PostCard and the Auto Poster table so both surfaces
 * generate-and-cache identically (component-reuse — single source of truth).
 */
export function VideoThumbnail({
  videoId,
  preloadedUrl,
}: {
  videoId: string;
  preloadedUrl?: string;
}) {
  const [thumbSrc, setThumbSrc] = useState(preloadedUrl || "");
  const [errored, setErrored] = useState(false);
  const attempted = useRef(false);

  useEffect(() => {
    // Already have a JPEG thumbnail or already attempted generation.
    if (preloadedUrl || attempted.current) return;
    attempted.current = true;

    const vid = document.createElement("video");
    vid.crossOrigin = "anonymous";
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = "auto";
    vid.src = `/api/videos/${videoId}/stream`;

    const timeout = setTimeout(() => {
      vid.src = "";
      setErrored(true);
    }, 15000);

    vid.onloadeddata = () => {
      clearTimeout(timeout);
      if (vid.videoWidth === 0) {
        setErrored(true);
        return;
      }
      try {
        const canvas = document.createElement("canvas");
        canvas.width = Math.min(vid.videoWidth, 320);
        canvas.height = Math.round(
          canvas.width * (vid.videoHeight / vid.videoWidth),
        );
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          setErrored(true);
          return;
        }
        ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (blob) => {
            vid.src = ""; // Stop downloading.
            if (!blob) {
              setErrored(true);
              return;
            }
            // Show it immediately, then persist in the background.
            setThumbSrc(URL.createObjectURL(blob));
            const fd = new FormData();
            fd.append("thumb", blob, "thumb.jpg");
            fetch(`/api/videos/${videoId}/thumb`, {
              method: "POST",
              body: fd,
            }).catch(() => {});
          },
          "image/jpeg",
          0.7,
        );
      } catch {
        vid.src = "";
        setErrored(true);
      }
    };

    vid.onerror = () => {
      clearTimeout(timeout);
      setErrored(true);
    };

    return () => {
      clearTimeout(timeout);
      vid.src = "";
    };
  }, [videoId, preloadedUrl]);

  if (thumbSrc) {
    return (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img
        src={thumbSrc}
        alt=""
        className="w-full h-full object-cover"
        loading="lazy"
        onError={() => {
          setThumbSrc("");
          setErrored(true);
        }}
      />
    );
  }

  // Generation failed / no frame — neutral icon (never an infinite spinner).
  if (errored) {
    return <ImageIcon className="w-4 h-4 text-themed-dim" />;
  }

  // Generating — brief spinner while the first frame decodes.
  return (
    <div className="w-full h-full flex items-center justify-center">
      <RippleLoader variant="inline" hideLabel label="Generating thumbnail" size={16} />
    </div>
  );
}
