/**
 * POST /api/videos/from-drive-batch — a Drive import must NOT inherit the
 * `sortOrder = 0` sentinel.
 *
 * THE DEFECT THIS PINS (production, 2026-08-02): `buildData` omitted
 * `sortOrder`, so Prisma wrote the column's `@default(0)`. `sortOrder` is the
 * planner's PRIMARY sort key (`ORDER BY "sortOrder" DESC, "scheduledAt" ASC,
 * "id" ASC` — app/api/posts/route.ts), and every OTHER writer sets it
 * explicitly at `INITIAL_TOP_SORT_ORDER` (1_000_000) or Date.now() scale. A
 * freshly delivered Drive video therefore ranked BELOW every other row in its
 * column — newest work at the very bottom, under months-old posts.
 *
 * Probe on production 2026-08-02: 818 ScheduledPosts at the sentinel, 770 of
 * them joined to a Video with a driveFileId, 224 created in the last 7 days —
 * actively producing, not a legacy backlog.
 *
 * It also RE-ARMS the row-loss half of the window bug fixed in 94870ef5: the
 * planner's active leg cuts at `PLANNER_ROW_CAP` in exactly this order, so
 * sentinel rows are the first active rows a heavy account would lose.
 *
 * SIM-VS-LIVE: Prisma is mocked — this asserts the `data` the route hands
 * Prisma, not the committed row.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { INITIAL_TOP_SORT_ORDER, MIN_SORT_ORDER } from "@/lib/planner/sort-order";

const requireSessionMock = vi.fn();
const requireProUserMock = vi.fn();
const checkRateLimitMock = vi.fn();
const canCreatePostMock = vi.fn();
const incrementPostUsageMock = vi.fn();
const uploadBufferMock = vi.fn();
const deleteStorageObjectMock = vi.fn();
const connectedAccountFindManyMock = vi.fn();
// Backs the accounts-gate (lib/posts/require-linked-account-campaign.ts).
const connectedAccountCountMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const videoCreateMock = vi.fn();
const scheduledPostCreateMock = vi.fn();
const scheduledPostUpdateMock = vi.fn();
const postQueueAddMock = vi.fn();
const enqueuePostReminderMock = vi.fn();
const userFindUniqueMock = vi.fn();

vi.mock("@/lib/session", () => ({ requireSession: () => requireSessionMock() }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...args: unknown[]) => checkRateLimitMock(...args),
}));
vi.mock("@/lib/plan", () => ({
  canCreatePost: (...args: unknown[]) => canCreatePostMock(...args),
  incrementPostUsage: (...args: unknown[]) => incrementPostUsageMock(...args),
  requireSoftwareFeatureUser: (...args: unknown[]) => requireProUserMock(...args),
  EFFECTIVE_PLAN_SELECT: {
    plan: true,
    trialEndsAt: true,
    stripeSubscriptionId: true,
    trialDecisionMade: true,
  },
  effectivePlan: (user: { plan: string }) => user.plan,
}));
vi.mock("@/lib/storage", () => ({
  uploadBuffer: (...args: unknown[]) => uploadBufferMock(...args),
  deleteStorageObject: (...args: unknown[]) => deleteStorageObjectMock(...args),
}));
vi.mock("@/lib/prisma", () => {
  const prisma: Record<string, unknown> = {
    connectedAccount: {
      findMany: (a: unknown) => connectedAccountFindManyMock(a),
      count: (a: unknown) => connectedAccountCountMock(a),
    },
    campaign: {
      findFirst: (a: unknown) => campaignFindFirstMock(a),
      findUnique: (a: unknown) => campaignFindFirstMock(a),
    },
    video: { create: (a: unknown) => videoCreateMock(a) },
    scheduledPost: {
      create: (a: unknown) => scheduledPostCreateMock(a),
      update: (a: unknown) => scheduledPostUpdateMock(a),
    },
    user: { findUnique: (a: unknown) => userFindUniqueMock(a) },
    // The VA warm-up reminder is gated on roster MEMBERSHIP now, not on the
    // plan lookup that used to guard it (spec Q17 deleted the ULTRA tier —
    // lib/va/warmup-reminder.ts). This test's creator is an ordinary PRO user
    // who is not on the roster, so the lookup finds nothing and the reminder
    // returns early, which is the path this fixture means to exercise.
    vaAssignment: { findUnique: async () => null },
    // The insert is wrapped in a transaction so the Hyper Credits debit has a
    // `tx` handle to commit with (route.ts, `CREDIT_TX_OPTIONS`). There is no
    // isolation to simulate against a mock, so the callback gets the same
    // client back — which keeps `scheduledPost.create` landing on the spy this
    // file asserts `sortOrder` from.
    $transaction: (fn: (tx: unknown) => unknown) => fn(prisma),
  };
  return { prisma };
});
// The test user is PRO, and under Hyper Credits PRO is credit-metered — so the
// insert's transaction now carries a real credit debit
// (lib/scheduling/hooks.ts `recordScheduledPostsCreated`). Reproducing that
// against a mocked Prisma would mean standing up the whole ledger (account,
// ledger entry, kill switch, cycle key) inside a test whose subject is one
// integer column. The debit has six dedicated suites under
// lib/credits/__tests__; here it is stubbed to a metered success so the route
// reaches the `scheduledPost.create` this file actually asserts on.
vi.mock("@/lib/credits/debit", () => {
  const ok = {
    ok: true,
    metered: true,
    chargedCredits: 1,
    balanceCredits: 999,
    entryId: "ledger-1",
    rateVersion: 1,
  };
  return {
    debitCredits: vi.fn(async () => ok),
    debitCreditsInTx: vi.fn(async () => ok),
  };
});
vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...args: unknown[]) => postQueueAddMock(...args) },
  enqueuePostReminder: (...args: unknown[]) => enqueuePostReminderMock(...args),
}));
vi.mock("@/lib/youtube/categories", () => ({ isValidYouTubeCategoryId: () => true }));

import { POST } from "../route";

const USER_ID = "user-1";
const ACCOUNT_ID = "acct-instagram-1";

function fakeMp4(totalBytes = 4096): Buffer {
  const head = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
  ]);
  return Buffer.concat([head, Buffer.alloc(Math.max(0, totalBytes - head.length))]);
}

function driveResponse(buffer: Buffer): Response {
  const headers: Record<string, string> = {
    "content-type": "video/mp4",
    "content-length": String(buffer.length),
  };
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    arrayBuffer: async () =>
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
  } as unknown as Response;
}

function makeRequest(fileCount: number): NextRequest {
  const files = Array.from({ length: fileCount }, (_, i) => ({
    driveFileId: `drivefile${i}0000000000`,
    filename: `clip-${i}.mp4`,
    description: "",
    scheduledAt: new Date(Date.now() + (i + 1) * 60 * 60 * 1000).toISOString(),
    campaignId: "camp-1",
    accountIds: [ACCOUNT_ID],
  }));
  return new NextRequest("http://localhost/api/videos/from-drive-batch", {
    method: "POST",
    body: JSON.stringify({ files }),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: USER_ID, error: null });
  requireProUserMock.mockResolvedValue({ userId: USER_ID, error: null });
  checkRateLimitMock.mockResolvedValue({ allowed: true });
  canCreatePostMock.mockResolvedValue({ allowed: true });
  incrementPostUsageMock.mockResolvedValue(undefined);
  connectedAccountFindManyMock.mockResolvedValue([
    { id: ACCOUNT_ID, userId: USER_ID, platform: "INSTAGRAM", username: "ig_user" },
  ]);
  connectedAccountCountMock.mockResolvedValue(1);
  campaignFindFirstMock.mockResolvedValue({ id: "camp-1", userId: USER_ID });
  uploadBufferMock.mockResolvedValue(undefined);
  deleteStorageObjectMock.mockResolvedValue(undefined);
  videoCreateMock.mockImplementation(async () => ({ id: `vid-${Math.random()}` }));
  scheduledPostCreateMock.mockImplementation(async () => ({ id: `post-${Math.random()}` }));
  scheduledPostUpdateMock.mockResolvedValue({ id: "post-1" });
  postQueueAddMock.mockResolvedValue(undefined);
  enqueuePostReminderMock.mockResolvedValue(undefined);
  userFindUniqueMock.mockResolvedValue({
    plan: "PRO",
    trialEndsAt: null,
    stripeSubscriptionId: "sub_1",
    trialDecisionMade: true,
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(driveResponse(fakeMp4())));
});

function createdSortOrders(): number[] {
  return scheduledPostCreateMock.mock.calls.map(
    (c) => (c[0] as { data: { sortOrder?: number } }).data.sortOrder as number,
  );
}

describe("POST /api/videos/from-drive-batch — sortOrder sentinel", () => {
  it("never writes the sortOrder=0 'needs backfill' sentinel", async () => {
    const res = await POST(makeRequest(1));
    const json = await res.json();
    expect(json.results[0].status).toBe("success");

    const orders = createdSortOrders();
    expect(orders).toHaveLength(1);
    // `undefined` means Prisma applies @default(0) — the defect. 0 is the
    // sentinel itself.
    expect(orders[0]).toBeTypeOf("number");
    expect(orders[0]).toBeGreaterThanOrEqual(MIN_SORT_ORDER);
    expect(orders[0]).toBe(INITIAL_TOP_SORT_ORDER);
  });

  it("gives every file in one batch a DISTINCT sortOrder", async () => {
    await POST(makeRequest(3));
    const orders = createdSortOrders();
    expect(orders).toHaveLength(3);
    expect(new Set(orders).size).toBe(3);
    for (const o of orders) expect(o).toBeGreaterThanOrEqual(MIN_SORT_ORDER);
  });
});
