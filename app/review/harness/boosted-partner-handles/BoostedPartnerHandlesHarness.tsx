"use client";

/**
 * `AdminBoostedAccountsTab` against a stubbed `fetch`, so the partner-handle
 * rows can actually be looked at. The stub answers the three calls the panel
 * makes and nothing else; `failPlatforms` is what produces the partial-failure
 * state (some rows land, one is refused and keeps its typed handle).
 */
import { useState } from "react";

import AdminBoostedAccountsTab from "@/app/admin/components/AdminBoostedAccountsTab";

const CAMPAIGNS = [
  { id: "camp_1", name: "Summer push", ownerLabel: "Jamie Rivera", needsAttach: true },
];

const DETAIL = {
  campaignId: "camp_1",
  campaignName: "Summer push",
  connectMode: "ADMIN_CONTROLLED",
  determined: true,
  unavailable: false,
  connections: [],
  hasStaleAdminConnections: false,
  creatorAccounts: [
    {
      id: "acct_1",
      platform: "INSTAGRAM",
      username: "jamie.creates",
      provider: "META_DIRECT",
      disconnectedAt: null,
      campaignId: null,
    },
  ],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function BoostedPartnerHandlesHarness({
  dark,
  failPlatforms,
}: {
  dark: boolean;
  failPlatforms: string[];
}) {
  // Patched during the first render, i.e. before the panel's own effects fire.
  useState(() => {
    if (typeof window === "undefined") return null;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/admin/campaigns/boosted")) {
        return json({ unavailable: false, campaigns: CAMPAIGNS });
      }
      if (init?.method === "POST") {
        const sent = JSON.parse(String(init.body)) as { platform: string; handle: string };
        if (failPlatforms.includes(sent.platform)) {
          return json(
            {
              error: `This UGC Deal already has a ${sent.platform.toLowerCase()} account (@partner.other). Detach it first.`,
              reason: "PLATFORM_SLOT_TAKEN",
            },
            409,
          );
        }
        return json({
          ok: true,
          account: {
            id: `acct_${sent.platform}`,
            platform: sent.platform,
            username: sent.handle,
            campaignId: "camp_1",
          },
          attributionId: `aac_${sent.platform}`,
        });
      }
      return json(DETAIL);
    }) as typeof window.fetch;
    return null;
  });

  return (
    <div className={dark ? "dark" : undefined}>
      <div className="min-h-screen bg-[var(--background)]">
        <div className="mx-auto max-w-[1200px] p-6">
          <AdminBoostedAccountsTab />
        </div>
      </div>
    </div>
  );
}
