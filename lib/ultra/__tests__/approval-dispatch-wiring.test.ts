/**
 * Increment 3 — APPROVAL → DISPATCH choke point (wiring integration tests).
 *
 * These are ADVERSARIAL, side-effect-asserting tests that exercise the REAL
 * chain end-to-end against an in-memory Prisma + a mocked lib/queue:
 *
 *   handleApprovalDecision (lib/messaging)
 *     → dispatchUltraPost (lib/ultra/dispatch)         [real]
 *       → loadUltraScheduleContext (lib/ultra/schedule-context)  [real]
 *       → buildDayGrids + onBrandApproval (lib/va/schedule)      [real pure math]
 *       → mintWarmupTasks + refireReminders (dispatch-effects)   [real; boundaries mocked]
 *
 * Only the true I/O boundaries are mocked: Prisma (in-memory store), the BullMQ
 * client (lib/queue), redis-pubsub, the reminder/notification services, the
 * outbox, storage, encrypt, and the decision-email enqueue.  The scheduling
 * MATH is real, so the assertions pin the EXACT grid slot + the EXACT warmup (historical)
 * window boundaries — a test that would silently pass if dispatch stored the
 * wrong time or minted the wrong windows.
 *
 * Coverage:
 *  A. Ultra brand-sponsored APPROVED routes through dispatch: exact scheduledAt
 *     (= pure-scheduler slot), exactly two VaWarmupTask rows with exact
 *     [T-pre, T] / [T, T+post] windows, exactly one publish job enqueued with
 *     the versioned jobId, vaDecidedAt stamped, targets → SCHEDULED.
 *  B. Routing keys on the creator's ROSTER MEMBERSHIP, not the campaign's brand
 *     shape and NOT the plan (spec Q17 deleted the ULTRA tier): an UNROSTERED
 *     paying (MAX) approval does NOT dispatch (legacy path — no
 *     vaDecidedAt, scheduledAt UNCHANGED), while a ROSTERED creator on a
 *     COMMUNITY (non-brand) campaign NOW DISPATCHES (
 *     vaDecidedAt stamped, scheduledAt snapped to a grid slot). The owner
 *     product change: staff fulfilment is Ripple's own creator offer, not a
 *     brand concept.
 *  C. Idempotent replay: a second approve is a no-op (no double-enqueue, no
 *     double-mint) and reports failure.
 *  D. Missing-VA misconfig: dispatch fails safe, post stays PENDING_APPROVAL,
 *     nothing enqueued/minted.
 *  E. Enqueue failure rolls the atomic claim back (status + publishJobId +
 *     vaDecidedAt) so the brand can retry.
 *  F. Cancel-bug fix (DELETE /api/posts/[id]): the CORRECT (stored, versioned)
 *     publish job is removed — never the un-versioned `post-<id>` reconstruction.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

// ─── In-memory store (hoisted so vi.mock factories can close over it) ──────────
const store = vi.hoisted(() => ({
  posts: new Map<string, any>(),
  targets: [] as any[],
  // TOMBSTONE + INVERTED GUARD (2026-08-08): this faithful in-memory
  // `VaWarmupTask` table is deliberately KEPT, along with its prisma delegate
  // below. Dispatch used to mint two rows into it per approval; the in-app
  // warmup product was deleted, so every assertion on it is now
  // `toHaveLength(0)` — a reintroduced mint writes here and turns them red.
  warmupTasks: [] as any[],
  approvalRecords: [] as any[],
  vaAssignments: [] as any[],
  vaProfiles: [] as any[],
  campaigns: [] as any[],
}));

// ─── Queue + boundary spies ────────────────────────────────────────────────────
const queueAdd = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
const queueGetJob = vi.hoisted(() => vi.fn(async (..._a: any[]) => null as any));
const engagementGetJob = vi.hoisted(() => vi.fn(async (..._a: any[]) => null as any));
const publishEvent = vi.hoisted(() => vi.fn((..._a: any[]) => {}));
const enqueuePostReminder = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
const cancelPostReminderJob = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
const cancelVaWarmupReminderJobs = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
const scheduleVaWarmupReminders = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
const createNotification = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
const sendDecisionEmail = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));
const requireSessionMock = vi.hoisted(() => vi.fn());
const deleteStorageObject = vi.hoisted(() => vi.fn(async (..._a: any[]) => {}));

// ─── Operator-aware in-memory matcher ──────────────────────────────────────────
const toMs = (x: any) => (x instanceof Date ? x.getTime() : x);
const OPS = new Set(["in", "notIn", "not", "gt", "gte", "lt", "lte"]);

function matchWhere(row: any, where: any): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, v]) => {
    const cur = row?.[k];
    if (v instanceof Date) return cur instanceof Date && cur.getTime() === v.getTime();
    if (v === null) return cur === null || cur === undefined;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const keys = Object.keys(v);
      const isOp = keys.some((kk) => OPS.has(kk));
      if (isOp) {
        return keys.every((op) => {
          const val = (v as any)[op];
          switch (op) {
            case "in":
              return (val as any[]).some((x) => toMs(x) === toMs(cur));
            case "notIn":
              return !(val as any[]).some((x) => toMs(x) === toMs(cur));
            case "not":
              return val === null ? cur !== null && cur !== undefined : toMs(cur) !== toMs(val);
            case "gt":
              return cur != null && toMs(cur) > toMs(val);
            case "gte":
              return cur != null && toMs(cur) >= toMs(val);
            case "lt":
              return cur != null && toMs(cur) < toMs(val);
            case "lte":
              return cur != null && toMs(cur) <= toMs(val);
            default:
              return false;
          }
        });
      }
      // To-one RELATION filters: `{ isNot: null }` == EXISTS, `{ is: null }` ==
      // NOT EXISTS. These must be handled BEFORE the generic nested-object
      // recursion, which would otherwise read `isNot: null` as "the row has no
      // `isNot` field" and match every row — silently disabling the roster
      // membership gate this suite exists to pin (spec Q17).
      if (keys.length === 1 && keys[0] === "isNot" && (v as any).isNot === null) {
        return cur != null;
      }
      if (keys.length === 1 && keys[0] === "is" && (v as any).is === null) {
        return cur == null;
      }
      // Nested relation filter (e.g. brand: { orgType: { not: ... } }).
      return matchWhere(cur ?? {}, v);
    }
    return cur === v;
  });
}

vi.mock("@/lib/prisma", () => {
  const prisma = {
    scheduledPost: {
      findUnique: vi.fn(async ({ where }: any) => {
        const p = store.posts.get(where.id);
        return p ? { ...p } : null;
      }),
      findFirst: vi.fn(async ({ where, orderBy }: any) => {
        let rows = [...store.posts.values()].filter((p) => matchWhere(p, where));
        if (orderBy?.scheduledAt) {
          const dir = orderBy.scheduledAt === "desc" ? -1 : 1;
          rows = rows.sort((a, b) => (toMs(a.scheduledAt) - toMs(b.scheduledAt)) * dir);
        }
        return rows[0] ? { ...rows[0] } : null;
      }),
      findMany: vi.fn(async ({ where }: any) =>
        [...store.posts.values()].filter((p) => matchWhere(p, where)).map((p) => ({ ...p })),
      ),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const p of store.posts.values()) {
          if (matchWhere(p, where)) {
            Object.assign(p, data);
            count++;
          }
        }
        return { count };
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const p = store.posts.get(where.id);
        if (p) Object.assign(p, data);
        return { ...p };
      }),
      delete: vi.fn(async ({ where }: any) => {
        const p = store.posts.get(where.id);
        store.posts.delete(where.id);
        return { ...p };
      }),
    },
    postTarget: {
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const t of store.targets) {
          if (matchWhere(t, where)) {
            Object.assign(t, data);
            count++;
          }
        }
        return { count };
      }),
      // The F5/F7 locked transitions scan for live (PUBLISHING/PUBLISHED) targets
      // under the row lock before demoting/deleting.
      findMany: vi.fn(async ({ where }: any) =>
        store.targets.filter((t) => matchWhere(t, where)).map((t) => ({ ...t })),
      ),
    },
    vaWarmupTask: {
      upsert: vi.fn(async ({ where, create, update }: any) => {
        const key = where.scheduledPostId_kind;
        const found = store.warmupTasks.find(
          (t) => t.scheduledPostId === key.scheduledPostId && t.kind === key.kind,
        );
        if (found) {
          Object.assign(found, update);
          return { ...found };
        }
        const row = { ...create };
        store.warmupTasks.push(row);
        return { ...row };
      }),
      deleteMany: vi.fn(async ({ where }: any) => {
        const before = store.warmupTasks.length;
        for (let i = store.warmupTasks.length - 1; i >= 0; i--) {
          if (matchWhere(store.warmupTasks[i], where)) store.warmupTasks.splice(i, 1);
        }
        return { count: before - store.warmupTasks.length };
      }),
      // W2 MISSED-scoped re-dispatch reset (no-op here — no MISSED rows seeded).
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const t of store.warmupTasks) {
          if (matchWhere(t, where)) {
            Object.assign(t, data);
            count++;
          }
        }
        return { count };
      }),
    },
    vaAssignment: {
      findUnique: vi.fn(async ({ where }: any) =>
        store.vaAssignments.find((a) => matchWhere(a, where)) ?? null,
      ),
      findMany: vi.fn(async ({ where }: any) =>
        store.vaAssignments.filter((a) => matchWhere(a, where)),
      ),
    },
    vaProfile: {
      findUnique: vi.fn(async ({ where }: any) =>
        store.vaProfiles.find((r) => matchWhere(r, where)) ?? null,
      ),
    },
    campaign: {
      findMany: vi.fn(async ({ where }: any) =>
        store.campaigns.filter((c) => matchWhere(c, where)),
      ),
      findUnique: vi.fn(async () => null),
      findFirst: vi.fn(async () => null),
    },
    approvalRecord: {
      findMany: vi.fn(async ({ where }: any) =>
        store.approvalRecords.filter((r) => matchWhere(r, where)),
      ),
      findFirst: vi.fn(async ({ where }: any) =>
        store.approvalRecords.find((r) => matchWhere(r, where)) ?? null,
      ),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const r of store.approvalRecords) {
          if (matchWhere(r, where)) {
            Object.assign(r, data);
            count++;
          }
        }
        return { count };
      }),
    },
    video: { findUnique: vi.fn(async () => null), delete: vi.fn(async () => ({})) },
    // ⛳ Added for the V2 destination seam. `handleApprovalDecision` now asks
    // `resolvePublishDestination` whether an approved post belongs on the
    // publish queue or the staff Sheet (spec Q4), and that reads the OWNER's
    // four effective-plan columns. Resolved from the seeded post rather than a
    // separate fixture store so a test that swaps a post's `user` (the
    // lapsed-trial and unrostered cases below) automatically changes the plan
    // this resolver sees too.
    user: {
      findUnique: vi.fn(async ({ where }: any) => {
        const owner = [...store.posts.values()].find((p) => p.userId === where.id)
          ?.user;
        return owner ? { ...owner } : null;
      }),
    },
    creatorApprovalChannel: { findUnique: vi.fn(async () => null) },
    campaignMessaging: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null) },
    // The F5/F7 locked transitions take the row's `SELECT … FOR UPDATE` lock; the
    // raw probe is a no-op in the mock (the $transaction below runs the callback
    // with this same client as `tx`).
    $queryRaw: vi.fn(async () => []),
    // Faithful interactive transaction: snapshot the in-memory store, run the
    // callback with the same client as `tx`, and RESTORE the store on throw so a
    // claim/promote/mint failure (or the claim-loss sentinel) truly rolls back —
    // exactly the all-or-nothing property FIX 1 guarantees.
    $transaction: vi.fn(async (fn: (tx: any) => Promise<unknown>) => {
      const snapshot = {
        posts: new Map([...store.posts.entries()].map(([k, v]) => [k, { ...v }])),
        targets: store.targets.map((t) => ({ ...t })),
        warmupTasks: store.warmupTasks.map((t) => ({ ...t })),
      };
      try {
        return await fn(prisma);
      } catch (e) {
        store.posts.clear();
        for (const [k, v] of snapshot.posts) store.posts.set(k, v);
        store.targets.length = 0;
        store.targets.push(...snapshot.targets);
        store.warmupTasks.length = 0;
        store.warmupTasks.push(...snapshot.warmupTasks);
        throw e;
      }
    }),
  };
  return { prisma };
});

vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => queueAdd(...a), getJob: (...a: unknown[]) => queueGetJob(...a) },
  engagementQueue: { add: vi.fn(), getJob: (...a: unknown[]) => engagementGetJob(...a) },
  cancelWarmupJobs: vi.fn(async () => {}),
  enqueuePostReminder: (...a: unknown[]) => enqueuePostReminder(...a),
  cancelPostReminderJob: (...a: unknown[]) => cancelPostReminderJob(...a),
}));
// TOMBSTONE (2026-08-08): `vi.mock("@/lib/va/warmup-reminder", …)` lived here
// (cancelVaWarmupReminderJobs + scheduleVaWarmupRemindersForUltraPost). The
// module was deleted with the in-app warmup product; a stale mock of a
// non-existent path is inert, so it is removed rather than left behind.
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: (...a: unknown[]) => publishEvent(...a) }));
vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => createNotification(...a),
  notifyEditorsRevisionRequested: vi.fn(async () => {}),
  notifyEditorsVideoHandedOff: vi.fn(async () => {}),
  notifyVaVideoScheduled: vi.fn(async () => {}),
}));
vi.mock("@/lib/email/approval-decision", () => ({
  sendApprovalDecisionEmail: (...a: unknown[]) => sendDecisionEmail(...a),
}));
vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: vi.fn(async () => ({ outboxId: "ob", deduped: false })),
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
}));
vi.mock("@/lib/admin-recipients", () => ({ adminRecipients: vi.fn(async () => []) }));
vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s, encrypt: (s: string) => s }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn(async () => "https://signed/v.mp4"),
  deleteStorageObject: (...a: unknown[]) => deleteStorageObject(...a),
  getPublicUrl: vi.fn(() => ""),
}));
vi.mock("@/lib/session", () => ({ requireSession: (...a: unknown[]) => requireSessionMock(...a) }));

// Wrap the REAL dispatchUltraPost in a spy so ONE test can force it to throw
// (verifying handleApprovalDecision never crashes on an unexpected dispatch
// escape). By default it calls straight through — every other test exercises the
// real implementation exactly as before.
vi.mock("@/lib/ultra/dispatch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ultra/dispatch")>();
  return { ...actual, dispatchUltraPost: vi.fn(actual.dispatchUltraPost) };
});

// ─── System under test (real) ──────────────────────────────────────────────────
import { handleApprovalDecision } from "@/lib/messaging";
import { dispatchUltraPost } from "@/lib/ultra/dispatch";
import { buildDayGrids, onBrandApproval, WARMUP_PRE, WARMUP_POST, VA_MIN_GAP } from "@/lib/va/schedule";
import { DELETE } from "@/app/api/posts/[id]/route";

import {
  ENTITLED_PLAN_FIELDS,
  FREE_PLAN_FIELDS,
  lapsedManagedCreator,
} from "@/lib/va/__tests__/fixtures/managed-fulfilment";
// ─── Fixtures ──────────────────────────────────────────────────────────────────
const NOW = new Date("2026-07-08T08:00:00.000Z"); // before the 09:00–17:00 UTC shift
const CREATOR = "creator-1";
const VA = "va-1";
const CAMPAIGN = "camp-1";
const MS_MIN = 60_000;

// Spec Q17 deleted the ULTRA tier. The dispatch chokepoint keys on ROSTER
// MEMBERSHIP (`managedByVa`), NOT the plan — see lib/va/managed-creator.ts. The
// two fixtures below are therefore an on-roster creator and an off-roster one;
// the off-roster fixture is deliberately a PAYING MAX subscriber, because that
// is the population (140 rows in production) a plan-keyed gate would wrongly
// pull into the managed chain.
const ROSTERED_USER = { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS };
const UNROSTERED_PAYING_USER = { managedByVa: null, ...ENTITLED_PLAN_FIELDS };
const BRAND_CAMPAIGN = { brandId: "brand-1", brand: { orgType: "AGENCY" } };
const COMMUNITY_CAMPAIGN = { brandId: "brand-1", brand: { orgType: "COMMUNITY" } };

function seedRoster() {
  store.vaAssignments.push({ creatorUserId: CREATOR, vaUserId: VA, vpnRegion: "us-west" });
  store.vaProfiles.push({ vaUserId: VA, timezone: "UTC", workingHours: { start: "09:00", end: "17:00" } });
  store.campaigns.push({
    id: CAMPAIGN,
    userId: CREATOR,
    dailyVideos: 3,
    postIntervalMin: 120,
    archivedAt: null,
    brandId: "brand-1",
    brand: { orgType: "AGENCY" },
    // The roster query joins on the OWNER's roster MEMBERSHIP (staff fulfilment
    // is Ripple's own creator offer — the brand shape no longer gates the grid).
    user: ROSTERED_USER,
  });
}

function seedHeldPost(
  id: string,
  opts: {
    user?: any;
    campaign?: any;
    campaignId?: string;
    videoId?: string | null;
    scheduledAt?: Date;
    creativePhase?: string;
    editorState?: string;
  } = {},
) {
  const scheduledAt = opts.scheduledAt ?? new Date(NOW.getTime() + 60 * MS_MIN);
  store.posts.set(id, {
    id,
    userId: CREATOR,
    campaignId: opts.campaignId ?? CAMPAIGN,
    videoId: opts.videoId === undefined ? "vid-1" : opts.videoId,
    status: "PENDING_APPROVAL",
    scheduledAt,
    publishJobId: null,
    rejectionReason: null,
    vaDecidedAt: null,
    // Brand-ready footage (editor finished) so the Inc 9 dispatch footage guard
    // passes — a mid-revision post (EDITING/NOT_STARTED) is refused as not-ready.
    creativePhase: opts.creativePhase ?? "FEEDBACK",
    editorState: opts.editorState ?? "DONE",
    description: "A brand video",
    user: opts.user ?? ROSTERED_USER,
    campaign: opts.campaign ?? BRAND_CAMPAIGN,
  });
  store.targets.push({ id: `${id}-t`, scheduledPostId: id, status: "PENDING_APPROVAL" });
}

/** Independently recompute the exact slot the real scheduler must produce. */
function expectedSlot(postId: string): Date {
  const profile = {
    timezone: "UTC",
    shiftStartMin: 9 * 60,
    shiftEndMin: 17 * 60,
    breaks: [],
    vaMinGapMin: VA_MIN_GAP,
    warmupPreMin: WARMUP_PRE,
    warmupPostMin: WARMUP_POST,
  } as const;
  const grids = buildDayGrids(
    profile,
    [{ campaignId: CAMPAIGN, creatorId: CREATOR, dailyVideos: 3, intervalMin: 120, accountKey: CAMPAIGN }],
    "2026-07-08",
  );
  return onBrandApproval({
    campaignId: CAMPAIGN,
    videoId: postId,
    grids,
    placedTimesUtc: [],
    lastPostOnAccountUtc: null,
    nowUtc: NOW,
    profile,
  });
}

beforeEach(() => {
  store.posts.clear();
  store.targets.length = 0;
  store.warmupTasks.length = 0;
  store.approvalRecords.length = 0;
  store.vaAssignments.length = 0;
  store.vaProfiles.length = 0;
  store.campaigns.length = 0;
  queueAdd.mockReset();
  queueAdd.mockResolvedValue(undefined as any);
  queueGetJob.mockReset();
  queueGetJob.mockResolvedValue(null as any);
  engagementGetJob.mockClear();
  publishEvent.mockClear();
  enqueuePostReminder.mockClear();
  cancelPostReminderJob.mockClear();
  cancelVaWarmupReminderJobs.mockClear();
  scheduleVaWarmupReminders.mockClear();
  createNotification.mockClear();
  sendDecisionEmail.mockClear();
  requireSessionMock.mockReset();
  deleteStorageObject.mockClear();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── A. Ultra brand approval → dispatch ─────────────────────────────────────────
describe("handleApprovalDecision — Ultra brand-sponsored APPROVED routes through dispatch", () => {
  it("assigns the exact grid slot and enqueues one publish job", async () => {
    seedRoster();
    // Seed a placeholder scheduledAt FAR from any grid base (09:00/11:00/13:00Z)
    // so "scheduledAt changed to the slot" can't pass by coincidence with jitter.
    const seededAt = new Date(NOW.getTime() + 400 * MS_MIN); // 14:40Z — not a grid slot
    seedHeldPost("post-A", { scheduledAt: seededAt });

    const res = await handleApprovalDecision("post-A", null, "APPROVED", "brand-user", "Acme");
    expect(res.success).toBe(true);

    const slot = expectedSlot("post-A");
    const row = store.posts.get("post-A");

    // Exact scheduled time = the pure scheduler's slot (dispatch OVERWROTE the seed).
    expect(row.status).toBe("SCHEDULED");
    expect(row.scheduledAt.getTime()).toBe(slot.getTime());
    expect(row.scheduledAt.getTime()).not.toBe(seededAt.getTime());
    // VA decision stamped at the approval instant.
    expect(row.vaDecidedAt).toBeInstanceOf(Date);
    expect(row.vaDecidedAt.getTime()).toBe(NOW.getTime());
    // Versioned publish job id persisted (CAS token).
    expect(row.publishJobId).toMatch(/^post-post-A-\d+$/);

    // TOMBSTONE (2026-08-08): two `VaWarmupTask` rows with EXACT windows
    // (PRE [slot − 10, slot], POST [slot, slot + 5], both PENDING and stamped
    // with the assigned VA) were asserted here. The in-app warmup product was
    // deleted, so dispatch mints nothing — the store stays empty.
    expect(store.warmupTasks).toHaveLength(0);

    // Exactly one publish job, enqueued via lib/queue with the versioned id + delay.
    expect(queueAdd).toHaveBeenCalledTimes(1);
    const [name, payload, optsArg] = queueAdd.mock.calls[0];
    expect(name).toBe("publish-post");
    expect(payload).toEqual({ scheduledPostId: "post-A" });
    expect(optsArg.jobId).toBe(row.publishJobId);
    expect(optsArg.delay).toBe(slot.getTime() - NOW.getTime());

    // Targets flipped to SCHEDULED; SSE + reminders fired.
    expect(store.targets.every((t) => t.status === "SCHEDULED")).toBe(true);
    expect(publishEvent).toHaveBeenCalledWith("post-A", { status: "SCHEDULED" });
    expect(enqueuePostReminder).toHaveBeenCalledTimes(1);
    // …and NO VA warmup reminder — that helper module is gone.
    expect(scheduleVaWarmupReminders).not.toHaveBeenCalled();
  });
});

// ─── B. Off-roster bypasses dispatch; on-roster (any campaign) dispatches ───────
describe("handleApprovalDecision — routing keys on ROSTER MEMBERSHIP, not brand shape or plan", () => {
  it("Q17 ANCHOR — an UNROSTERED paying MAX brand approval keeps scheduledAt (legacy)", async () => {
    // REGRESSION (rewrite of the old wiring:479): an unrostered creator's brand
    // post stays on the legacy path. This is the load-bearing case for spec Q17:
    // if this chokepoint were widened from MEMBERSHIP to plan ∈ {PRO,MAX}, this
    // creator would enter dispatch, which then demands campaignId +
    // creativePhase FEEDBACK + editorState DONE — so every ordinary PRO/MAX
    // approval would return 'not-ready' and never publish.
    seedRoster();
    const original = new Date(NOW.getTime() + 60 * MS_MIN);
    seedHeldPost("post-B", { user: UNROSTERED_PAYING_USER, scheduledAt: original });

    const res = await handleApprovalDecision("post-B", null, "APPROVED", "brand-user", "Acme");
    expect(res.success).toBe(true);

    const row = store.posts.get("post-B");
    expect(row.status).toBe("SCHEDULED");
    // Discriminators: dispatch was NOT taken.
    expect(store.warmupTasks).toHaveLength(0);
    expect(row.vaDecidedAt).toBeNull();
    // Legacy keeps the future scheduledAt exactly (dispatch would replace it with a grid slot).
    expect(row.scheduledAt.getTime()).toBe(original.getTime());
    expect(scheduleVaWarmupReminders).not.toHaveBeenCalled();
    // Legacy path still enqueues exactly one publish job.
    expect(queueAdd).toHaveBeenCalledTimes(1);
    expect(queueAdd.mock.calls[0][1]).toEqual({ scheduledPostId: "post-B" });
  });

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "LAPSED-TRIAL rostered creator
  // takes the LEGACY path — and KEEPS their VaAssignment", which asserted a
  // past `trialEndsAt` (row still MAX) fell the creator off the managed
  // chain. Owner ruling: the trial ends on 5 posted videos, not a date.
  // `hasManagedFulfilmentEntitlement` (the entitlement half of
  // `isVaManagedFulfilmentActive`, which this chokepoint calls) hands
  // `effectivePlan` a hand-built 4-field literal that never carries
  // `trialPostsPublished`, so once the trial clock reads inactive it falls
  // straight through to the raw `plan` column — still "MAX" here. So a
  // merely PAST trial date no longer suspends fulfilment: the creator stays
  // on the managed chain and dispatches exactly like any other rostered
  // creator. See the sibling test right below for the shape that actually
  // ends it (a decided, stored-FREE row).
  it("a rostered creator with a PAST trial date (row still reads MAX) STILL DISPATCHES", async () => {
    seedRoster();
    const seededAt = new Date(NOW.getTime() + 400 * MS_MIN); // 14:40Z — not a grid slot
    seedHeldPost("post-lapsed", {
      user: lapsedManagedCreator(),
      scheduledAt: seededAt,
    });

    const res = await handleApprovalDecision(
      "post-lapsed",
      null,
      "APPROVED",
      "brand-user",
      "Acme",
    );
    expect(res.success).toBe(true);

    const row = store.posts.get("post-lapsed");
    expect(row.status).toBe("SCHEDULED");
    // Dispatch WAS taken: VA decision stamped, scheduledAt snapped to the grid.
    expect(row.vaDecidedAt).toBeInstanceOf(Date);
    expect(row.vaDecidedAt.getTime()).toBe(NOW.getTime());
    expect(row.scheduledAt.getTime()).not.toBe(seededAt.getTime());
    expect(store.warmupTasks).toHaveLength(0);
    expect(queueAdd).toHaveBeenCalledTimes(1);

    // ★ Membership was never at risk either way — the assignment is intact.
    expect(store.vaAssignments).toContainEqual(
      expect.objectContaining({ creatorUserId: CREATOR, vaUserId: VA }),
    );
  });

  it("a GENUINELY FINISHED trial (decided, stored FREE) rostered creator takes the LEGACY path", async () => {
    // The shape that actually ends managed fulfilment now: not a past date,
    // but a real decision — `POST /api/pricing/decision/free` writes
    // `plan: "FREE", trialDecisionMade: true`. `effectivePlan` then falls
    // through to the raw (non-PRO-tier) plan, `hasManagedFulfilmentEntitlement`
    // denies, and the chokepoint falls back to the legacy path — same
    // discriminators the old LAPSED-TRIAL test pinned, just triggered by a
    // finished decision instead of a clock.
    seedRoster();
    const original = new Date(NOW.getTime() + 60 * MS_MIN);
    seedHeldPost("post-finished-trial", {
      user: { managedByVa: { id: "va-assignment-1" }, ...FREE_PLAN_FIELDS },
      scheduledAt: original,
    });

    const res = await handleApprovalDecision(
      "post-finished-trial",
      null,
      "APPROVED",
      "brand-user",
      "Acme",
    );
    expect(res.success).toBe(true);

    const row = store.posts.get("post-finished-trial");
    expect(row.status).toBe("SCHEDULED");
    // Dispatch was NOT taken: legacy discriminators.
    expect(store.warmupTasks).toHaveLength(0);
    expect(row.vaDecidedAt).toBeNull();
    expect(row.scheduledAt.getTime()).toBe(original.getTime());
    expect(scheduleVaWarmupReminders).not.toHaveBeenCalled();
    expect(queueAdd).toHaveBeenCalledTimes(1);

    // ★ ROW PRESERVATION. Suspension is not teardown: the assignment survives,
    // so re-subscribing resumes managed fulfilment with no re-onboarding.
    expect(store.vaAssignments).toContainEqual(
      expect.objectContaining({ creatorUserId: CREATOR, vaUserId: VA }),
    );
  });

  it("a ROSTERED creator on a COMMUNITY (non-brand) campaign NOW DISPATCHES", async () => {
    // DELIBERATE REWRITE of the old wiring:500 (which asserted BYPASS). OWNER
    // PRODUCT CHANGE: staff fulfilment is Ripple's own creator offer, unrelated
    // to brands — a rostered creator's community/own post is scheduled + warmed
    // by the VA grid exactly like a brand post. So the discriminators now flip
    // TRUE: vaDecidedAt stamped, scheduledAt replaced by a grid slot. (TOMBSTONE
    // 2026-08-08: "warmup tasks minted" was the third discriminator.)
    const COMM = "camp-comm";
    store.vaAssignments.push({ creatorUserId: CREATOR, vaUserId: VA, vpnRegion: "us-west" });
    store.vaProfiles.push({ vaUserId: VA, timezone: "UTC", workingHours: { start: "09:00", end: "17:00" } });
    store.campaigns.push({
      id: COMM, userId: CREATOR, dailyVideos: 3, postIntervalMin: 120,
      archivedAt: null, brandId: "brand-comm", brand: { orgType: "COMMUNITY" },
      user: ROSTERED_USER,
    });
    const seededAt = new Date(NOW.getTime() + 400 * MS_MIN); // 14:40Z — not a grid slot
    seedHeldPost("post-B2", {
      user: ROSTERED_USER,
      campaign: COMMUNITY_CAMPAIGN,
      campaignId: COMM,
      scheduledAt: seededAt,
    });

    const res = await handleApprovalDecision("post-B2", null, "APPROVED", "brand-user", "Acme");
    expect(res.success).toBe(true);

    const row = store.posts.get("post-B2");
    expect(row.status).toBe("SCHEDULED");
    // Dispatch WAS taken — the exact discriminators the old test asserted absent.
    expect(row.vaDecidedAt).toBeInstanceOf(Date);
    expect(row.vaDecidedAt.getTime()).toBe(NOW.getTime());
    // Snapped onto the VA grid (NOT honored to the requested minute).
    expect(row.scheduledAt.getTime()).not.toBe(seededAt.getTime());
  });
});

// ─── B3. Webhook (Slack/Discord) approve routes on membership too ──────────────
describe("handleApprovalDecision — a WEBHOOK approve dispatches a non-brand ROSTERED post", () => {
  it("SLACK approve of a ROSTERED creator's community post reaches Ultra dispatch (test 15)", async () => {
    // The webhook path is the SAME choke point as on-site — routing keys on the
    // creator's roster membership, not the surface. An empty ApprovalRecord set means the
    // message-edit tail no-ops, so this exercises the dispatch decision cleanly.
    const COMM = "camp-comm-wh";
    store.vaAssignments.push({ creatorUserId: CREATOR, vaUserId: VA, vpnRegion: "us-west" });
    store.vaProfiles.push({ vaUserId: VA, timezone: "UTC", workingHours: { start: "09:00", end: "17:00" } });
    store.campaigns.push({
      id: COMM, userId: CREATOR, dailyVideos: 3, postIntervalMin: 120,
      archivedAt: null, brandId: "brand-comm", brand: { orgType: "COMMUNITY" },
      user: ROSTERED_USER,
    });
    seedHeldPost("post-wh", {
      user: ROSTERED_USER,
      campaign: COMMUNITY_CAMPAIGN,
      campaignId: COMM,
      scheduledAt: new Date(NOW.getTime() + 400 * MS_MIN),
    });

    const res = await handleApprovalDecision("post-wh", "SLACK", "APPROVED", "va-user", "VA");
    expect(res.success).toBe(true);

    const row = store.posts.get("post-wh");
    expect(row.status).toBe("SCHEDULED");
    expect(row.vaDecidedAt).toBeInstanceOf(Date);
  });
});

// ─── C. Idempotent replay ───────────────────────────────────────────────────────
describe("handleApprovalDecision — idempotent Ultra dispatch", () => {
  it("a replayed approve does not double-enqueue", async () => {
    seedRoster();
    seedHeldPost("post-C");

    const first = await handleApprovalDecision("post-C", null, "APPROVED", "b", "Acme");
    const second = await handleApprovalDecision("post-C", null, "APPROVED", "b", "Acme");

    expect(first.success).toBe(true);
    expect(second.success).toBe(false); // loser: already SCHEDULED
    expect(queueAdd).toHaveBeenCalledTimes(1);
  });
});

// ─── D. Missing-VA misconfig fails safe ─────────────────────────────────────────
describe("dispatch — creator with no VA assigned fails safe", () => {
  it("returns failure, leaves the post PENDING_APPROVAL, enqueues + mints nothing", async () => {
    // Seed profile/campaign but NO vaAssignment for the creator.
    store.vaProfiles.push({ vaUserId: VA, timezone: "UTC", workingHours: { start: "09:00", end: "17:00" } });
    store.campaigns.push({
      id: CAMPAIGN, userId: CREATOR, dailyVideos: 3, postIntervalMin: 120,
      archivedAt: null, brandId: "brand-1", brand: { orgType: "AGENCY" },
    });
    seedHeldPost("post-D");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await handleApprovalDecision("post-D", null, "APPROVED", "b", "Acme");

    expect(res.success).toBe(false);
    const row = store.posts.get("post-D");
    expect(row.status).toBe("PENDING_APPROVAL"); // retryable — never half-scheduled
    expect(row.publishJobId).toBeNull();
    expect(row.vaDecidedAt).toBeNull();
    expect(queueAdd).not.toHaveBeenCalled();
    expect(store.warmupTasks).toHaveLength(0);
    errSpy.mockRestore();
  });
});

// ─── E. Enqueue failure SELF-HEALS (no revert) ──────────────────────────────────
describe("dispatchUltraPost — enqueue failure self-heals", () => {
  it("keeps the post SCHEDULED so recover-scheduled re-enqueues", async () => {
    seedRoster();
    seedHeldPost("post-E");
    queueAdd.mockRejectedValueOnce(new Error("redis down"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await dispatchUltraPost({ postId: "post-E", now: NOW });

    // Self-heal: the committed unit STANDS. Only the BullMQ job is missing, which
    // recoverOverdueScheduledPosts re-enqueues (publishJobId CAS) once overdue —
    // so the post is genuinely scheduled and dispatch reports success.
    expect(res.ok).toBe(true);
    const row = store.posts.get("post-E");
    expect(row.status).toBe("SCHEDULED");
    expect(row.publishJobId).not.toBeNull();
    expect(row.vaDecidedAt).toBeInstanceOf(Date);
    expect(store.targets.every((t) => t.status === "SCHEDULED")).toBe(true);
    errSpy.mockRestore();
  });
});

// ─── F. Cancel-bug: DELETE removes the CORRECT (stored, versioned) job ───────────
describe("DELETE /api/posts/[id] — removes the correct publish job (cancel-bug fix)", () => {
  it("looks up the stored versioned publishJobId, never the un-versioned post-<id>", async () => {
    const storedJobId = "post-post-F-1720425600000";
    store.posts.set("post-F", {
      id: "post-F",
      userId: CREATOR,
      status: "SCHEDULED",
      videoId: "vid-F",
      creativePhase: "FILMING",
      description: "live post",
      publishJobId: storedJobId,
      video: null,
      engagementSessions: [],
      _count: { targets: 1 },
    });
    requireSessionMock.mockResolvedValue({ userId: CREATOR, error: null });

    const req = new NextRequest("http://localhost/api/posts/post-F", { method: "DELETE" });
    const res = await DELETE(req, { params: Promise.resolve({ id: "post-F" }) });

    expect(res.status).toBe(200);
    // The fix: getJob is called with the STORED id.
    expect(queueGetJob).toHaveBeenCalledWith(storedJobId);
    // And NEVER with the buggy un-versioned reconstruction.
    expect(queueGetJob).not.toHaveBeenCalledWith("post-post-F");
    // Post row deleted.
    expect(store.posts.has("post-F")).toBe(false);
  });
});

// ─── G. An unexpected dispatch throw never crashes the approval handler ──────────
describe("handleApprovalDecision — an unexpected dispatch throw is contained", () => {
  it("returns { success:false } (never propagates) when dispatchUltraPost rejects", async () => {
    seedRoster();
    seedHeldPost("post-G");
    // Force the (contractually non-throwing) dispatch to throw for this one call
    // — the messaging wrapper must swallow it into a failure result, not crash.
    vi.mocked(dispatchUltraPost).mockRejectedValueOnce(new Error("boom"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await handleApprovalDecision("post-G", null, "APPROVED", "b", "Acme");

    expect(res.success).toBe(false);
    expect(res.error).toBe("dispatch failed");
    // The decision was never applied: post untouched, nothing enqueued/minted.
    const row = store.posts.get("post-G");
    expect(row.status).toBe("PENDING_APPROVAL");
    expect(queueAdd).not.toHaveBeenCalled();
    expect(store.warmupTasks).toHaveLength(0);
    errSpy.mockRestore();
  });
});
