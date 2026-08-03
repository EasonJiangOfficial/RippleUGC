/**
 * GET /api/campaigns/[id] — the Scheduled Posts window must spend its 20-row
 * budget on ACTIONABLE rows, and must say so when it truncates.
 *
 * THE DEFECT THIS PINS (production, 2026-08-02): the route loaded the list as a
 * relation include, `orderBy: { scheduledAt: "desc" }, take: 20`, and
 * app/campaigns/[id]/page.tsx then dropped every FINISHED status from that
 * already-truncated slice. The server chose by RECENCY, the client kept by
 * ACTIONABILITY — and `scheduledAt DESC` is exactly backwards for
 * actionability: an OVERDUE post has the OLDEST scheduledAt and therefore sorts
 * LAST, so it is the first row the cap throws away.
 *
 * Measured on production over the exact old window: 67 campaigns sat over the
 * 20-row cap, 35 of them hid actionable rows, and TWO admitted ZERO actionable
 * rows while actionable work existed — cmqr513rz0003l704xe0a7qky "Higgsfield"
 * (11 hidden) and cmpcvm2q00001l504bo0xyafj "Phrasly" (1 hidden). Both pages
 * rendered "No scheduled posts found." on top of overdue posts.
 *
 * The first fixture below is Higgsfield's exact shape: 46 recent finished rows
 * plus 11 older actionable ones. Against the OLD single-include route the
 * window is 20 finished rows and ZERO actionable ones.
 *
 * SIM-VS-LIVE: Prisma is mocked, but the mock HONORS `where.status`,
 * `orderBy` and `take` — so this proves which rows each leg selects, the cap
 * split, the merged wire order and the truncation signal. It does not prove
 * Postgres' own ordering.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import {
  CAMPAIGN_SCHEDULED_POSTS_ROW_CAP,
  CAMPAIGN_FINISHED_POST_STATUSES,
} from "@/lib/campaigns/scheduled-post-window";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    scheduledPost: { count: vi.fn(), findMany: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: (...args: unknown[]) => mocks.resolveActingUserId(...args),
}));
vi.mock("@/lib/community/session-scope", () => ({
  sessionControlsCampaign: vi.fn().mockResolvedValue(true),
  connectedAccountScopeWhere: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (k: string) => `https://public/${k}` }));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/campaign-delete", () => ({
  dissolveCampaign: vi.fn(),
  CampaignDeleteBlockedError: class extends Error {},
}));

import { GET } from "@/app/api/campaigns/[id]/route";

const USER = "user-1";
const CAMPAIGN_ID = "camp-1";
const FINISHED: readonly string[] = CAMPAIGN_FINISHED_POST_STATUSES;

interface Row {
  id: string;
  campaignId: string;
  status: string;
  scheduledAt: Date;
  videoId: null;
  video: null;
  targets: never[];
  description: string;
  user: { reviewLinksDisabled: boolean };
  autoFeedbackOverride: null;
  reviewPublicId: null;
  reviewLinkExpiresAt: null;
  reviewLinkRevokedAt: null;
}

function row(id: string, status: string, scheduledAtMs: number): Row {
  return {
    id,
    campaignId: CAMPAIGN_ID,
    status,
    scheduledAt: new Date(scheduledAtMs),
    videoId: null,
    video: null,
    targets: [],
    description: "d",
    user: { reviewLinksDisabled: false },
    autoFeedbackOverride: null,
    reviewPublicId: null,
    reviewLinkExpiresAt: null,
    reviewLinkRevokedAt: null,
  };
}

/**
 * Higgsfield's shape: 11 OVERDUE actionable rows (the oldest scheduledAt in
 * the campaign) buried under 46 recently-finished ones.
 */
const OVERDUE_ACTIONABLE = Array.from({ length: 11 }, (_, i) =>
  row(`actionable-${String(i).padStart(2, "0")}`, i % 3 === 0 ? "FAILED" : "SCHEDULED", 1_000 + i),
);
const RECENT_FINISHED = Array.from({ length: 46 }, (_, i) =>
  row(`finished-${String(i).padStart(2, "0")}`, "PUBLISHED", 900_000 + i),
);

/** Every row in the fixture campaign, in no particular order. */
let ALL_ROWS: Row[] = [];

function isActionable(r: Row): boolean {
  return !FINISHED.includes(r.status);
}

/**
 * Faithful-enough stand-in for `prisma.scheduledPost.findMany`: honours
 * `where.status.notIn` / `where.status.in`, the `orderBy` chain and `take`.
 * Without a take-honouring mock the cap can't be observed at all.
 */
function findManyImpl(args: {
  where?: { status?: { in?: string[]; notIn?: string[] } };
  orderBy?: Array<Record<string, "asc" | "desc">>;
  take?: number;
}): Promise<Row[]> {
  let rows = [...ALL_ROWS];
  const status = args.where?.status;
  if (status?.notIn) rows = rows.filter((r) => !status.notIn!.includes(r.status));
  if (status?.in) rows = rows.filter((r) => status.in!.includes(r.status));
  const orderBy = args.orderBy ?? [];
  rows.sort((a, b) => {
    for (const key of orderBy) {
      const [field, dir] = Object.entries(key)[0] as [keyof Row, "asc" | "desc"];
      const av = field === "scheduledAt" ? (a.scheduledAt as Date).getTime() : String(a[field]);
      const bv = field === "scheduledAt" ? (b.scheduledAt as Date).getTime() : String(b[field]);
      if (av === bv) continue;
      const cmp = av < bv ? -1 : 1;
      return dir === "desc" ? -cmp : cmp;
    }
    return 0;
  });
  return Promise.resolve(
    typeof args.take === "number" ? rows.slice(0, args.take) : rows,
  );
}

function countImpl(args: {
  where?: { status?: { in?: string[]; notIn?: string[] } };
}): Promise<number> {
  const status = args.where?.status;
  if (status?.notIn) return Promise.resolve(ALL_ROWS.filter((r) => !status.notIn!.includes(r.status)).length);
  if (status?.in) return Promise.resolve(ALL_ROWS.filter((r) => status.in!.includes(r.status)).length);
  return Promise.resolve(ALL_ROWS.length);
}

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}
function reqGet() {
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: USER,
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
  mocks.prisma.scheduledPost.findMany.mockImplementation(findManyImpl);
  mocks.prisma.scheduledPost.count.mockImplementation(countImpl);
  mocks.prisma.campaign.findFirst.mockImplementation(
    (args: { include?: { scheduledPosts?: { orderBy?: unknown; take?: number } } }) => {
      // Emulate the OLD relation include too, so reverting the fix reproduces
      // the real defect (a recency-ordered 20-row slice) rather than crashing.
      const inc = args.include?.scheduledPosts;
      const scheduledPosts = inc
        ? [...ALL_ROWS]
            .sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime())
            .slice(0, inc.take ?? ALL_ROWS.length)
        : undefined;
      return Promise.resolve({
        id: CAMPAIGN_ID,
        userId: USER,
        name: "Higgsfield",
        brandId: null,
        masterCampaignId: null,
        logo: null,
        color: null,
        brand: null,
        connectedAccounts: [],
        paymentPerVideo: null,
        cpmRate: null,
        budgetCap: null,
        _count: { scheduledPosts: ALL_ROWS.length, connectedAccounts: 0 },
        ...(scheduledPosts ? { scheduledPosts } : {}),
      });
    },
  );
});

describe("GET /api/campaigns/[id] — actionable-first post window", () => {
  it("admits every overdue/actionable row a recency-ordered window buried (Higgsfield: 11 hidden → 0)", async () => {
    ALL_ROWS = [...RECENT_FINISHED, ...OVERDUE_ACTIONABLE];

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
    const body = await res.json();

    const returnedIds = new Set(
      (body.scheduledPosts as Array<{ id: string }>).map((p) => p.id),
    );
    // THE REGRESSION: under the old `scheduledAt DESC` take-20 include, this
    // set was 20 PUBLISHED rows and the page rendered "No scheduled posts
    // found." while 11 actionable posts existed.
    for (const r of OVERDUE_ACTIONABLE) {
      expect(returnedIds.has(r.id)).toBe(true);
    }
    expect(body.scheduledPosts).toHaveLength(CAMPAIGN_SCHEDULED_POSTS_ROW_CAP);
    expect(body.scheduledPostsHidden).toBe(0);
  });

  it("spends the leftover budget on finished rows, newest-first", async () => {
    ALL_ROWS = [...RECENT_FINISHED, ...OVERDUE_ACTIONABLE];

    const body = await (await GET(reqGet(), params())).json();
    const finished = (body.scheduledPosts as Array<{ id: string; status: string }>)
      .filter((p) => FINISHED.includes(p.status))
      .map((p) => p.id);

    expect(finished).toHaveLength(CAMPAIGN_SCHEDULED_POSTS_ROW_CAP - OVERDUE_ACTIONABLE.length);
    // The 9 most RECENT finished rows are finished-45 … finished-37.
    expect(finished).toContain("finished-45");
    expect(finished).not.toContain("finished-00");
  });

  it("reports the actionable rows it could not fit instead of letting the cap read as a count", async () => {
    // 25 actionable rows against a 20-row cap → 5 hidden, and the 20 OLDEST
    // (most overdue) are the ones kept.
    ALL_ROWS = Array.from({ length: 25 }, (_, i) =>
      row(`a-${String(i).padStart(2, "0")}`, "SCHEDULED", 1_000 + i),
    );

    const body = await (await GET(reqGet(), params())).json();

    expect(body.scheduledPosts).toHaveLength(CAMPAIGN_SCHEDULED_POSTS_ROW_CAP);
    expect(body.scheduledPostsHidden).toBe(5);
    const ids = (body.scheduledPosts as Array<{ id: string }>).map((p) => p.id);
    expect(ids).toContain("a-00"); // most overdue — kept
    expect(ids).not.toContain("a-24"); // least urgent — cut
  });

  it("returns the campaign's original wire order (scheduledAt DESC) when it is under the cap", async () => {
    ALL_ROWS = [
      row("mid", "SCHEDULED", 5_000),
      row("old", "FAILED", 1_000),
      row("new", "PUBLISHED", 9_000),
    ];

    const body = await (await GET(reqGet(), params())).json();
    expect((body.scheduledPosts as Array<{ id: string }>).map((p) => p.id)).toEqual([
      "new",
      "mid",
      "old",
    ]);
    expect(body.scheduledPostsHidden).toBe(0);
  });
});
