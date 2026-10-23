/**
 * GET /api/posts — the row window must never spend its budget on FINISHED work.
 *
 * THE DEFECT THIS PINS (production, 2026-08-02): the route was one
 * `findMany({ orderBy: [{ sortOrder: "desc" }, …], take: 500 })`. `sortOrder`
 * is not a recency proxy — a never-dragged planner row keeps the schema default
 * `0`, while published/errored rows carry `Date.now()`-scale values written by
 * the draft route. So the cap ranked EVERY finished row above EVERY untouched
 * planner row and then cut from the bottom: the reporting account had 609
 * listable rows and lost 109 NOT_STARTED ones, split 64/45 across two campaigns
 * whose cards correctly read 67 and 70. The campaign card was right; the
 * planner was hiding rows and calling it a total.
 *
 * The fixture below reproduces exactly that shape (600 POSTED rows with high
 * sortOrders + 200 NOT_STARTED rows at sortOrder 0). Against the old
 * single-query route the window is 500 POSTED rows and ZERO planner rows.
 *
 * SIM-VS-LIVE: Prisma is mocked, so this proves the route's query SHAPE and
 * merge (which leg each row lands in, the cap, the wire order, the truncation
 * signal) — not Postgres' own ordering.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { PLANNER_ROW_CAP, PLANNER_HIDDEN_HEADER } from "@/lib/planner/window";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    scheduledPost: { findMany: vi.fn(), count: vi.fn() },
    campaign: { findMany: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    trendingFormat: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://pub/${p}` }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: vi.fn() }, enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(),
  incrementPostUsage: vi.fn(),
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: vi.fn(() => "FREE"),
}));
vi.mock("@/lib/ultra/snap-schedule", () => ({
  createManagedUltraPost: vi.fn(),
  isVaGridManaged: vi.fn(() => false),
}));
vi.mock("@/lib/ultra/dispatch-effects", () => ({ mintWarmupTasks: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
}));
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn() }));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));

import { GET } from "@/app/api/posts/route";

const USER = "user-1";

interface Row {
  id: string;
  userId: string;
  campaignId: string | null;
  status: string;
  creativePhase: string;
  sortOrder: number;
  scheduledAt: Date;
  videoId: string | null;
  video: null;
  targets: never[];
  plannedEditRequests: never[];
  description: string;
  trendingFormatId: null;
  autoFeedbackOverride: null;
  reviewPublicId: null;
  reviewLinkExpiresAt: null;
  reviewLinkRevokedAt: null;
}

function row(
  id: string,
  creativePhase: string,
  sortOrder: number,
  scheduledAtMs: number,
): Row {
  return {
    id,
    userId: USER,
    campaignId: "camp-1",
    status: creativePhase === "POSTED" ? "PUBLISHED" : "SCHEDULED",
    creativePhase,
    sortOrder,
    scheduledAt: new Date(scheduledAtMs),
    videoId: null,
    video: null,
    targets: [], plannedEditRequests: [],
    description: "d",
    trendingFormatId: null,
    autoFeedbackOverride: null,
    reviewPublicId: null,
    reviewLinkExpiresAt: null,
    reviewLinkRevokedAt: null,
  };
}

/**
 * Production shape: 600 finished rows carrying big `Date.now()`-scale
 * sortOrders, 200 untouched planner rows sitting at the schema default 0.
 */
const POSTED_ROWS = Array.from({ length: 600 }, (_, i) =>
  row(`posted-${String(i).padStart(3, "0")}`, "POSTED", 1_900_000 + i, 1_000 + i),
);
const PLANNER_ROWS = Array.from({ length: 200 }, (_, i) =>
  row(`plan-${String(i).padStart(3, "0")}`, "NOT_STARTED", 0, 5_000 + i),
);
const ALL_ROWS = [...POSTED_ROWS, ...PLANNER_ROWS];

/**
 * Independent stand-in for Postgres `ORDER BY`, driven off the args the route
 * actually passes — deliberately NOT `comparePlannerWireOrder`, so the test
 * can catch a merge that disagrees with the route's own `orderBy`.
 */
function applyOrderBy(rows: Row[], orderBy: Array<Record<string, string>>): Row[] {
  return [...rows].sort((a, b) => {
    for (const clause of orderBy) {
      const [field, dir] = Object.entries(clause)[0]!;
      const av = (a as unknown as Record<string, unknown>)[field];
      const bv = (b as unknown as Record<string, unknown>)[field];
      let cmp = 0;
      if (av instanceof Date && bv instanceof Date) cmp = av.getTime() - bv.getTime();
      else if (typeof av === "number" && typeof bv === "number") cmp = av - bv;
      else cmp = String(av).localeCompare(String(bv));
      if (cmp !== 0) return dir === "desc" ? -cmp : cmp;
    }
    return 0;
  });
}

type FindManyArgs = {
  where: {
    creativePhase?: { in?: string[]; notIn?: string[] };
    NOT?: Record<string, unknown>;
  };
  orderBy: Array<Record<string, string>>;
  take: number;
  include?: { targets?: { where?: unknown } };
};

const findManyCalls: FindManyArgs[] = [];

function fakeFindMany(args: FindManyArgs) {
  findManyCalls.push(args);
  const phase = args.where.creativePhase;
  let rows = ALL_ROWS;
  if (phase?.notIn) rows = rows.filter((r) => !phase.notIn!.includes(r.creativePhase));
  if (phase?.in) rows = rows.filter((r) => phase.in!.includes(r.creativePhase));
  return Promise.resolve(applyOrderBy(rows, args.orderBy).slice(0, args.take));
}

beforeEach(() => {
  vi.clearAllMocks();
  findManyCalls.length = 0;
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: USER,
    sessionUserId: USER,
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
  mocks.prisma.trendingFormat.findMany.mockResolvedValue([]);
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  mocks.prisma.user.findUnique.mockResolvedValue({ reviewLinksDisabled: false });
  mocks.prisma.scheduledPost.findMany.mockImplementation(fakeFindMany);
  mocks.prisma.scheduledPost.count.mockResolvedValue(ALL_ROWS.length);
});

function req() {
  return new NextRequest("http://localhost/api/posts");
}

describe("GET /api/posts — the window must not spend its budget on finished work", () => {
  it("returns EVERY active planner row even when finished rows outnumber the cap", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ id: string }>;
    const ids = new Set(body.map((p) => p.id));

    // THE PIN: all 200 NOT_STARTED rows survive. Pre-fix this was 0 of 200 —
    // 600 POSTED rows with higher sortOrders consumed the entire window.
    const missing = PLANNER_ROWS.filter((r) => !ids.has(r.id));
    expect(missing).toHaveLength(0);

    // The cap is still a cap; the POSTED leg simply takes what is left.
    expect(body).toHaveLength(PLANNER_ROW_CAP);
    expect(body.filter((p) => p.id.startsWith("posted-"))).toHaveLength(
      PLANNER_ROW_CAP - PLANNER_ROWS.length,
    );
  });

  it("emits the merged list in the route's own wire order (sortOrder desc, scheduledAt asc, id asc)", async () => {
    const res = await GET(req());
    const body = (await res.json()) as Array<{ id: string }>;

    const returned = ALL_ROWS.filter((r) => body.some((p) => p.id === r.id));
    const expected = applyOrderBy(returned, [
      { sortOrder: "desc" },
      { scheduledAt: "asc" },
      { id: "asc" },
    ]).map((r) => r.id);

    expect(body.map((p) => p.id)).toEqual(expected);
  });

  it("keeps the cancelled-shell filter and the cap on BOTH legs", async () => {
    await GET(req());
    expect(findManyCalls).toHaveLength(2);

    for (const call of findManyCalls) {
      expect(call.where.NOT).toEqual({
        status: "CANCELLED",
        videoId: null,
        targets: { none: {} },
        description: "",
        creativePhase: "NOT_STARTED",
        // ⛳ NARROWS the hide, never widens it (2026-08-31). An abandoned Plan
        // flow leaves a row that matches every column above while an
        // `EditRequest` holds 4 charged EDIT credits pointing at it, so the
        // dismiss hid paid work forever. See
        // `__tests__/abandoned-plan-flow-editing-row.test.ts`.
        plannedEditRequests: { none: {} },
        // Typed hashtags, same class, same date. The composer autosaves the
        // caption step as it is typed, and a row carrying only tags was still
        // an empty shell. Pairs with `isAutoGeneratedShell`'s `hashtags` arm.
        hashtags: null,
      });
      expect(call.take).toBeLessThanOrEqual(PLANNER_ROW_CAP);
    }
    // Active leg first, at the full cap; terminal leg gets only the remainder.
    expect(findManyCalls[0]!.where.creativePhase).toEqual({
      notIn: ["POSTED"],
    });
    expect(findManyCalls[0]!.take).toBe(PLANNER_ROW_CAP);
    expect(findManyCalls[1]!.where.creativePhase).toEqual({ in: ["POSTED"] });
    expect(findManyCalls[1]!.take).toBe(PLANNER_ROW_CAP - PLANNER_ROWS.length);
  });

  it("reports the rows it could not return via the truncation header", async () => {
    const res = await GET(req());
    expect(res.headers.get(PLANNER_HIDDEN_HEADER)).toBe(
      String(ALL_ROWS.length - PLANNER_ROW_CAP),
    );
  });

  it("skips the terminal leg entirely when active rows already fill the cap", async () => {
    const manyActive = Array.from({ length: PLANNER_ROW_CAP + 40 }, (_, i) =>
      row(`act-${String(i).padStart(4, "0")}`, "FILMING", 0, 1_000 + i),
    );
    mocks.prisma.scheduledPost.findMany.mockImplementation((args: FindManyArgs) => {
      findManyCalls.push(args);
      const phase = args.where.creativePhase;
      const rows = phase?.in ? [] : manyActive;
      return Promise.resolve(applyOrderBy(rows, args.orderBy).slice(0, args.take));
    });
    mocks.prisma.scheduledPost.count.mockResolvedValue(manyActive.length);

    const res = await GET(req());
    const body = (await res.json()) as Array<{ id: string }>;

    expect(findManyCalls).toHaveLength(1);
    expect(body).toHaveLength(PLANNER_ROW_CAP);
    expect(res.headers.get(PLANNER_HIDDEN_HEADER)).toBe("40");
  });

  it("reports 0 hidden — and runs no count query — when everything fits", async () => {
    mocks.prisma.scheduledPost.findMany.mockImplementation((args: FindManyArgs) => {
      findManyCalls.push(args);
      const phase = args.where.creativePhase;
      const rows = phase?.in ? [] : PLANNER_ROWS;
      return Promise.resolve(applyOrderBy(rows, args.orderBy).slice(0, args.take));
    });

    const res = await GET(req());
    const body = (await res.json()) as Array<{ id: string }>;

    expect(body).toHaveLength(PLANNER_ROWS.length);
    expect(res.headers.get(PLANNER_HIDDEN_HEADER)).toBe("0");
    expect(mocks.prisma.scheduledPost.count).not.toHaveBeenCalled();
  });
});
