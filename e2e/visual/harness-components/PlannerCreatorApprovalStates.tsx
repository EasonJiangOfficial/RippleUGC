"use client";

/**
 * Visual harness for the CREATOR-SIDE "Require approval before publishing"
 * toggle on the REAL `components/posts/PlannerSlideout.tsx`.
 *
 * Owner directive 2026-07-29: a creator on an open campaign still works to a
 * campaign manager who approves their videos, so the toggle ships ON by
 * default. Three states have to be SEEN, not merely unit-tested, because each
 * one is a claim about what the creator reads on screen:
 *
 *   ?state=on      the composer as it opens — toggle ON, "Post now" locked out,
 *                  and the schedule field relabelled "Publish no earlier than"
 *                  (with approval on the server forces a 5-minute floor and
 *                  ignores postNow, so a live-looking "Post now" would lie).
 *   ?state=off     the same composer after the toggle is switched off — the
 *                  control returns to "Schedule" and "Post now" is usable.
 *   ?state=held    an existing PENDING_APPROVAL post, which before this change
 *                  rendered a grey/"default" badge, could not be edited, and
 *                  had no way forward at all. It must now read as an action
 *                  item and carry the "Approve & schedule" release control.
 *
 * The REAL component is imported, never copied. `window.fetch` is stubbed for
 * the handful of endpoints the mounted tree touches, so nothing here reaches a
 * real endpoint or the (production) database — in particular the
 * `/self-approve` POST is stubbed, so a screenshot can never release a real
 * post to a real social account.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

const POST_ID = "harness-post-held";

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

const IG_ACCOUNT = {
  id: "acct-1",
  platform: "INSTAGRAM",
  username: "harness_creator",
  tokenExpiresAt: null,
  provider: "POST_FOR_ME",
};

/** An OWN campaign — brandId null, which is what enables the creator toggle. */
const OWN_CAMPAIGN = {
  id: "camp-1",
  name: "Personal Brand",
  color: "#6366f1",
  connectedAccounts: [IG_ACCOUNT],
  brandId: null,
  brand: null,
  requiredPlatforms: [],
};

/** A post HELD by the creator's own toggle, with a real target. */
function heldPost() {
  return {
    id: POST_ID,
    description:
      "Three things I wish I knew before switching to the new serum ☀️",
    script: null,
    hashtags: "#skincare #routine",
    status: "PENDING_APPROVAL",
    rejectionReason: null,
    scheduledAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
    createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    warmupScheduled: false,
    video: {
      id: "harness-video-1",
      filename: "serum-routine-final.mp4",
      sizeBytes: "104857600",
      mimeType: "video/mp4",
    },
    videoUrl: null,
    campaign: { id: "camp-1", name: "Personal Brand", color: "#6366f1" },
    creatorRequireApproval: true,
    targets: [
      {
        id: "target-1",
        status: "PENDING_APPROVAL",
        publishedAt: null,
        viewCount: null,
        platformPostId: null,
        connectedAccount: IG_ACCOUNT,
        metrics: null,
      },
    ],
    totalViews: 0,
    revenue: null,
    logs: [],
    reviewLink: {
      state: "ACTIVE" as const,
      url: "https://ripple.example.invalid/review/harness-token-abc123",
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    },
  };
}

function installStubFetch() {
  const post = heldPost();
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : (input as Request).url ?? input,
    );
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.includes("/api/user/plan")) return jsonResponse({ isPro: true });
    // Stubbed release: a capture must never move a real post.
    if (url.includes("/self-approve")) return jsonResponse({ ok: true });
    if (url.includes(`/api/posts/${POST_ID}`)) {
      if (method === "GET") return jsonResponse(post);
      return jsonResponse(post);
    }
    return jsonResponse({});
  }) as typeof fetch;
}

export function PlannerCreatorApprovalStates({ state }: { state: string }) {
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

  const held = state === "held";

  return (
    <SessionProvider session={session as never}>
      <ToastProvider>
        <div className="min-h-screen surface-page">
          <PlannerSlideout
            open
            onClose={() => {}}
            campaignId="camp-1"
            campaignName="Personal Brand"
            campaignColor="#6366f1"
            campaignAccounts={[IG_ACCOUNT]}
            campaigns={[OWN_CAMPAIGN]}
            prefillDate={new Date(
              Date.now() + 2 * 24 * 60 * 60 * 1000,
            ).toISOString()}
            {...(held ? { existingPostId: POST_ID } : {})}
            onPostCreated={() => {}}
            onPostUpdated={() => {}}
          />
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
