"use client";

import { Instagram, Plus, Trash2, Youtube } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import { AccountsContent } from "@/components/accounts/AccountsContent";
import { TrackingOnlyNote } from "@/components/accounts/TrackingOnly";
import { AccountStatusIndicator } from "@/components/campaigns/AccountStatusIndicator";
import { formatHandle } from "@/lib/platform-display";

const DEALS = [
  { id: "deal-glow", name: "Glow Serum", color: "#7c3aed" },
  { id: "deal-run", name: "Trail Runner", color: "#0ea5e9" },
];

const base = {
  tokenExpiresAt: null,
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
  biography: null,
  website: null,
  profileSyncedAt: null,
  fbPageName: null,
  partnerManaged: false,
};

/** What GET /api/accounts returns for these three rows. */
const ACCOUNTS = [
  {
    ...base,
    id: "acc-handle-ig",
    platform: "INSTAGRAM",
    username: "maya.creates",
    platformUserId: "handle:maya.creates",
    provider: "PUBLIC_HANDLE",
    trackingOnly: true,
    campaignId: "deal-glow",
    campaign: DEALS[0],
    mediaCount: 48,
    createdAt: "2026-11-03T15:00:00.000Z",
  },
  {
    ...base,
    id: "acc-handle-tt",
    platform: "TIKTOK",
    username: "maya.makes.things.daily",
    platformUserId: "handle:maya.makes.things.daily",
    provider: "PUBLIC_HANDLE",
    trackingOnly: true,
    campaignId: null,
    campaign: null,
    mediaCount: null,
    createdAt: "2026-11-03T15:05:00.000Z",
  },
  {
    ...base,
    id: "acc-login-yt",
    platform: "YOUTUBE",
    username: "Maya Makes",
    platformUserId: "UC123",
    provider: "POST_FOR_ME",
    trackingOnly: false,
    campaignId: "deal-glow",
    campaign: DEALS[0],
    mediaCount: 112,
    createdAt: "2026-10-12T15:00:00.000Z",
  },
];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Installed during render, before AccountsContent's mount effects fetch. */
function install() {
  const w = window as Window & { __trackingOnlyStub?: boolean };
  if (w.__trackingOnlyStub) return;
  w.__trackingOnlyStub = true;
  const real = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const href = String(input);
    const path = href.startsWith("http") ? new URL(href).pathname : href.split("?")[0];
    if (path === "/api/accounts") return Promise.resolve(json(ACCOUNTS));
    if (path === "/api/campaigns") return Promise.resolve(json(DEALS));
    if (path === "/api/user/plan") return Promise.resolve(json({ isPro: false, plan: "PRO" }));
    if (path.startsWith("/api/accounts/sync-from-pfm")) return Promise.resolve(json({}));
    if (path.startsWith("/api/")) return Promise.resolve(json({ error: "harness" }, 404));
    return real(input as RequestInfo, init);
  }) as typeof window.fetch;
}

/** The deal page's row, as app/campaigns/[id]/page.tsx renders it. */
function DealRow({
  provider,
  username,
  platform,
}: {
  provider: string;
  username: string;
  platform: "instagram" | "tiktok" | "youtube";
}) {
  const tracking = provider === "PUBLIC_HANDLE";
  return (
    <div className="p-3 rounded-xl surface-secondary border border-themed space-y-2">
      <div className="flex items-center justify-between">
        <AccountStatusIndicator
          expired={false}
          provider={provider}
          usernameLabel={platform === "youtube" && !tracking ? username : formatHandle(username)}
        />
        <button
          aria-label="Disconnect account"
          className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-themed-dim hover:text-[var(--color-danger)] hover:bg-[var(--surface-hover)] transition-colors touch-manipulation"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>
      {tracking && <TrackingOnlyNote onLogIn={() => {}} />}
    </div>
  );
}

function DealCard({
  title,
  icon,
  iconPlate,
  children,
  posts,
}: {
  title: string;
  icon: React.ReactNode;
  iconPlate: string;
  children: React.ReactNode;
  posts: number;
}) {
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div className="flex items-center gap-3">
          <div className={`p-2 rounded-md border border-themed ${iconPlate}`}>{icon}</div>
          <h3 className="text-[15px] font-medium tracking-[-0.011em] text-themed">{title}</h3>
        </div>
        <button className="flex items-center gap-1.5 text-xs text-themed-muted hover:text-themed transition-colors border border-themed hover:border-[var(--border-strong)] rounded-lg px-2.5 py-1.5">
          <Plus className="w-3.5 h-3.5" />
          Connect
        </button>
      </div>
      <div className="space-y-2">{children}</div>
      <p className="text-xs text-themed-dim mt-3">
        {posts} posts via {title}
      </p>
    </Card>
  );
}

export function TrackingOnlyAccountsHarness() {
  if (typeof window !== "undefined") install();
  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8" data-testid="tracking-only-harness">
      <div className="mx-auto max-w-5xl space-y-10">
        <section data-testid="harness-accounts-page">
          <p className="mb-3 text-xs font-semibold text-themed-dim">Accounts page</p>
          <AccountsContent hideHeading />
        </section>

        <section data-testid="harness-deal-page">
          <p className="mb-3 text-xs font-semibold text-themed-dim">UGC deal page</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <DealCard
              title="Instagram"
              posts={48}
              iconPlate="bg-[color-mix(in_srgb,var(--color-instagram)_12%,transparent)]"
              icon={<Instagram className="w-4 h-4 text-[var(--color-instagram)]" />}
            >
              <DealRow provider="PUBLIC_HANDLE" username="maya.creates" platform="instagram" />
            </DealCard>
            <DealCard
              title="TikTok"
              posts={31}
              iconPlate="bg-[var(--surface-hover)]"
              icon={<TikTokIcon className="w-4 h-4 text-[var(--color-tiktok)]" />}
            >
              <DealRow provider="POST_FOR_ME" username="maya.tok" platform="tiktok" />
              <DealRow provider="PUBLIC_HANDLE" username="maya.makes.things.daily" platform="tiktok" />
            </DealCard>
            <DealCard
              title="YouTube"
              posts={112}
              iconPlate="bg-[color-mix(in_srgb,var(--chart-youtube)_12%,transparent)]"
              icon={<Youtube className="w-4 h-4 text-[var(--chart-youtube)]" />}
            >
              <DealRow provider="PUBLIC_HANDLE" username="mayamakes" platform="youtube" />
            </DealCard>
          </div>
        </section>
      </div>
    </div>
  );
}
