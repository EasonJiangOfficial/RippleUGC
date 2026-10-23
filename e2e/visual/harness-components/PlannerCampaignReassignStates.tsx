"use client";

/**
 * Visual harness for the ALREADY-ASSIGNED campaign chip on the REAL
 * `components/posts/PlannerSlideout.tsx` — owner: "if it's set to a
 * campaign I should be able to click on it to change it".
 *
 * Sibling to `PlannerCampaignDropdownStates.tsx` (the UNSET / "let user
 * pick" path). This one mounts with `campaignId` already populated — the
 * pre-submission compose form only (a brand-new post, or a blank draft with
 * zero targets; see `isBlankDraftMode` in PlannerSlideout), so re-assigning
 * here never rewrites a published target's attribution.
 *
 * `?case=changeable` (default) — camp-1 is set, three other postable
 * campaigns exist. Proves the SAME `<Select>` is now used instead of a dead
 * `<Badge>`, pre-selected to the current campaign.
 * `?case=locked` — camp-1 is set, it is the ONLY postable campaign. Proves
 * the deliberate non-interactive fallback still shows a visible reason
 * instead of a silently-dead chip.
 *
 * The REAL component is imported, never copied. `window.fetch` is stubbed so
 * nothing here reaches a real endpoint or the (production) database.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

const ALL_CAMPAIGNS = [
  {
    id: "camp-1",
    name: "Liftoff",
    color: "#3b82f6",
    // Instagram, not TikTok: a pre-selected TikTok account auto-renders
    // TikTokPostSettings, which fetches per-account privacy-level options
    // this fixture's stub `window.fetch` (a flat `{}` for every URL) can't
    // shape correctly — a harness-fixture gap, not a bug in the real app
    // (which hits a real endpoint). Sidestep it: this surface is about the
    // campaign chip, not the TikTok settings panel.
    connectedAccounts: [
      { id: "acct-1", platform: "INSTAGRAM", username: "liftoff1", boostedFacebookCrosspost: null, tokenExpiresAt: null },
    ],
  },
  {
    id: "camp-2",
    name: "Fall Launch",
    color: "#22c55e",
    connectedAccounts: [
      { id: "acct-2", platform: "INSTAGRAM", username: "fall1", boostedFacebookCrosspost: null, tokenExpiresAt: null },
    ],
  },
  { id: "camp-3", name: "Holiday Push", color: "#ef4444", connectedAccounts: [] },
];

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

function installStubFetch() {
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    if (url.includes("/api/user/plan")) return jsonResponse({ isPro: true });
    return jsonResponse({});
  }) as typeof fetch;
}

export function PlannerCampaignReassignStates({ kase }: { kase: string }) {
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

  const campaigns = kase === "locked" ? [ALL_CAMPAIGNS[0]] : ALL_CAMPAIGNS;
  const current = ALL_CAMPAIGNS[0];

  return (
    <SessionProvider session={session as never}>
      <ToastProvider>
        <div className="min-h-screen surface-page">
          <PlannerSlideout
            open
            onClose={() => {}}
            campaignId={current.id}
            campaignName={current.name}
            campaignColor={current.color}
            campaignAccounts={current.connectedAccounts}
            campaigns={campaigns}
            prefillDate={new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString()}
            onPostCreated={() => {}}
          />
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
