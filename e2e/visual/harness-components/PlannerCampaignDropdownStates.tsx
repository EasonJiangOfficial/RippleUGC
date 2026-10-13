"use client";

/**
 * Visual harness for the campaign PICKER on the REAL
 * `components/posts/PlannerSlideout.tsx` — owner: "what happened to this
 * being a dropdown". Backported from the V2 branch's shadcn `Select` picker
 * (feat/ripple-v2-hyper-credits), which replaced the old full-width
 * stacked-button-per-campaign list.
 *
 * Mounts with `campaignId: ""` and no `existingPostId` — the "let user pick"
 * path (`needsCampaignPicker`). Four campaigns, one with a long name, to
 * check truncation inside the trigger and the open menu at both viewports.
 *
 * The REAL component is imported, never copied. `window.fetch` is stubbed so
 * nothing here reaches a real endpoint or the (production) database.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

const CAMPAIGNS = [
  {
    id: "camp-1",
    name: "Summer Drop",
    color: "#3b82f6",
    connectedAccounts: [
      { id: "acct-1", platform: "TIKTOK", username: "summer1", boostedFacebookCrosspost: null, tokenExpiresAt: null },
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
  {
    // Long-name fixture — proves the trigger and the menu item truncate
    // rather than overflow the panel, at both the 1440 and 390 viewports.
    id: "camp-4",
    name: "Back-to-School Creator Collab Mega Bundle 2026 Edition",
    color: "#a855f7",
    connectedAccounts: [],
  },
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

export function PlannerCampaignDropdownStates() {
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
            campaignId=""
            campaignName=""
            campaignColor="#3b82f6"
            campaignAccounts={[]}
            campaigns={CAMPAIGNS}
            prefillDate={new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString()}
            onPostCreated={() => {}}
          />
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
