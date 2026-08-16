"use client";

/**
 * Visual harness — the REAL `components/posts/PlannerSlideout.tsx` opened on a
 * BOOSTED campaign and on a NORMAL one.
 *
 * This is the surface the owner named first (2026-08-14: *"the planner
 * slideout and other surfaces that share the normal post thing are
 * differentiated"*), and it is a full-height overlay, so the two rails cannot
 * be put side by side in one mount — each state is its own capture:
 *
 *   ?state=create-boosted     the compose form on a boosted campaign
 *   ?state=create-normal      the same form on a normal campaign
 *   ?state=existing-boosted   an already-filled row on a boosted campaign
 *   ?state=existing-normal    the same row on a normal campaign
 *   ?state=create-boosted-ineligible    LITE: rail control hidden
 *   ?state=create-boosted-rail-locked   Sheet down: rail control hidden
 *   ?state=create-boosted-credit-short  zero balance: rail greyed
 *
 * Real component, stubbed transport (fidelity level 3 — e2e/visual/README.md).
 * Nothing here reaches a database, and the route 404s in production.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";

import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import {
  HARNESS_CAMPAIGNS,
  HARNESS_PREMIUM_RAIL_GATES,
  premiumRailGateWorldFromSlideoutState,
} from "@/e2e/visual/fixtures/boosted-differentiation";

const POST_ID = "harness-boosted-post";

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

const [BOOSTED, NORMAL] = HARNESS_CAMPAIGNS;

function slideoutCampaign(boosted: boolean) {
  const c = boosted ? BOOSTED : NORMAL;
  return {
    id: c.id,
    name: c.name,
    color: c.color,
    defaultHashtags: undefined,
    connectedAccounts: c.connectedAccounts,
    brandId: null,
    brand: null,
    requiredPlatforms: [],
    fulfilment: c.fulfilment,
  };
}

function existingPost(boosted: boolean) {
  const c = boosted ? BOOSTED : NORMAL;
  return {
    id: POST_ID,
    description: "Three things I wish I knew before switching to the new serum",
    script: null,
    hashtags: "#routine",
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: "2026-08-20T15:00:00.000Z",
    createdAt: "2026-08-14T09:00:00.000Z",
    warmupScheduled: false,
    video: {
      id: "harness-video-1",
      filename: "serum-routine-final.mp4",
      sizeBytes: "104857600",
      mimeType: "video/mp4",
    },
    videoUrl: null,
    campaign: { id: c.id, name: c.name, color: c.color, brandId: null },
    creatorRequireApproval: false,
    targets: [
      {
        id: "target-1",
        status: "SCHEDULED",
        publishedAt: null,
        viewCount: null,
        platformPostId: null,
        connectedAccount: c.connectedAccounts[0],
        metrics: null,
      },
    ],
    totalViews: 0,
    revenue: null,
    logs: [],
    reviewLink: null,
  };
}

function installStubFetch(boosted: boolean, state: string) {
  const post = existingPost(boosted);
  const gate =
    HARNESS_PREMIUM_RAIL_GATES[premiumRailGateWorldFromSlideoutState(state)];
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    if (url.includes("/api/user/plan")) {
      return jsonResponse({ isPro: gate.planEligible });
    }
    if (url.includes("/api/posts/premium-rail") || url.includes("/api/credits")) {
      return jsonResponse(gate);
    }
    if (url.includes(`/api/posts/${POST_ID}`)) return jsonResponse(post);
    if (url.includes("/api/campaigns")) return jsonResponse(HARNESS_CAMPAIGNS);
    return jsonResponse({});
  }) as typeof fetch;
}

export function BoostedSlideoutStates({ state }: { state: string }) {
  const boosted = state.includes("boosted");
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(boosted, state);
    return null;
  });

  const campaign = slideoutCampaign(boosted);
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
            campaignId={campaign.id}
            campaignName={campaign.name}
            campaignColor={campaign.color}
            campaignAccounts={campaign.connectedAccounts}
            campaigns={[
              slideoutCampaign(true) as never,
              slideoutCampaign(false) as never,
            ]}
            prefillDate="2026-08-20T15:00:00.000Z"
            {...(state.startsWith("existing") ? { existingPostId: POST_ID } : {})}
            onPostCreated={() => {}}
            onPostUpdated={() => {}}
          />
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
