"use client";

/**
 * Visual harness for the REAL `components/posts/PlannerSlideout.tsx`: a blank
 * planner draft with an empty caption, then a reference video attached from
 * the REAL picker. The stubbed attach route applies linkReferenceVideo's rule
 * (fill an EMPTY caption with the reference caption, hashtags stripped) and
 * returns it, so the capture shows whether the open form follows the server.
 *
 * Imported, not copied (fidelity level 3 in `e2e/visual/README.md`).
 * `window.fetch` is stubbed; nothing reaches a real endpoint or database.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

const POST_ID = "harness-post-reference-caption";
const REF_ID = "harness-ref-tyler";
const REF_CAPTION =
  "tyler fans why do we all do this 😭 #tylerthecreator #teamily #nyc";
const REF_CAPTION_STRIPPED = "tyler fans why do we all do this 😭";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
  } as unknown as Response;
}

const row = {
  description: "",
  script: null as string | null,
  referenceVideoId: null as string | null,
};

const CARD = {
  id: REF_ID,
  type: "TREND_VIDEO" as const,
  title: REF_CAPTION,
  thumbnailUrl: null,
  videoUrl: null,
  postUrl: "https://www.tiktok.com/@harness/video/7400000000000000000",
  platform: "TIKTOK",
  createdAt: "2026-10-01T00:00:00.000Z",
  viewCount: 1_200_000,
  likeCount: 98_000,
};

const SNAPSHOT = {
  title: REF_CAPTION,
  thumbnailUrl: null,
  videoUrl: null,
  postUrl: CARD.postUrl,
  platform: "TIKTOK",
  createdAt: CARD.createdAt,
};

function post() {
  return {
    id: POST_ID,
    description: row.description,
    script: row.script,
    hashtags: "#sidehustle #aitools #entrpreneur #teamily #shorts",
    status: "SCHEDULED",
    rejectionReason: null,
    reviewFeedback: null,
    isBrandSponsored: false,
    scheduledAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
    createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    warmupScheduled: false,
    videoId: null,
    video: null,
    videoUrl: null,
    campaign: { id: "camp-1", name: "Main Program", color: "#3b82f6", brandId: null },
    creatorRequireApproval: false,
    // Empty → the blank-draft create form (the owner's capture).
    targets: [],
    totalViews: 0,
    revenue: null,
    logs: [],
    referenceVideoType: row.referenceVideoId ? "TREND_VIDEO" : null,
    referenceVideoId: row.referenceVideoId,
    referenceVideoSnapshot: row.referenceVideoId ? SNAPSHOT : null,
    reviewLink: { state: "NONE" as const, url: null, expiresAt: null },
  };
}

function installStubFetch() {
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/api/user/plan")) {
      return jsonResponse({ isPro: true, softwareFeaturesAvailable: true });
    }
    // No stored insights for the fixture video: the preview shows none.
    if (url.includes("/insights")) return jsonResponse({ error: "Not found" }, 404);
    if (url.includes("/inspiration/videos") || url.includes("/niche-videos")) {
      return jsonResponse({ items: [CARD], nextCursor: null });
    }
    if (url.includes("/api/campaigns/camp-1/inspiration")) {
      return jsonResponse({ sources: [], campaignNicheId: null });
    }
    // Paste-a-link attach: same fill rule, returned the same way.
    const fromUrl =
      url.includes(`/api/posts/${POST_ID}/reference-video/from-url`) && method === "POST";
    if (fromUrl || (url.includes(`/api/posts/${POST_ID}/reference-video`) && method === "PATCH")) {
      row.referenceVideoId = REF_ID;
      if (row.description === "") row.description = REF_CAPTION_STRIPPED;
      return jsonResponse({
        id: POST_ID,
        referenceVideoType: fromUrl ? "PUBLIC_CREATOR_VIDEO" : "TREND_VIDEO",
        referenceVideoId: REF_ID,
        referenceVideoSnapshot: SNAPSHOT,
        script: row.script,
        description: row.description,
      });
    }
    if (url.includes(`/api/posts/${POST_ID}`)) return jsonResponse(post());
    return jsonResponse({});
  }) as typeof fetch;
}

export function PlannerSlideoutReferenceCaption() {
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
                boostedFacebookCrosspost: null,
                tokenExpiresAt: null,
              },
            ]}
            prefillDate={new Date(
              Date.now() + 2 * 24 * 60 * 60 * 1000,
            ).toISOString()}
            existingPostId={POST_ID}
            onPostCreated={() => {}}
            onPostUpdated={() => {}}
          />
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
