"use client";

/**
 * Visual harness for task #129 — the REAL `app/posts/[id]/page.tsx` (the
 * post-detail page) showing the targetless-row display fix. Imported, not
 * copied, so what is screenshotted is the shipped page. Rendered under a
 * matching `[id]` dynamic segment so the real component's own `useParams()`
 * resolves the fixture id — see this route's `page.tsx`.
 *
 * The page drives itself entirely off `fetch(/api/posts/[id])`, so the stub
 * is installed DURING RENDER via `useState`'s once-only initializer.
 */
import { useState } from "react";
import PostDetailPage from "@/app/posts/[id]/page";

export const HARNESS_POST_ID = "harness-post-129";

function basePayload(overrides: Record<string, unknown> = {}) {
  return {
    id: HARNESS_POST_ID,
    description: "Ready to post, no destination account",
    script: null,
    hashtags: null,
    firstComment: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: "2099-07-28T15:00:00.000Z",
    createdAt: "2026-07-27T11:00:00.000Z",
    video: null,
    campaign: null,
    targets: [],
    logs: [],
    engagementSessions: [],
    totalViews: 0,
    revenue: null,
    videoUrl: null,
    transcript: null,
    transcribedAt: null,
    ...overrides,
  };
}

/** Production-incident shape: a finished video, zero targets. */
const PAYLOAD = basePayload({
  video: {
    id: "v1",
    filename: "clip-final.mp4",
    storagePath: "harness/clip-final.mp4",
    mimeType: "video/mp4",
    sizeBytes: "10485760",
  },
});

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function installStubFetch() {
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : String((input as Request).url ?? input);
    if (url.includes(`/api/posts/${HARNESS_POST_ID}`)) return jsonResponse(PAYLOAD);
    return jsonResponse({});
  }) as typeof fetch;
}

export function PostDetailTargetlessStatus() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  return <PostDetailPage />;
}
