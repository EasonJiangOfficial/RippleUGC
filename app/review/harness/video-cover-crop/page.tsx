"use client";

import { notFound, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { VideoCoverPicker } from "@/components/posts/VideoCoverPicker";

/**
 * Visual harness for the cover picker's ZOOM AND POSITION controls.
 * Gated out of production, like every other /review/harness route.
 *
 * The picker talks to the real `/api/videos/[id]/cover` and
 * `/api/videos/[id]/filmstrip`, so this page needs a signed-in session that
 * OWNS the video — it is a real capture of the real feature, not a mock.
 *
 * ?videoId=<id>   the video to frame a cover for
 */
function Inner() {
  if (process.env.NODE_ENV === "production") notFound();

  const videoId = useSearchParams().get("videoId");

  return (
    <div className="min-h-[100dvh] bg-[var(--background)] px-6 py-8 text-themed">
      <div className="mx-auto max-w-md space-y-4" data-testid="cover-crop-harness">
        <h1 className="text-xl font-bold">Cover image, zoom and position</h1>
        {videoId ? (
          <VideoCoverPicker videoId={videoId} />
        ) : (
          <p className="text-sm text-themed-dim">Pass ?videoId=&lt;id&gt;.</p>
        )}
      </div>
    </div>
  );
}

export default function VideoCoverCropHarness() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
