/**
 * app/api/posts/[id]/__tests__/managed-reschedule.adversarial.test.ts
 *
 * Inc 5b/9 (D1) merge-gate — the REAL PATCH /api/posts/[id] managed-reschedule
 * WIRING (the locked snap LOGIC lives in the reschedule-serialization suite).
 * PR #719 fixed the CREATE path; this proves the EDIT path is now covered too.
 * Fully self-contained mocks so it passes in ISOLATION. Proves:
 *   - a VA-grid-managed reschedule routes the write through the locked helper and
 *     persists the SNAPPED grid slot (NOT the raw client time), and re-enqueues
 *     the publish job at the SNAPPED delay;
 *   - a NON-managed reschedule persists the raw client time BYTE-IDENTICAL and
 *     NEVER invokes the locked helper;
 *   - moving a NON-managed row INTO a managed campaign snaps it;
 *   - moving a managed row OUT to a non-managed campaign keeps the raw time;
 *   - a horizon-exhausted managed reschedule returns 409 { reason: "no-slot" },
 *     writes NOTHING, and enqueues NO publish job;
 *   - the gate is fed the loaded planUser + the resolved FINAL campaign.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

interface PostRow {
  id: string;
  userId: string;
  status: string;
  description: string;
  videoId: string | null;
  campaignId: string | null;
  scheduledAt: Date;
  publishJobId: string | null;
  creativePhase: string;
  sortOrder: number;
  footageApprovedAt: Date | null;
  vaGridManaged: boolean;
}

const store = vi.hoisted(() => ({ post: null as PostRow | null }));

const txStub = vi.hoisted(() => ({
  scheduledPost: {
    update: async ({
      where,
      data,
    }: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => {
      if (store.post && store.post.id === where.id) Object.assign(store.post, data);
      return store.post;
    },
    // The parent write is now a compare-and-set (updateMany) + a findUnique
    // refetch — both on the shared `store.post`. Here (no concurrent publish) the
    // CAS always matches, so updateMany applies the data and reports count 1.
    updateMany: async ({
      where,
      data,
    }: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => {
      if (store.post && store.post.id === where.id) Object.assign(store.post, data);
      return { count: 1 };
    },
    findUnique: async () => store.post,
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));

const snapMocks = vi.hoisted(() => ({
  isVaGridManaged: vi.fn(),
  rescheduleManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/ultra/snap-schedule", () => snapMocks);

// Approval gate off — isolates the snap behaviour (no re-hold).
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn(() => false) }));
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: vi.fn(async () => ({ sent: [], skipped: [], failed: [] })),
}));
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsVideoHandedOff: vi.fn(async () => {}),
  notifyEditorsRevisionRequested: vi.fn(async () => {}),
  notifyVaVideoScheduled: vi.fn(async () => {}),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(),
  deleteStorageObject: vi.fn(),
  getPublicUrl: vi.fn(),
}));
// ⚠️ `effectivePlan` is DERIVED from the row this test's prisma mock returns,
// never hardcoded. `PATCH /api/posts/[id]` gained a `requestEffectivePlan`
// read (the fix for three independent plan reads disagreeing), and a mock that
// pins a tier unrelated to the fixture user is not a stub — it is the exact
// defect that shipped in `create-sheet-handoff-response.test.ts`, where the
// charge saw LITE and the destination saw MAX and the disagreement therefore
// never went red. Deriving it means the two cannot drift apart.
vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(),
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: (user: { plan?: unknown } | null) =>
    (user?.plan as string | undefined) ?? null,
}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  cancelVaWarmupReminderJobs: vi.fn(async () => {}),
  scheduleVaWarmupRemindersForUltraPost: vi.fn(async () => {}),
}));

const queueAdd = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));
const queueGetJob = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => null));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => queueAdd(...a), getJob: (...a: unknown[]) => queueGetJob(...a) },
  engagementQueue: { add: vi.fn() },
  cancelWarmupJobs: vi.fn(async () => {}),
  cancelPostReminderJob: vi.fn(async () => {}),
  enqueuePostReminder: vi.fn(async () => {}),
}));

const dbState = vi.hoisted(() => ({
  planUser: { id: "creator-1", plan: "ULTRA" } as Record<string, unknown> | null,
  campaigns: {} as Record<string, Record<string, unknown>>,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findFirst: vi.fn(async () => store.post),
      update: txStub.scheduledPost.update,
      // Non-managed (regular) parent write: CAS updateMany + findUnique refetch,
      // both on the shared `store.post`.
      updateMany: txStub.scheduledPost.updateMany,
      findUnique: txStub.scheduledPost.findUnique,
    },
    user: { findUnique: vi.fn(async () => dbState.planUser) },
    campaign: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
        dbState.campaigns[where.id] ?? null,
      ),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        dbState.campaigns[where.id] ?? null,
      ),
    },
    postTarget: {
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 1),
    },
    engagementSession: {
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
  },
}));

import { PATCH } from "@/app/api/posts/[id]/route";

const POST_ID = "post-1";
const params = Promise.resolve({ id: POST_ID });

function makeReq(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/posts/${POST_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function basePost(over: Partial<PostRow> = {}): PostRow {
  return {
    id: POST_ID,
    userId: "creator-1",
    status: "SCHEDULED",
    description: "a real post",
    videoId: "vid-1",
    campaignId: "camp-brand",
    scheduledAt: new Date(Date.now() + 6 * 60 * 60 * 1000),
    publishJobId: "post-post-1-old",
    creativePhase: "FILMING",
    sortOrder: 0,
    footageApprovedAt: null,
    vaGridManaged: false,
    ...over,
  };
}

const BRAND = { id: "camp-brand", brandId: "brand-1", brand: { orgType: "BRAND" } };
const OWN = { id: "camp-own", brandId: null, brand: null };

function futureIso(msAhead: number): string {
  return new Date(Date.now() + msAhead).toISOString();
}

beforeEach(() => {
  store.post = basePost();
  dbState.planUser = { id: "creator-1", plan: "ULTRA" };
  dbState.campaigns = {
    "camp-brand": { ...BRAND },
    "camp-own": { ...OWN },
  };
  queueAdd.mockClear();
  queueGetJob.mockClear();
  snapMocks.isVaGridManaged.mockReset();
  snapMocks.rescheduleManagedUltraPost.mockReset();
});

/** Faithfully run the route's updatePost callback at `slot` and echo the shape. */
function snapTo(slot: Date) {
  return async (args: {
    updatePost: (tx: unknown, s: Date) => Promise<PostRow>;
  }) => {
    const post = await args.updatePost(txStub, slot);
    return { ok: true, post, slot, vaUserId: "va-1", warmupPreMin: 10, warmupPostMin: 5 };
  };
}

describe("PATCH /api/posts/[id] — VA-grid-managed reschedule", () => {
  it("managed reschedule persists the SNAPPED slot + enqueues at the snapped delay (NOT the raw client time)", async () => {
    snapMocks.isVaGridManaged.mockReturnValue(true);
    const requestedMs = 60 * 60 * 1000; // +1h
    const snappedSlot = new Date(Date.now() + 3 * 60 * 60 * 1000); // +3h
    snapMocks.rescheduleManagedUltraPost.mockImplementation(snapTo(snappedSlot));

    const requestedIso = futureIso(requestedMs);
    const res = await PATCH(makeReq({ scheduledAt: requestedIso }), { params });
    expect(res.status).toBe(200);

    // The locked helper was fed the campaign + creator + the RAW requested time.
    expect(snapMocks.rescheduleManagedUltraPost).toHaveBeenCalledTimes(1);
    const arg = snapMocks.rescheduleManagedUltraPost.mock.calls[0][0] as {
      campaignId: string;
      creatorUserId: string;
      requestedAt: Date;
    };
    expect(arg.campaignId).toBe("camp-brand");
    expect(arg.creatorUserId).toBe("creator-1");
    expect(arg.requestedAt.getTime()).toBe(new Date(requestedIso).getTime());

    // The stored scheduledAt is the SNAPPED slot — never the client time.
    expect(store.post!.scheduledAt.getTime()).toBe(snappedSlot.getTime());
    expect(store.post!.scheduledAt.getTime()).not.toBe(new Date(requestedIso).getTime());

    // The publish job is enqueued at the SNAPPED delay, not the raw one.
    expect(queueAdd).toHaveBeenCalledTimes(1);
    const opts = queueAdd.mock.calls[0][2] as { delay: number };
    const snappedDelay = snappedSlot.getTime() - Date.now();
    expect(Math.abs(opts.delay - snappedDelay)).toBeLessThan(5000);
    expect(Math.abs(opts.delay - requestedMs)).toBeGreaterThan(60_000);
  });

  it("feeds the gate the loaded planUser + the resolved FINAL campaign", async () => {
    snapMocks.isVaGridManaged.mockReturnValue(false); // own/non-managed → raw path
    await PATCH(makeReq({ scheduledAt: futureIso(60 * 60 * 1000) }), { params });
    expect(snapMocks.isVaGridManaged).toHaveBeenCalledTimes(1);
    const [planUserArg, campaignArg] = snapMocks.isVaGridManaged.mock.calls[0];
    expect((planUserArg as { plan: string }).plan).toBe("ULTRA");
    expect((campaignArg as { id: string }).id).toBe("camp-brand");
  });

  it("NON-managed reschedule persists the raw client time byte-identical; helper never called", async () => {
    snapMocks.isVaGridManaged.mockReturnValue(false);
    const iso = futureIso(90 * 60 * 1000);

    const res = await PATCH(makeReq({ scheduledAt: iso }), { params });
    expect(res.status).toBe(200);
    expect(snapMocks.rescheduleManagedUltraPost).not.toHaveBeenCalled();
    expect(store.post!.scheduledAt.getTime()).toBe(new Date(iso).getTime());
    // Enqueued at the RAW delay.
    const opts = queueAdd.mock.calls[0][2] as { delay: number };
    expect(Math.abs(opts.delay - (new Date(iso).getTime() - Date.now()))).toBeLessThan(5000);
  });

  it("moving a NON-managed row INTO a managed campaign SNAPS it (no scheduledAt in the body)", async () => {
    store.post = basePost({ campaignId: "camp-own" }); // currently non-managed
    // The FINAL campaign (camp-brand) is managed → snap.
    snapMocks.isVaGridManaged.mockReturnValue(true);
    const snappedSlot = new Date(Date.now() + 4 * 60 * 60 * 1000);
    snapMocks.rescheduleManagedUltraPost.mockImplementation(snapTo(snappedSlot));

    const res = await PATCH(makeReq({ campaignId: "camp-brand" }), { params });
    expect(res.status).toBe(200);
    expect(snapMocks.rescheduleManagedUltraPost).toHaveBeenCalledTimes(1);
    // Snap anchored on the row's EXISTING time (no client time supplied).
    const arg = snapMocks.rescheduleManagedUltraPost.mock.calls[0][0] as {
      campaignId: string;
      requestedAt: Date;
    };
    expect(arg.campaignId).toBe("camp-brand");
    expect(store.post!.scheduledAt.getTime()).toBe(snappedSlot.getTime());
    expect(store.post!.campaignId).toBe("camp-brand");
    // A campaign-move-into-managed re-enqueues at the snapped slot.
    expect(queueAdd).toHaveBeenCalledTimes(1);
  });

  it("moving a managed row OUT to a non-managed campaign keeps the raw time (no snap, no lock)", async () => {
    store.post = basePost({ campaignId: "camp-brand" });
    snapMocks.isVaGridManaged.mockReturnValue(false); // final campaign own → not managed

    const res = await PATCH(makeReq({ campaignId: "camp-own" }), { params });
    expect(res.status).toBe(200);
    expect(snapMocks.rescheduleManagedUltraPost).not.toHaveBeenCalled();
    expect(store.post!.campaignId).toBe("camp-own");
  });

  it("horizon exhausted → 409 { reason: 'no-slot' }, NOTHING written, NO publish job enqueued", async () => {
    snapMocks.isVaGridManaged.mockReturnValue(true);
    snapMocks.rescheduleManagedUltraPost.mockResolvedValue({ conflict: true });
    const before = store.post!.scheduledAt.getTime();

    const res = await PATCH(makeReq({ scheduledAt: futureIso(60 * 60 * 1000) }), { params });
    expect(res.status).toBe(409);
    const json = (await res.json()) as { reason?: string; error?: string };
    expect(json.reason).toBe("no-slot");
    expect(typeof json.error).toBe("string");

    // Hard invariant: the conflict rolled back — scheduledAt unchanged, no enqueue.
    expect(store.post!.scheduledAt.getTime()).toBe(before);
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it("PAUSED campaign → 409 { reason: 'campaign-paused' }, NOTHING written, NO publish job enqueued (E3)", async () => {
    snapMocks.isVaGridManaged.mockReturnValue(true);
    snapMocks.rescheduleManagedUltraPost.mockResolvedValue({ paused: true });
    const before = store.post!.scheduledAt.getTime();

    const res = await PATCH(makeReq({ scheduledAt: futureIso(60 * 60 * 1000) }), { params });
    expect(res.status).toBe(409);
    const json = (await res.json()) as { reason?: string; error?: string };
    expect(json.reason).toBe("campaign-paused");
    expect(json.error).toMatch(/paused/i);

    // Hard invariant: the reschedule held — scheduledAt unchanged, no re-enqueue,
    // never re-enqueued at the raw client time on a paused campaign.
    expect(store.post!.scheduledAt.getTime()).toBe(before);
    expect(queueAdd).not.toHaveBeenCalled();
  });
});

// ── G6 — the PATCH path must STAMP vaGridManaged (PR #728 regression) ─────────
// #723's rule: the flag means "entered the managed scheduling protocol", not
// "a grid resolved". Before this fix baseUpdateData never touched the flag, so a
// reschedule/move INTO a managed campaign stayed false (excluded from the partial
// unique DB backstop), and a flagged row moved OUT to a non-managed campaign kept
// true (a false P2002 that blocks a legitimate managed post in the new campaign).
describe("PATCH /api/posts/[id] — vaGridManaged stamping (G6)", () => {
  it("(a) moving an UNFLAGGED post INTO a managed campaign ends vaGridManaged = TRUE", async () => {
    store.post = basePost({ campaignId: "camp-own", vaGridManaged: false });
    snapMocks.isVaGridManaged.mockReturnValue(true); // final campaign IS managed
    snapMocks.rescheduleManagedUltraPost.mockImplementation(
      snapTo(new Date(Date.now() + 4 * 60 * 60 * 1000)),
    );

    const res = await PATCH(makeReq({ campaignId: "camp-brand" }), { params });
    expect(res.status).toBe(200);
    expect(store.post!.vaGridManaged).toBe(true);
    expect(store.post!.campaignId).toBe("camp-brand");
  });

  it("(b) moving a FLAGGED row OUT to a non-managed campaign CLEARS it to FALSE (the false-P2002 case)", async () => {
    store.post = basePost({ campaignId: "camp-brand", vaGridManaged: true });
    snapMocks.isVaGridManaged.mockReturnValue(false); // final campaign is own/non-managed

    const res = await PATCH(makeReq({ campaignId: "camp-own" }), { params });
    expect(res.status).toBe(200);
    // Without the clear, the row keeps vaGridManaged=true and spuriously occupies
    // camp-own's slot-unique index → a false P2002 for a real managed post.
    expect(store.post!.vaGridManaged).toBe(false);
    expect(store.post!.campaignId).toBe("camp-own");
  });

  it("(c) a plain NON-managed reschedule NEVER sets the flag (stays false)", async () => {
    store.post = basePost({ vaGridManaged: false });
    snapMocks.isVaGridManaged.mockReturnValue(false);

    const res = await PATCH(makeReq({ scheduledAt: futureIso(90 * 60 * 1000) }), { params });
    expect(res.status).toBe(200);
    expect(store.post!.vaGridManaged).toBe(false);
  });

  it("(d) a managed reschedule (time change on a managed campaign) ends vaGridManaged = TRUE", async () => {
    store.post = basePost({ campaignId: "camp-brand", vaGridManaged: false }); // legacy pre-migration row
    snapMocks.isVaGridManaged.mockReturnValue(true);
    snapMocks.rescheduleManagedUltraPost.mockImplementation(
      snapTo(new Date(Date.now() + 3 * 60 * 60 * 1000)),
    );

    const res = await PATCH(makeReq({ scheduledAt: futureIso(60 * 60 * 1000) }), { params });
    expect(res.status).toBe(200);
    // A legacy row rescheduled in place now ENTERS the protocol → flag set true.
    expect(store.post!.vaGridManaged).toBe(true);
  });

  it("(e) a pure CONTENT edit (no schedule/campaign change) leaves a managed flag UNTOUCHED", async () => {
    store.post = basePost({ campaignId: "camp-brand", vaGridManaged: true });
    snapMocks.isVaGridManaged.mockReturnValue(false); // must not even be consulted

    const res = await PATCH(makeReq({ description: "just fixing a typo" }), { params });
    expect(res.status).toBe(200);
    // A description edit does NOT touch schedule/campaign, so the flag must be
    // left exactly as it was — a content edit can't silently un-manage a row.
    expect(store.post!.vaGridManaged).toBe(true);
    expect(store.post!.description).toBe("just fixing a typo");
    // The managed gate is never even evaluated for a non-schedule/campaign PATCH.
    expect(snapMocks.isVaGridManaged).not.toHaveBeenCalled();
  });
});
