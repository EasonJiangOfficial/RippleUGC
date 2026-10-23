"use client";

/**
 * Visual harness: the surfaces boosted posting's retirement (2026-10-21)
 * changed, rendered from the REAL components against a stubbed `fetch`.
 *
 *   wizard    `/campaigns/new` — the create wizard, now opening on name & color
 *   accounts  `AccountsContent` with one converted (boostEnded) deal
 *   deal      `/campaigns/[id]` — a converted deal with the in-app prompt
 *             (mounted from `deal/[id]/page.tsx` so `useParams` has an id)
 *
 * The stub is installed in an effect and the children mount only after it, so
 * nothing fires against the real network.
 */
import { useEffect, useState } from "react";
import { ToastProvider } from "@/lib/toast-context";
import CreateCampaignWizardPage from "@/app/campaigns/new/page";
import CampaignDetailPage from "@/app/campaigns/[id]/page";
import { AccountsContent } from "@/components/accounts/AccountsContent";

export type BoostedRetirementSurface = "wizard" | "accounts" | "deal";

const DEAL = {
  id: "harness-deal",
  name: "Phrasly",
  color: "#2563eb",
  description: null,
  brandId: null,
  brand: null,
  createdAt: "2026-08-01T00:00:00.000Z",
  archivedAt: null,
  fulfilment: "NORMAL",
  boostEnded: true,
  paymentPerVideo: null,
  basePayMinViews: 0,
  viewBonuses: null,
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: null,
  defaultHashtags: "#phrasly",
  notes: null,
  dailyVideos: 2,
  connectedAccounts: [
    // A PARTNER row (the retired boosted rail): never listed.
    { id: "partner-1", platform: "INSTAGRAM", username: "phrasly_partner", provider: "PARTNER", partnerManaged: true, tokenExpiresAt: null },
  ],
  scheduledPosts: [],
  _count: { scheduledPosts: 0, connectedAccounts: 1 },
};

const CAMPAIGNS = [
  { id: "harness-deal", name: "Phrasly", color: "#2563eb", fulfilment: "NORMAL", boostEnded: true },
  { id: "harness-own", name: "Study Content", color: "#10b981", fulfilment: "NORMAL", boostEnded: false },
];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stub(url: string): Response | null {
  const path = new URL(url, window.location.origin).pathname;
  if (path === "/api/campaigns/limit") return json({ used: 1, limit: null });
  if (path === "/api/campaigns/harness-deal/refresh-views") return json({ refreshesRemaining: 1, maxRefreshes: 3, isAdmin: false });
  if (path === "/api/campaigns/harness-deal/videos") return json({ videos: [] });
  if (path === "/api/campaigns/harness-deal") return json(DEAL);
  if (path === "/api/posts/graph-data") return json([]);
  if (path === "/api/accounts/sync-from-pfm") return json({}, 503);
  if (path === "/api/user/plan") return json({ proFeaturesAvailable: true });
  if (path === "/api/accounts") return json([]);
  if (path === "/api/campaigns") return json(CAMPAIGNS);
  return null;
}

export function BoostedRetirementSurfaces({ surface }: { surface: BoostedRetirementSurface }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const real = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const isApi = new URL(url, window.location.origin).pathname.startsWith("/api/");
      // Anything this harness does not answer is a not-found, never the network.
      return stub(url) ?? (isApi ? json({}, 404) : real(input as RequestInfo, init));
    }) as typeof window.fetch;
    setReady(true);
  }, []);
  if (!ready) return null;
  return (
    <ToastProvider>
      {surface === "wizard" ? (
        <CreateCampaignWizardPage />
      ) : surface === "deal" ? (
        <CampaignDetailPage />
      ) : (
        <AccountsContent />
      )}
    </ToastProvider>
  );
}
