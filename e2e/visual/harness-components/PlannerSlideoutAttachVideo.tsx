"use client";

/**
 * Visual harness for the REAL `components/posts/PlannerSlideout.tsx` — the
 * ATTACH-video path added 2026-08-02 alongside the removal of the planner
 * row's "+ Attach video" link.
 *
 * The fixture is the state that had NO attach path at all before this change:
 * a SCHEDULED post that HAS a publish target (so it renders the existing-post
 * branch, not the compose form) and NO video. Every video control in that
 * branch used to be gated on `existingPost.video`, so the row link was the
 * only way in — see components/posts/__tests__/planner-slideout-attach-video
 * .test.tsx for the full reasoning.
 *
 * The capture clicks the card's "Attach video" button to prove the second
 * step (the upload / Drive panel) as well as the first.
 *
 * Imported, not copied (fidelity level 3 in `e2e/visual/README.md`).
 * `window.fetch` is stubbed for the handful of endpoints the mounted tree
 * touches; nothing here reaches a real endpoint or the (production) database.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

const POST_ID = "harness-post-awaiting-video";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
  } as unknown as Response;
}

const FIXTURE_POST = {
  id: POST_ID,
  description: "Morning routine w/ the new serum",
  script: null,
  hashtags: "#skincare #morningroutine",
  status: "SCHEDULED",
  rejectionReason: null,
  reviewFeedback: null,
  reviewDecidedVia: null,
  reviewDecidedAt: null,
  approvalDecision: null,
  isBrandSponsored: false,
  scheduledAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
  createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  warmupScheduled: false,
  // The whole point of the fixture.
  video: null,
  videoUrl: null,
  campaign: {
    id: "camp-1",
    name: "Main Program",
    color: "#3b82f6",
    brandId: null,
  },
  creatorRequireApproval: false,
  // Non-empty → the existing-post branch, NOT the compose form.
  targets: [
    {
      id: "t-1",
      status: "SCHEDULED",
      publishedAt: null,
      viewCount: null,
      platformPostId: null,
      connectedAccount: {
        id: "acct-1",
        platform: "INSTAGRAM",
        username: "harness_creator",
      },
      metrics: null,
    },
  ],
  totalViews: 0,
  revenue: null,
  logs: [],
  reviewLink: { state: "NONE" as const, url: null, expiresAt: null },
};

function installStubFetch() {
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    if (url.includes("/api/user/plan")) return jsonResponse({ isPro: true });
    if (url.includes(`/api/posts/${POST_ID}`)) return jsonResponse(FIXTURE_POST);
    return jsonResponse({});
  }) as typeof fetch;
}

export function PlannerSlideoutAttachVideo() {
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
