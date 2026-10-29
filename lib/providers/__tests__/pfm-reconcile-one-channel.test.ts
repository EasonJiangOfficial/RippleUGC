/**
 * One connect binds ONE channel (owner, 2026-10-23: "When I connect to a
 * specific YouTube account, it connects to all of them for the same campaign"
 * / "it shows multiple blocks of YouTube channels connected to the same UGC
 * deal").
 *
 * THE BUG: #1849 limited the per-platform slot block in reconcilePfmAccounts
 * to Facebook. An UNSCOPED attach reconcile — the deal page's connect poll
 * (POST /api/accounts/sync-from-pfm?attach=true&platform=youtube), and the
 * OAuth callback when no PFM account id reaches it — sees every channel of the
 * creator's Post for Me user, and adopted EVERY free one onto the deal. The
 * deal page renders one block per row.
 *
 * The rows live in an in-memory table, so each run sees what the last one
 * wrote: a callback reconcile followed by the page's poll, exactly as in
 * production.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };
let table: Row[] = [];
// Each insert gets its own, later createdAt — as the DB's now() default does.
// One shared `new Date()` per run hid the createdAt ordering (review F5).
let clock = 0;
const mockAxiosGet = vi.fn();

function matches(row: Row, where: Record<string, unknown> = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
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
}
const byKey = (k: { userId: string; platform: string; platformUserId: string }) =>
  table.find((r) => r.userId === k.userId && r.platform === k.platform && r.platformUserId === k.platformUserId);

/* eslint-disable @typescript-eslint/no-explicit-any */
const connectedAccount = {
  findUnique: vi.fn(async ({ where }: any) => {
    const r = where.userId_platform_platformUserId ? byKey(where.userId_platform_platformUserId) : table.find((x) => x.id === where.id);
    return r ? { ...r } : null;
  }),
  findFirst: vi.fn(async ({ where, orderBy }: any) => {
    const hits = table.filter((r) => matches(r, where));
    if (orderBy?.createdAt === "desc") hits.sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime());
    return hits[0] ? { ...hits[0] } : null;
  }),
  findMany: vi.fn(async ({ where }: any) => table.filter((r) => matches(r, where))),
  upsert: vi.fn(async ({ where, create, update }: any) => {
    const r = byKey(where.userId_platform_platformUserId);
    if (r) return { ...Object.assign(r, update) };
    const row = { id: `row-${create.platformUserId}`, disconnectedAt: null, campaignId: null, createdAt: new Date(Date.now() + ++clock * 5), ...create };
    table.push(row);
    return { ...row };
  }),
  update: vi.fn(async ({ where, data }: any) => ({ ...Object.assign(table.find((x) => x.id === where.id)!, data) })),
  updateMany: vi.fn(async ({ where, data }: any) => {
    const hit = table.filter((r) => matches(r, where));
    hit.forEach((r) => Object.assign(r, data));
    return { count: hit.length };
  }),
};
/* eslint-enable @typescript-eslint/no-explicit-any */

vi.mock("axios", () => ({
  default: { get: (...a: unknown[]) => mockAxiosGet(...a) },
  isAxiosError: () => false,
}));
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

const ORIGINAL_ENV = process.env;
const DEAL = "deal-D";
const LONG_AGO = new Date("2026-06-01T00:00:00Z");
const slug = { YOUTUBE: "youtube", INSTAGRAM: "instagram", TIKTOK: "tiktok" } as const;
type P = keyof typeof slug;

/** A local row for channel `c`. Defaults: orphaned, live, created long ago. */
function row(c: string, platform: P, over: Partial<Row> = {}): Row {
  return {
    id: `row-${c}`,
    userId: "user-1",
    platform,
    platformUserId: c,
    provider: "POST_FOR_ME",
    providerAccountId: `sa_${c}`,
    accessToken: `encrypted:pfm:sa_${c}`,
    username: c,
    campaignId: null,
    disconnectedAt: null,
    createdAt: LONG_AGO,
    ...over,
  };
}

/** PFM lists these channels (in this order) for the creator. */
function pfmLists(channels: string[], platform: P = "YOUTUBE") {
  mockAxiosGet.mockResolvedValue({
    data: { data: channels.map((c) => ({ id: `sa_${c}`, platform: slug[platform], username: c, user_id: c, status: "connected" })) },
  });
}

async function reconcile(platform: P = "YOUTUBE", providerAccountIds?: string[]) {
  const { reconcilePfmAccounts } = await import("../pfm-reconcile");
  return reconcilePfmAccounts({
    userId: "user-1",
    attachCampaignId: DEAL,
    connectedPlatform: platform,
    ...(providerAccountIds ? { providerAccountIds } : {}),
  });
}

/** The callback's reconcile, then the deal page's six polls. Returns the last poll's result. */
async function connectFlow(platform: P = "YOUTUBE", campaignId = DEAL) {
  const { reconcilePfmAccounts } = await import("../pfm-reconcile");
  let last;
  for (let i = 0; i < 7; i++) {
    last = await reconcilePfmAccounts({ userId: "user-1", attachCampaignId: campaignId, connectedPlatform: platform });
  }
  return last!;
}

/** Channels on the deal, the way the deal page reads them (live rows). */
const onDeal = (platform: P = "YOUTUBE") =>
  table.filter((r) => r.campaignId === DEAL && r.platform === platform && r.disconnectedAt == null).map((r) => r.platformUserId);

describe("reconcilePfmAccounts: one connect binds one channel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    table = [];
    clock = 0;
    process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test" };
  });
  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it.each(["absent", "listed"])("direct channel already on deal: unrelated PFM choices (%s direct) do not produce a warning or attach", async (listed) => {
    process.env.YOUTUBE_DIRECT_ROLLOUT = "all";
    table = [row("DIRECT", "YOUTUBE", { provider: "YOUTUBE_DIRECT", campaignId: DEAL }), row("A", "YOUTUBE"), row("C", "YOUTUBE", { disconnectedAt: new Date() })];
    pfmLists(listed === "listed" ? ["DIRECT", "A", "NEW", "C"] : ["A", "NEW", "C"]);
    const result = await reconcile();
    expect(result.accountPick).toBe(false);
    expect(onDeal()).toEqual(["DIRECT"]);
  });

  it.each(["other deal", "disconnected"])("a direct channel on %s does not suppress a genuine multiple-channel choice", async (state) => {
    process.env.YOUTUBE_DIRECT_ROLLOUT = "all";
    table = [row("DIRECT", "YOUTUBE", { provider: "YOUTUBE_DIRECT", campaignId: state === "other deal" ? "other" : DEAL, disconnectedAt: state === "disconnected" ? new Date() : null }), row("A", "YOUTUBE"), row("C", "YOUTUBE")];
    pfmLists(["A", "C"]);
    const result = await reconcile();
    expect(result.accountPick).toBe(true);
  });

  it.each(["YOUTUBE", "INSTAGRAM", "TIKTOK"] as const)(
    "%s: 3 channels, the creator connects B to deal D, and only B lands on D (the reported bug)",
    async (platform) => {
      // A and C were connected before and sit unassigned; B is new. PFM lists
      // A first, so list order must not decide.
      table = [row("A", platform), row("C", platform)];
      pfmLists(["A", "B", "C"], platform);
      await connectFlow(platform);
      expect(onDeal(platform)).toEqual(["B"]);
      expect(table.find((r) => r.platformUserId === "A")!.campaignId).toBeNull();
      expect(table.find((r) => r.platformUserId === "C")!.campaignId).toBeNull();
    },
  );

  it("the webhook minted B's row first but could not bind it (Redis down): still only B", async () => {
    table = [row("A", "YOUTUBE"), row("B", "YOUTUBE", { createdAt: new Date(Date.now() - 20_000) }), row("C", "YOUTUBE")];
    pfmLists(["A", "B", "C"]);
    await connectFlow();
    expect(onDeal()).toEqual(["B"]);
  });

  it("the webhook already bound B: the poll adds nothing, and a soft-disconnected channel comes back unassigned", async () => {
    table = [
      row("A", "YOUTUBE"),
      row("B", "YOUTUBE", { campaignId: DEAL, createdAt: new Date() }),
      row("C", "YOUTUBE", { campaignId: DEAL, disconnectedAt: new Date("2026-10-01") }),
    ];
    pfmLists(["A", "B", "C"]);
    await connectFlow();
    expect(onDeal()).toEqual(["B"]);
    expect(table.find((r) => r.platformUserId === "C")).toMatchObject({ campaignId: null, disconnectedAt: null });
  });

  it("an older channel connected minutes ago and left unassigned is not added by the poll after B lands", async () => {
    table = [row("A", "YOUTUBE", { createdAt: new Date(Date.now() - 5 * 60_000) })];
    pfmLists(["A", "B"]);
    await connectFlow();
    expect(onDeal()).toEqual(["B"]);
  });

  it("a deal that already has channel X keeps it, and B joins beside it (#1849): nothing evicted", async () => {
    table = [row("X", "YOUTUBE", { campaignId: DEAL }), row("A", "YOUTUBE")];
    pfmLists(["X", "A", "B"]);
    await connectFlow();
    expect(onDeal().sort()).toEqual(["B", "X"]);
    expect(connectedAccount.update).not.toHaveBeenCalled();
  });

  it("no new channel and several free ones: the poll cannot tell which was picked, so it attaches none and the deal page asks", async () => {
    table = [row("A", "YOUTUBE"), row("B", "YOUTUBE"), row("C", "YOUTUBE")];
    pfmLists(["A", "B", "C"]);
    const result = await connectFlow();
    expect(onDeal()).toEqual([]);
    expect(result.accountPick).toBe(true);
  });

  it("two channels new to us in one connect: list order does not pick, none is attached, and the deal page asks (review F1)", async () => {
    pfmLists(["B1", "B2"]);
    const result = await connectFlow();
    expect(onDeal()).toEqual([]);
    expect(result.accountPick).toBe(true);
  });

  it("a deal with X, and A and B new in one connect: X stays alone, nothing guessed, no ask (review F1)", async () => {
    table = [row("X", "YOUTUBE", { campaignId: DEAL })];
    pfmLists(["X", "A", "B"]);
    const result = await connectFlow();
    expect(onDeal()).toEqual(["X"]);
    expect(result.accountPick).toBe(false);
  });

  it("a channel an earlier connect left free minutes ago is not taken by the next connect on another deal (review F3)", async () => {
    // Connect 1 put B1 on deal X and left its sibling B2 free. Connect 2 is
    // for old channel A on this deal, unscoped: B2 is fresh, but it is not
    // this connect's pick.
    const twoMinAgo = Date.now() - 2 * 60_000;
    table = [
      row("A", "YOUTUBE"),
      row("B1", "YOUTUBE", { campaignId: "deal-X", createdAt: new Date(twoMinAgo) }),
      row("B2", "YOUTUBE", { createdAt: new Date(twoMinAgo + 5) }),
    ];
    pfmLists(["A", "B1", "B2"]);
    const result = await connectFlow();
    expect(onDeal()).toEqual([]);
    expect(table.find((r) => r.platformUserId === "B2")!.campaignId).toBeNull();
    expect(result.accountPick).toBe(true);
  });

  it("a reconnect of the creator's only free channel still fills an empty deal", async () => {
    table = [row("A", "YOUTUBE", { campaignId: "deal-other" }), row("B", "YOUTUBE", { disconnectedAt: new Date("2026-10-01") })];
    pfmLists(["A", "B"]);
    await connectFlow();
    expect(onDeal()).toEqual(["B"]);
    expect(table.find((r) => r.platformUserId === "A")!.campaignId).toBe("deal-other");
  });

  it("a SCOPED reconcile (the callback names B) attaches exactly B beside the deal's existing channel", async () => {
    table = [row("X", "YOUTUBE", { campaignId: DEAL }), row("A", "YOUTUBE"), row("B", "YOUTUBE")];
    pfmLists(["X", "A", "B"]);
    await reconcile("YOUTUBE", ["sa_B"]);
    expect(onDeal().sort()).toEqual(["B", "X"]);
  });
});
