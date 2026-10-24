// @vitest-environment jsdom
/**
 * Owner, 2026-10-23: "After it connects, it shows multiple blocks of YouTube
 * channels connected to the same UGC deal."
 *
 * The deal page renders one block per account row on the deal, so the blocks
 * are the reconcile's data. This runs the REAL reconcile (the OAuth callback's
 * pass, then the deal page's six connect polls) over a creator with three
 * YouTube channels at Post for Me, connecting channel B, and renders the REAL
 * deal page with the rows it left on the deal: one YouTube block, channel B.
 * Reconcile variants live in lib/providers/__tests__/pfm-reconcile-one-channel.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";

// ── In-memory ConnectedAccount table for the reconcile ──────────────────────
// Hoisted: the page and the reconcile are imported statically below, so the
// prisma mock is built before any top-level const would exist.
type Row = Record<string, unknown> & { id: string };
const { db, mockAxiosGet, connectedAccount, toast } = vi.hoisted(() => {
  type R = Record<string, unknown> & { id: string };
  // `clock`: each insert gets its own, later createdAt, as the DB's now() does.
  const db: { table: R[]; clock: number } = { table: [], clock: 0 };
  const matches = (row: R, where: Record<string, unknown> = {}): boolean =>
    Object.entries(where).every(([key, cond]) => {
      if (key === "NOT") return !matches(row, cond as Record<string, unknown>);
      const value = row[key];
      if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
        const c = cond as Record<string, unknown>;
        if ("not" in c) return c.not === null ? value != null : value !== c.not;
        if ("in" in c) return (c.in as unknown[]).includes(value);
        if ("notIn" in c) return !(c.notIn as unknown[]).includes(value);
        return true;
      }
      return (value ?? null) === cond;
    });
  const byKey = (k: { userId: string; platform: string; platformUserId: string }) =>
    db.table.find((r) => r.userId === k.userId && r.platform === k.platform && r.platformUserId === k.platformUserId);
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const connectedAccount = {
    findUnique: async ({ where }: any) => {
      const r = where.userId_platform_platformUserId ? byKey(where.userId_platform_platformUserId) : db.table.find((x) => x.id === where.id);
      return r ? { ...r } : null;
    },
    findFirst: async ({ where, orderBy }: any) => {
      const hits = db.table.filter((r) => matches(r, where));
      if (orderBy?.createdAt === "desc") hits.sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime());
      return hits[0] ? { ...hits[0] } : null;
    },
    findMany: async ({ where }: any) => db.table.filter((r) => matches(r, where)),
    upsert: async ({ where, create, update }: any) => {
      const r = byKey(where.userId_platform_platformUserId);
      if (r) return { ...Object.assign(r, update) };
      const row = { id: `row-${create.platformUserId}`, disconnectedAt: null, campaignId: null, createdAt: new Date(Date.now() + ++db.clock * 5), ...create };
      db.table.push(row);
      return { ...row };
    },
    update: async ({ where, data }: any) => ({ ...Object.assign(db.table.find((x) => x.id === where.id)!, data) }),
    updateMany: async ({ where, data }: any) => {
      const hit = db.table.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    },
  };
  /* eslint-enable @typescript-eslint/no-explicit-any */
  const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() };
  return { db, mockAxiosGet: vi.fn(), connectedAccount, toast };
});

vi.mock("axios", () => ({ default: { get: (...a: unknown[]) => mockAxiosGet(...a) }, isAxiosError: () => false }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount,
    campaign: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
    platformPost: { findFirst: vi.fn(async () => null) },
  },
}));
vi.mock("@/lib/encrypt", () => ({ encrypt: (v: string) => `encrypted:${v}` }));
vi.mock("@/lib/queue", () => ({ matchJobId: (u: string) => `match:${u}`, matchQueue: { add: vi.fn() } }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }) }));
vi.mock("@/lib/providers/post-for-me", () => ({ postForMeProvider: { syncPosts: vi.fn() } }));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: vi.fn() }));
vi.mock("@/lib/accounts/retire-superseded", () => ({
  retireSupersededAccounts: vi.fn(async () => ({ retiredAccountIds: [], repointedTargetIds: [], duplicateTargetIds: [] })),
}));

// ── The deal page, heavy children stubbed (as account-status-badge.test.tsx) ─
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "camp-1" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));
vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, whileHover, layout, ...rest } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});
vi.mock("recharts", () => {
  const Null = () => null;
  return {
    AreaChart: Null, Area: Null, XAxis: Null, YAxis: Null, CartesianGrid: Null, Tooltip: Null,
    ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => children ?? null,
  };
});
vi.mock("@/components/posts/PostCard", () => ({ PostCard: () => null }));
vi.mock("@/components/campaigns/InspirationSection", () => ({ InspirationSection: () => null }));
vi.mock("@/components/campaigns/CampaignStatsCard", () => ({ CampaignStatsCard: () => null }));
vi.mock("@/components/campaigns/ManualMatchPanel", () => ({ ManualMatchPanel: () => null, creatorMatchPanelEndpoints: () => ({}) }));
vi.mock("@/components/brand/DocumentList", () => ({ DocumentList: () => null }));
vi.mock("@/components/creator/PayoutInfoCard", () => ({ PayoutInfoCard: () => null }));
vi.mock("@/components/campaigns/CampaignLeaderboard", () => ({ CampaignLeaderboard: () => null }));
vi.mock("@/components/campaigns/CampaignCreatorLeaderboard", () => ({ CampaignCreatorLeaderboard: () => null }));
vi.mock("@/components/campaigns/analytics/CampaignAnalyticsSection", () => ({ CampaignAnalyticsSection: () => null }));
vi.mock("@/components/accounts/ConnectWarmupWarningModal", () => ({ ConnectWarmupWarningModal: () => null }));
vi.mock("@/components/ui/DateTimePicker", () => ({ DateTimePicker: () => null }));
vi.mock("@/components/ui/VideoLinks", () => ({ VideoLinks: () => null }));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ toasts: [], ...toast }),
}));
vi.mock("@/lib/oauth-popup", () => ({ startOAuthFlow: vi.fn() }));

import CampaignDetailPage from "@/app/campaigns/[id]/page";
import { reconcilePfmAccounts } from "@/lib/providers/pfm-reconcile";

const ORIGINAL_ENV = process.env;
const DEAL = "camp-1";

const oldChannel = (c: string): Row => ({
  id: `row-${c}`, userId: "user-1", platform: "YOUTUBE", platformUserId: c, provider: "POST_FOR_ME",
  providerAccountId: `sa_${c}`, accessToken: `encrypted:pfm:sa_${c}`, username: `channel-${c}`,
  campaignId: null, disconnectedAt: null, createdAt: new Date("2026-06-01T00:00:00Z"),
});

/** GET /api/campaigns/camp-1 with the deal's live rows (its connectedAccounts include),
 *  read from the table on every request. The connect poll runs the REAL reconcile. */
function serveDeal() {
  const deal = () => {
  const connectedAccounts = db.table
    .filter((r) => r.campaignId === DEAL && r.disconnectedAt == null)
    .map((r) => ({
      id: r.id, platform: r.platform, username: r.username, platformUserId: r.platformUserId, provider: r.provider,
      tokenExpiresAt: null, tokenExpired: false, cookieLinked: false, cookieExpired: false, cookieExpiresInDays: null,
      autoWarmup: false, createdAt: "2026-05-01T00:00:00.000Z",
    }));
  const campaign = {
    id: DEAL, name: "Spring Push", color: "#2563eb", description: null, brandId: null, brand: null,
    createdAt: "2026-05-01T00:00:00.000Z", paymentPerVideo: null, basePayMinViews: 0, viewBonuses: null,
    viewBonusMode: "REPLACE", cpmRate: null, cpmViewUnit: 1000, cpmCapViews: null, cpmTiers: null,
    defaultHashtags: null, notes: null, dailyVideos: 1, connectedAccounts, scheduledPosts: [],
    _count: { scheduledPosts: 0, connectedAccounts: connectedAccounts.length },
  };
  return campaign;
  };
  const res = (ok: boolean, body: unknown, status = ok ? 200 : 404) =>
    Promise.resolve({ ok, status, json: () => Promise.resolve(body), text: () => Promise.resolve("") } as Response);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `/api/campaigns/${DEAL}`) return res(true, deal());
    if (url.includes("/refresh-views")) return res(true, { refreshesRemaining: 1, maxRefreshes: 1, isAdmin: false });
    if (url.includes("/videos")) return res(true, { videos: [] });
    if (url.includes("/api/posts/graph-data")) return res(true, []);
    if (url.includes("/api/accounts/sync-from-pfm?") && url.includes("attach=true")) {
      return res(true, await reconcilePfmAccounts({ userId: "user-1", attachCampaignId: DEAL, connectedPlatform: "YOUTUBE" }));
    }
    if (url.includes("/api/accounts/sync-from-pfm")) return res(false, {}, 503);
    return res(false, {});
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  db.clock = 0;
  window.history.replaceState({}, "", `/campaigns/${DEAL}`);
  process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test" };
});
afterEach(() => {
  process.env = ORIGINAL_ENV;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("deal page: connecting one YouTube channel shows one YouTube block", () => {
  it("3 channels at Post for Me, the creator connects B: the deal shows only B", async () => {
    // A and C were connected before and sit unassigned; B is the new pick.
    db.table = [oldChannel("A"), oldChannel("C")];
    mockAxiosGet.mockResolvedValue({
      data: {
        data: ["A", "B", "C"].map((c) => ({ id: `sa_${c}`, platform: "youtube", username: `channel-${c}`, user_id: c, status: "connected" })),
      },
    });
    // The OAuth callback's reconcile (no account id reached it), then the
    // deal page's six connect polls — all unscoped attach reconciles.
    for (let i = 0; i < 7; i++) {
      await reconcilePfmAccounts({ userId: "user-1", attachCampaignId: DEAL, connectedPlatform: "YOUTUBE" });
    }

    serveDeal();
    render(<CampaignDetailPage />);
    await waitFor(() => expect(screen.getByText("Spring Push")).toBeTruthy());

    const accounts = document.querySelector('[data-tutorial="campaign-accounts"]') as HTMLElement;
    const youtubeCard = within(accounts).getByRole("heading", { name: "YouTube" }).closest(".p-5") as HTMLElement;
    expect(within(youtubeCard).getAllByRole("button", { name: "Disconnect account" })).toHaveLength(1);
    expect(within(youtubeCard).getByText("channel-B")).toBeTruthy();
    expect(within(youtubeCard).queryByText("channel-A")).toBeNull();
    expect(within(youtubeCard).queryByText("channel-C")).toBeNull();
  });

  it("several free channels and nothing says which was picked: the deal stays empty and the page says so (review F2)", async () => {
    // Redis down: no marker, no PFM ids. The creator reconnects one of three
    // channels they already had. The poll attaches none, and instead of going
    // quiet the page tells them to choose the channel for this deal.
    db.table = [oldChannel("A"), oldChannel("B"), oldChannel("C")];
    mockAxiosGet.mockResolvedValue({
      data: {
        data: ["A", "B", "C"].map((c) => ({ id: `sa_${c}`, platform: "youtube", username: `channel-${c}`, user_id: c, status: "connected" })),
      },
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    window.history.replaceState({}, "", `/campaigns/${DEAL}?success=youtube`);
    serveDeal();
    render(<CampaignDetailPage />);
    // The poll's 6 attempts, 3s apart.
    for (let i = 0; i < 10 && toast.info.mock.calls.length === 0; i++) await vi.advanceTimersByTimeAsync(3_100);

    expect(toast.info).toHaveBeenCalledWith(
      "YouTube connected. You have more than one YouTube account, so we did not pick one. Choose the one for this deal in Accounts.",
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(db.table.filter((r) => r.campaignId === DEAL)).toEqual([]);
  });
});
