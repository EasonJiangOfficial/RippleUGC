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
 *   ?state=create-boosted-multi         live boost, FOUR platforms selected
 *   ?state=create-boosted-pending       boost requested, not yet activated
 *   ?state=existing-boosted-held        held boosted row: Approve & schedule,
 *                                       which is the CHARGE moment
 *   ?state=create-boosted-solo          the boosted deal is the ONLY postable
 *                                       one, so there is nothing to switch to
 *                                       and the deal pill rides the boosted
 *                                       strip's line (owner, 2026-08-31:
 *                                       "combine these")
 *   ?state=create-normal-solo           the same fixed-deal case on a NORMAL
 *                                       deal: pill on its own row, no strip
 *   ?state=create-boosted-slot-window   a boosted time before Swello's 08:00 ET
 *                                       window opens: refusal + "Use" slot
 *   ?state=create-boosted-slot-clash    a boosted time 2 h from a sibling on
 *                                       the same account: spacing refusal
 *
 * Real component, stubbed transport (fidelity level 3 — e2e/visual/README.md).
 * Nothing here reaches a database, and the route 404s in production.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";

import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { priceCredits } from "@/lib/credits/rates";
import {
  boostedConstraintSummary,
  findBoostedSlotProblem,
  LAST_KNOWN_BOOSTED_LIMITS,
} from "@/lib/scheduling/boosted-window";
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

/**
 * Extra platforms for the `-multi` capture. `PREMIUM_POST` multiplies by
 * TARGET COUNT, so a one-account fixture can only ever show the 1-platform
 * floor — which is exactly the number a flat-figure bug would also show.
 */
const EXTRA_BOOSTED_ACCOUNTS = [
  // Deliberately all INSTAGRAM: TikTok and YouTube targets pull their own
  // per-platform settings payloads this stub does not serve, and the capture
  // is about the COUNT, not the platform mix.
  { id: "acc-boosted-2", platform: "INSTAGRAM", username: "sleepgummies.uk", boostedFacebookCrosspost: null, tokenExpiresAt: null, provider: "POST_FOR_ME" },
  { id: "acc-boosted-3", platform: "INSTAGRAM", username: "sleepgummies.us", boostedFacebookCrosspost: null, tokenExpiresAt: null, provider: "POST_FOR_ME" },
  { id: "acc-boosted-4", platform: "INSTAGRAM", username: "sleepgummies.ca", boostedFacebookCrosspost: null, tokenExpiresAt: null, provider: "POST_FOR_ME" },
];

function slideoutCampaign(boosted: boolean, state = "") {
  const c = boosted ? BOOSTED : NORMAL;
  const multi = boosted && state.includes("multi");
  // ⛳ THE "pending" HARNESS STATE IS RETIRED (2026-08-31). It rendered a
  // NORMAL deal that claimed to be Boosted — the defect, not a state. It now
  // renders a plain NORMAL deal so any stored screenshot re-baselines honestly
  // rather than the flag silently doing nothing.
  const pending = boosted && state.includes("pending");
  return {
    id: c.id,
    name: c.name,
    color: c.color,
    defaultHashtags: undefined,
    connectedAccounts: multi
      ? [...c.connectedAccounts, ...EXTRA_BOOSTED_ACCOUNTS]
      : c.connectedAccounts,
    brandId: null,
    brand: null,
    requiredPlatforms: [],
    fulfilment: pending ? "NORMAL" : c.fulfilment,
  };
}

function existingPost(boosted: boolean, state = "") {
  const c = boosted ? BOOSTED : NORMAL;
  // Approve is the charge moment for a HELD boosted post
  // (lib/plan/premium-rail.ts), so this is the state that must name a figure
  // on its own button.
  const held = state.includes("held");
  return {
    id: POST_ID,
    description: "Three things I wish I knew before switching to the new serum",
    script: null,
    hashtags: "#routine",
    status: held ? "PENDING_APPROVAL" : "SCHEDULED",
    premiumRail: boosted,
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
    creatorRequireApproval: held,
    targets: [
      {
        id: "target-1",
        status: held ? "PENDING_APPROVAL" : "SCHEDULED",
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
  const post = existingPost(boosted, state);
  const gate =
    HARNESS_PREMIUM_RAIL_GATES[premiumRailGateWorldFromSlideoutState(state)];
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    if (url.includes("/api/user/plan")) {
      return jsonResponse({ isPro: gate.planEligible });
    }
    // `GET /api/credits/balance` is a DIFFERENT shape from the premium-rail
    // gate (`metered`, not `creditMetered`), and the cost notes read this one.
    // Serving the gate here rendered every cost figure as nothing at all.
    // Prices are READ from the rate table, never restated.
    if (url.includes("/api/credits/balance")) {
      return jsonResponse(
        gate.creditMetered
          ? {
              metered: true,
              plan: gate.plan,
              balanceCredits: gate.balanceCredits,
              monthlyAllotmentCredits: 60,
              postCostCredits: priceCredits("PREMIUM_POST", 1),
              editCostCredits: priceCredits("EDIT", 1),
              accountStatus: gate.accountStatus ?? "ACTIVE",
              currentCycleKey: "2026-08",
              lowBalance: gate.balanceCredits <= 0,
            }
          : { metered: false, plan: gate.plan },
      );
    }
    if (url.includes("/api/posts/premium-rail") || url.includes("/api/credits")) {
      return jsonResponse(gate);
    }
    // A TIKTOK target mounts `TikTokPostSettings`, which reads this and then
    // dereferences `privacyLevelOptions.length`. The catch-all `{}` below
    // crashed the whole slideout into its error boundary — which is why the
    // NORMAL-campaign state could not be captured at all.
    if (url.includes("tiktok-creator-info")) {
      return jsonResponse({
        creatorAvatarUrl: null,
        creatorUsername: "deskdaily",
        creatorNickname: "Desk Daily",
        privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
        commentDisabled: false,
        duetDisabled: false,
        stitchDisabled: false,
        maxVideoPostDurationSec: 600,
      });
    }
    // The boosted posting hint: the REAL pure rule over Swello's last-known
    // limits, with one sibling on the same account in the clash state.
    if (url.includes("/api/posts/boosted-slot")) {
      const at = Date.parse(new URL(url, "http://harness").searchParams.get("at") ?? "");
      const siblings = state.includes("slot-clash") ? [{ at: slotDay(15), handle: "deskdaily" }] : [];
      const now = Date.now();
      return jsonResponse({
        summary: boostedConstraintSummary(LAST_KNOWN_BOOSTED_LIMITS),
        problem: Number.isFinite(at)
          ? findBoostedSlotProblem({ at, now, earliestMs: now + 3 * 3_600_000, limits: LAST_KNOWN_BOOSTED_LIMITS, siblings })
          : null,
        source: "fallback",
      });
    }
    if (url.includes(`/api/posts/${POST_ID}`)) return jsonResponse(post);
    if (url.includes("/api/campaigns")) return jsonResponse(HARNESS_CAMPAIGNS);
    return jsonResponse({});
  }) as typeof fetch;
}

/** A week out, at `utcHour`:16Z. 11Z is 06:16/07:16 ET (window closed); 15Z and 17Z are open. */
function slotDay(utcHour: number): number {
  const d = new Date(Date.now() + 7 * 86_400_000);
  d.setUTCHours(utcHour, 16, 0, 0);
  return d.getTime();
}

export function BoostedSlideoutStates({ state }: { state: string }) {
  const boosted = state.includes("boosted");
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(boosted, state);
    return null;
  });

  const campaign = slideoutCampaign(boosted, state);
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
            campaignAccounts={campaign.connectedAccounts.map(a => ({ ...a, boostedFacebookCrosspost: null }))}
            campaigns={
              // "solo" = exactly ONE postable deal, so `PlannerSlideout` takes
              // its fixed-deal branch instead of rendering the switcher.
              state.includes("solo")
                ? [slideoutCampaign(boosted, state) as never]
                : [
                    slideoutCampaign(true, state) as never,
                    slideoutCampaign(false, state) as never,
                  ]
            }
            prefillDate={
              state.includes("slot-window")
                ? new Date(slotDay(11)).toISOString()
                : state.includes("slot-clash")
                  ? new Date(slotDay(17)).toISOString()
                  : "2026-08-20T15:00:00.000Z"
            }
            {...(state.startsWith("existing") ? { existingPostId: POST_ID } : {})}
            onPostCreated={() => {}}
            onPostUpdated={() => {}}
          />
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
