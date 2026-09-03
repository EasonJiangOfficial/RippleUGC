"use client";

/**
 * The REAL `AccountsContent` against a stubbed `fetch` (fidelity level 3 —
 * see e2e/visual/README.md), so the Your Accounts card grid can be looked at
 * without a session.
 *
 * WHAT IS BEING JUDGED (owner, 2026-08-31, on a screenshot of four partner
 * cards each wearing a grey "Managed by the Ripple team" pill): *"instead of
 * managed by ripple team put the boosted tag graphic on the card instead on
 * your accounts popup"*. So the fixture is deliberately MIXED — one partner
 * card and one ordinary OAuth card side by side — because the two things that
 * must both be true are that the partner card wears the shared BoostedMark and
 * that the ordinary card keeps its green "Active" pill untouched. A partner-
 * only fixture proves only half of that.
 */
import { useState } from "react";

import { AccountsContent } from "@/components/accounts/AccountsContent";

const BASE = {
  tokenExpiresAt: null,
  createdAt: "2026-08-01T00:00:00.000Z",
  tokenExpired: false,
  tokenExpiresInDays: null,
  cookieLinked: false,
  cookieExpired: false,
  cookieExpiresInDays: null,
  autoWarmup: false,
  hasProxy: false,
  displayName: null,
  profilePictureUrl: null,
  followersCount: null,
  followsCount: null,
  mediaCount: null,
  biography: null,
  website: null,
  profileSyncedAt: null,
  fbPageName: null,
};

const ACCOUNTS = [
  {
    ...BASE,
    id: "acc-partner",
    platform: "INSTAGRAM",
    username: "ripple.partner.handle",
    platformUserId: "partner:ripple.partner.handle",
    provider: "PARTNER",
    partnerManaged: true,
    campaignId: "camp-boosted",
    campaign: { id: "camp-boosted", name: "Summer push", color: null },
  },
  {
    ...BASE,
    id: "acc-oauth",
    platform: "TIKTOK",
    username: "writingwitheason",
    platformUserId: "tt-1",
    provider: "POST_FOR_ME",
    partnerManaged: false,
    campaignId: "camp-normal",
    campaign: { id: "camp-normal", name: "Normal deal", color: null },
  },
];

const CAMPAIGNS = [
  { id: "camp-boosted", name: "Summer push", color: null },
  { id: "camp-normal", name: "Normal deal", color: null },
];

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

export function AccountsBoostedMarkHarness() {
  // Patched during the first render, i.e. before AccountsContent's own
  // mount-time fetches fire.
  useState(() => {
    if (typeof window === "undefined") return null;
    window.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/user/plan")) {
        return json({ proFeaturesAvailable: true });
      }
      if (url.includes("/api/campaigns")) return json(CAMPAIGNS);
      if (url.includes("/api/accounts/sync-from-pfm")) return json({});
      if (url.includes("/api/accounts")) return json(ACCOUNTS);
      return json({});
    }) as typeof window.fetch;
    return null;
  });

  return <AccountsContent hideHeading />;
}
