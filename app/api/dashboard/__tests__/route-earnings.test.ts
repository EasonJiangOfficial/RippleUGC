/**
 * GET /api/dashboard — totalEarnings must align with finances/pay-cycle
 * (adversarial review finding 2, PR #280).
 *
 * The old revenue query gated the earnings scope on the campaign's CURRENT
 * pay config (4-way OR) + archivedAt:null, while finances/pay-cycle pay from
 * per-post SNAPSHOTS regardless. Zeroing out a deal or archiving the campaign
 * made already-earned snapshot dollars vanish from the dashboard while
 * finances kept paying them. The query now scopes to ALL user campaigns
 * (finances' scope):
 *
 *   - a SNAPSHOT-bearing post always counts (the snapshot proves it earned);
 *   - legacy never-snapshotted posts keep the one rule that matters: they
 *     price at the campaign's CURRENT config via the fallback — an
 *     unconfigured campaign falls back to a $0 rate, so they add nothing.
 *
 * Heavy collaborators (prisma, session, sync, queue) are mocked; the actual
 * pay math runs REAL code (lib/dashboard-earnings + lib/pay-aggregate) so
 * the asserted dollars are the canonical numbers.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
  getSiteSettings: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    scheduledPost: { count: vi.fn(), findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    platformPost: {
      aggregate: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
      findMany: vi.fn(),
    },
    unifiedVideo: { count: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: (id: string) => mocks.resolveActingUserId(id),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: () => mocks.getSiteSettings(),
}));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: vi.fn() }));
vi.mock("@/lib/queue", () => ({ matchQueue: { add: vi.fn() } }));
vi.mock("@/lib/matching/caption-match", () => ({ matchByCaption: vi.fn() }));
vi.mock("@/lib/matching/hash", () => ({ generateHashes: vi.fn() }));
vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: vi.fn(),
}));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/refresh-cap", () => ({ claimDailyRefresh: vi.fn() }));

import { GET } from "@/app/api/dashboard/route";
import { isStatsCall } from "./stats-row";

const USER_ID = "user-1";

function req() {
  return new NextRequest("http://localhost/api/dashboard");
}

/**
 * A campaign whose deal was ZEROED OUT and that was ARCHIVED — under the old
 * 4-way-OR + archivedAt gate it was excluded from the revenue scope entirely.
 */
function zeroedArchivedCampaign() {
  return {
    id: "camp-1",
    name: "Zeroed + archived",
    paymentPerVideo: null,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    archivedAt: new Date("2026-05-01T00:00:00Z"),
    connectedAccounts: [{ id: "acc-1" }],
  };
}

/** A post that SNAPSHOTTED a $35 base deal at sync time. */
function snapshotPost() {
  return {
    viewCount: 5000,
    connectedAccountId: "acc-1",
    postedAt: new Date("2026-04-15T00:00:00Z"),
    excludeFromEarnings: false,
    paymentPerVideoSnapshot: new Prisma.Decimal(35),
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "REPLACE",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: 1000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    manualEarningsOverride: null,
    unifiedVideoLink: null,
  };
}

/** A legacy post with NO snapshot at all. */
function legacyPost() {
  return {
    ...snapshotPost(),
    paymentPerVideoSnapshot: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: USER_ID,
    error: null,
  });
  mocks.getSiteSettings.mockResolvedValue({
    maxFreeRefreshes: 1,
    maxProRefreshes: 3,
    maxMaxRefreshes: 10,
    viewFreezeDays: 0,
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    plan: "FREE",
    adminRole: null,
    dashboardRefreshCount: 0,
    dashboardRefreshDate: null,
  });
  mocks.prisma.scheduledPost.count.mockResolvedValue(0);
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  // The route runs TWO campaign.findMany queries: the campaigns LIST (still
  // active-only — selects connectedAccounts + _count) and the REVENUE scope
  // (selects the pay columns). Route on the select shape.
  mocks.prisma.campaign.findMany.mockImplementation(
    (args: { select?: Record<string, unknown> }) =>
      Promise.resolve(
        args?.select && "paymentPerVideo" in args.select
          ? [zeroedArchivedCampaign()]
          : [],
      ),
  );
  mocks.prisma.platformPost.aggregate.mockResolvedValue({
    _sum: { viewCount: 0, likeCount: 0, commentCount: 0 },
    _count: 0,
  });
  mocks.prisma.platformPost.count.mockResolvedValue(0);
  mocks.prisma.platformPost.groupBy.mockResolvedValue([]);
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
  mocks.prisma.unifiedVideo.count.mockResolvedValue(0);
});


/**
 * The earnings lane is not the only `platformPost.findMany`: the stats lane
 * (views/likes/comments/videos, SAME_VIDEO_SELECT) is one too. Select by
 * SELECT shape, never by position.
 */
/** Serve `rows` to the earnings lane only; the stats lane reads none. */
function earningsRows(rows: unknown[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mocks.prisma.platformPost.findMany.mockImplementation((args: any) =>
    Promise.resolve(isStatsCall(args) ? [] : rows),
  );
}

function earningsLaneCall() {
  return mocks.prisma.platformPost.findMany.mock.calls.find(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (c: any) => c[0]?.select?.excludeFromEarnings,
  )![0];
}

describe("GET /api/dashboard — snapshot earnings survive campaign config changes", () => {
  it("keeps a snapshot-bearing post's earnings when the campaign deal was zeroed out AND archived", async () => {
    earningsRows([snapshotPost()]);

    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(200);
    // The $35 snapshot pays exactly like finances/pay-cycle would — the
    // campaign's CURRENT (zeroed) config and archive state are irrelevant.
    expect(body.totalEarnings).toBe(35);
  });

  it("scopes the revenue query to ALL user campaigns — no pay-config OR-gate, no archivedAt gate", async () => {
    await GET(req());

    const revenueCall = mocks.prisma.campaign.findMany.mock.calls.find(
      ([args]) => args?.select && "paymentPerVideo" in args.select,
    );
    expect(revenueCall).toBeDefined();
    // Aligned with finances: the scope is the user's campaigns, period.
    expect(revenueCall![0].where).toEqual({ userId: USER_ID });
  });

  it("legacy (never-snapshotted) posts under an unconfigured campaign contribute $0 (kept rule: legacy prices at CURRENT config)", async () => {
    earningsRows([legacyPost()]);

    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(200);
    // No snapshot → fallback to the campaign's current config, which is a
    // $0/no-bonus/no-CPM rate here — self-gating, no dollars invented.
    expect(body.totalEarnings).toBe(0);
  });

  it("legacy posts under a CONFIGURED campaign still price at the current rate (finances parity for legacy rows)", async () => {
    mocks.prisma.campaign.findMany.mockImplementation(
      (args: { select?: Record<string, unknown> }) =>
        Promise.resolve(
          args?.select && "paymentPerVideo" in args.select
            ? [
                {
                  ...zeroedArchivedCampaign(),
                  paymentPerVideo: new Prisma.Decimal(20),
                },
              ]
            : [],
        ),
    );
    earningsRows([legacyPost()]);

    const res = await GET(req());
    const body = await res.json();

    expect(body.totalEarnings).toBe(20);
  });
});

// ─── C5: the dashboard and the ledger must share ONE exclusion definition ────
//
// The earnings query used to hard-filter `excludeFromEarnings: false,
// markedIrrelevantAt: null` inside its Prisma `where`. That is a ROW-level
// filter, and /api/finances + lib/pay-cycle-service compose the same two flags
// at the GROUP level over the FULL UnifiedVideo group. A partially-flagged
// cross-platform group therefore lost only its flagged member to the `where`,
// reached calcSnapshotDashboardEarnings looking clean, and paid full price here
// while the ledger paid $0 — production carried $40 of exactly this.
//
// The filter now lives in ONE place (the group composition), so these tests pin
// both halves: the `where` must not filter, and the total must match the ledger.

/** One member of a 3-platform UnifiedVideo group at a $20 snapshot. */
function groupMember(over: {
  id: string;
  accountId?: string;
  viewCount?: number;
  markedIrrelevantAt?: Date | null;
  excludeFromEarnings?: boolean;
}) {
  return {
    ...snapshotPost(),
    id: over.id,
    connectedAccountId: over.accountId ?? "acc-1",
    viewCount: over.viewCount ?? 1000,
    paymentPerVideoSnapshot: new Prisma.Decimal(20),
    excludeFromEarnings: over.excludeFromEarnings ?? false,
    markedIrrelevantAt: over.markedIrrelevantAt ?? null,
    unifiedVideoLink: { unifiedVideoId: "uv-1" },
  };
}

describe("GET /api/dashboard — earnings exclusion is composed, never pre-filtered (C5)", () => {
  it("does NOT filter excludeFromEarnings / markedIrrelevantAt in the earnings query", async () => {
    await GET(req());

    const where = earningsLaneCall().where;
    // Filtering here is what forked the two surfaces. Composition happens in
    // lib/dashboard-earnings.ts, over the whole group.
    expect(where).not.toHaveProperty("excludeFromEarnings");
    expect(where).not.toHaveProperty("markedIrrelevantAt");
  });

  it("SELECTS markedIrrelevantAt, so the composition can see it", async () => {
    await GET(req());

    const select = earningsLaneCall().select;
    expect(select.markedIrrelevantAt).toBe(true);
    expect(select.excludeFromEarnings).toBe(true);
  });

  it("pays $0 for a group with ONE markedIrrelevantAt member — the ledger's answer", async () => {
    earningsRows([
      groupMember({ id: "pp-1", viewCount: 3000 }),
      groupMember({ id: "pp-2", viewCount: 2000 }),
      groupMember({
        id: "pp-3",
        viewCount: 1000,
        markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
      }),
    ]);

    const body = await (await GET(req())).json();
    // Pre-fix: the flagged row never reached the calc, the survivors looked
    // like a clean group, and this was 20 while /api/finances said 0.
    expect(body.totalEarnings).toBe(0);
  });

  it("still pays $20 for the same group with NO member flagged", async () => {
    earningsRows([
      groupMember({ id: "pp-1", viewCount: 3000 }),
      groupMember({ id: "pp-2", viewCount: 2000 }),
      groupMember({ id: "pp-3", viewCount: 1000 }),
    ]);

    const body = await (await GET(req())).json();
    expect(body.totalEarnings).toBe(20);
  });

  it("an excludeFromEarnings STANDALONE row still contributes $0 without the where-filter", async () => {
    earningsRows([
      { ...snapshotPost(), id: "pp-1", excludeFromEarnings: true, markedIrrelevantAt: null },
    ]);

    const body = await (await GET(req())).json();
    expect(body.totalEarnings).toBe(0);
  });
});

// ─── Org-root display filter (task #75 D3) ────────────────────────────────────
// The campaigns LIST query (select WITHOUT paymentPerVideo) feeds the dashboard
// campaign chips. The org's ROOT program campaign (userId === brandId) is loaded
// by `userId: userId!` for an isCreatorEnabled brand owner but must NEVER appear
// as one of "their" creator campaigns. brandId is selected only to drive the
// filter and is dropped from the wire.

function displayCampaign(over: {
  id: string;
  name: string;
  brandId: string | null;
}) {
  return {
    id: over.id,
    name: over.name,
    color: "#6366f1",
    brandId: over.brandId,
    connectedAccounts: [{ id: `${over.id}-a1`, platform: "TIKTOK", username: "u" }],
    _count: { scheduledPosts: 0 },
  };
}

describe("GET /api/dashboard — org-root campaign filtered from the chips list", () => {
  function withDisplayCampaigns(
    rows: ReturnType<typeof displayCampaign>[],
  ) {
    mocks.prisma.campaign.findMany.mockImplementation(
      (args: { select?: Record<string, unknown> }) =>
        Promise.resolve(
          args?.select && "paymentPerVideo" in args.select ? [] : rows,
        ),
    );
  }

  it("EXCLUDES the org-root campaign and NEVER leaks brandId on the wire", async () => {
    withDisplayCampaigns([
      displayCampaign({ id: "c-normal", name: "Normal", brandId: null }),
      displayCampaign({ id: "c-root", name: "Org Root", brandId: USER_ID }),
      displayCampaign({ id: "c-replica", name: "Replica", brandId: "brand-OTHER" }),
    ]);

    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);

    const ids = body.campaigns.map((c: { id: string }) => c.id);
    expect(ids).toEqual(["c-normal", "c-replica"]);
    expect(ids).not.toContain("c-root");
    // brandId is a filter-only column — it must be stripped from every chip.
    for (const c of body.campaigns) {
      expect(c).not.toHaveProperty("brandId");
    }
  });

  it("returns an EMPTY chips list when the only campaign is org-root", async () => {
    withDisplayCampaigns([
      displayCampaign({ id: "c-root", name: "Org Root", brandId: USER_ID }),
    ]);

    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.campaigns).toEqual([]);
  });

  it("does NOT filter a normal creator campaign (happy path — no over-blocking)", async () => {
    withDisplayCampaigns([
      displayCampaign({ id: "c-normal", name: "Normal", brandId: null }),
    ]);

    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.campaigns.map((c: { id: string }) => c.id)).toEqual(["c-normal"]);
  });
});
