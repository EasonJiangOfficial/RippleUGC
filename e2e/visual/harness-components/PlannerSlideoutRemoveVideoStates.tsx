"use client";

/**
 * Visual harness for the REAL `components/posts/PlannerSlideout.tsx` — the
 * defect-2 fix (Grok PR #1156-#1160 review): "Remove uploaded video" (the
 * rehydrated-upload card's X, blank-draft mode) used to only clear LOCAL
 * state — the video stayed attached server-side, and since #1160's
 * early-attach mints a public review link the moment the upload finishes,
 * the review URL kept resolving live even after the UI showed no video. The
 * fix makes the X button actually PATCH `videoId: null` and clear the
 * review-link surface from the response.
 *
 * This harness renders the REAL component (imported, not copied) with a
 * blank-draft post (zero targets) that already has a video attached AND an
 * ACTIVE review link — exactly the state #1160's early-attach produces.
 * `window.fetch` is stubbed for the handful of endpoints the mounted tree
 * touches; nothing here reaches a real endpoint or the (production)
 * database. The capture script drives a real click on the real X button
 * and screenshots before/after — the video card AND the review-link section
 * must both be gone afterward, not just the local video state.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

const POST_ID = "harness-post-video-remove";
const REVIEW_URL = "https://ripple.example.invalid/review/harness-token-abc123";

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

/** Mutable so a PATCH can affect what a later GET (refetchExistingPost) sees —
 *  mirrors the real server round trip the fix depends on. */
function makeFixturePost(videoAttached: boolean) {
  return {
    id: POST_ID,
    description: "New gear unboxing — first look",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
    createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    warmupScheduled: false,
    video: videoAttached
      ? {
          id: "harness-video-1",
          filename: "unboxing-final-cut.mp4",
          sizeBytes: "104857600",
          mimeType: "video/mp4",
        }
      : null,
    videoUrl: null,
    campaign: { id: "camp-1", name: "Main Program", color: "#3b82f6" },
    // Zero targets → isBlankDraftMode → renders the upload form (the X
    // button + review-link surface under test) instead of the full-edit view.
    targets: [],
    totalViews: 0,
    revenue: null,
    logs: [],
    reviewLink: videoAttached
      ? { state: "ACTIVE" as const, url: REVIEW_URL, expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() }
      : { state: "NONE" as const, url: null, expiresAt: null },
  };
}

function installStubFetch() {
  // Server-side truth this harness's stub stands in for — a real PATCH
  // videoId:null nulls both columns together, which is exactly what makes
  // the fix work (see app/api/posts/[id]/route.ts).
  let fixturePost = makeFixturePost(true);

  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : (input as Request).url ?? input,
    );
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.includes("/api/user/plan")) return jsonResponse({ isPro: true });

    if (url.includes(`/api/posts/${POST_ID}`)) {
      if (method === "GET") return jsonResponse(fixturePost);
      if (method === "PATCH") {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (Object.prototype.hasOwnProperty.call(body, "videoId") && body.videoId === null) {
          // The real route.ts fix: nulling videoId also collapses the
          // review-link surface. Mutate the shared fixture so the
          // component's OWN follow-up refetchExistingPost (a GET) sees the
          // same post-removal state, not the original.
          fixturePost = makeFixturePost(false);
          return jsonResponse({ ...fixturePost });
        }
        // Any other field patch (autosave: description/script/hashtags/
        // campaign) — merge and echo, no removal.
        fixturePost = { ...fixturePost, ...body };
        return jsonResponse({ ...fixturePost });
      }
    }

    // Any other endpoint (presign, drive, retry-target, etc.) is not driven
    // by this harness — a benign empty 200 rather than a real network call.
    return jsonResponse({});
  }) as typeof fetch;
}

export function PlannerSlideoutRemoveVideoStates() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  const session = {
    user: {
      id: "harness-creator",
      name: "Harness Creator",
      email: "harness-creator@example.invalid",
    },
    expires: "2099-01-01T00:00:00.000Z",
  };

  return (
    <SessionProvider session={session as never}>
      <ToastProvider>
        <div className="min-h-screen surface-page">
          <PlannerSlideout
            open
            onClose={() => {}}
            campaignId="camp-1"
            campaignName="Main Program"
            campaignColor="#3b82f6"
            campaignAccounts={[
              {
                id: "acct-1",
                platform: "INSTAGRAM",
                username: "harness_creator",
                boostedFacebookCrosspost: null, tokenExpiresAt: null,
              },
            ]}
            prefillDate={new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString()}
            existingPostId={POST_ID}
            onPostCreated={() => {}}
            onPostUpdated={() => {}}
          />
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
