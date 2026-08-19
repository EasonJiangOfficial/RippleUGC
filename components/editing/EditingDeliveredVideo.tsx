"use client";

/**
 * Plays the finished cut.
 *
 * ⚠️ THROUGH THE EXISTING DELIVERY ENDPOINT, NOT A NEW ONE. The delivered file
 * lives in private storage and is only reachable through a signed URL, which
 * `GET /api/editing/requests/[id]/delivery` already mints for the Download
 * button. Playing it is the same call - so ONE route decides who may see a
 * delivery, not two.
 *
 * The URL is fetched on OPEN rather than with the list: signed URLs expire,
 * and minting one per block on every page load would both leak them into a
 * list nobody clicked and spend the presign budget on videos nobody watches.
 */
import { useEffect, useState } from "react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { resolveDeliveryUrl } from "@/components/editing/editing-api";

export function EditingDeliveredVideo({ requestId }: { requestId: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setUrl(null);
    setFailed(false);
    void resolveDeliveryUrl(requestId).then((next) => {
      if (!live) return;
      if (next) setUrl(next);
      else setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [requestId]);

  if (failed) {
    return (
      <p className="text-sm text-themed-muted" data-testid="editing-delivery-unavailable">
        This cut could not be loaded right now. Try the download button, or
        refresh the page.
      </p>
    );
  }

  if (!url) {
    return (
      <div className="flex items-center justify-center py-10">
        <RippleLoader label="Loading the cut" />
      </div>
    );
  }

  return (
    // eslint-disable-next-line jsx-a11y/media-has-caption
    <video
      src={url}
      controls
      playsInline
      preload="metadata"
      data-testid="editing-delivered-video"
      className="max-h-[420px] w-full rounded-lg bg-black"
    />
  );
}
