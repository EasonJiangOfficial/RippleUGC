/**
 * Inc 6b — Ultra shared editor POOL, ACCEPT-RACE adversarial suite.
 *
 * Focus: the atomic Uber-ACCEPT compare-and-set in `acceptEditTask`
 * (lib/editor/pool.ts) and the IDOR/auth chokepoint of the accept route
 * (app/api/editor/tasks/[id]/accept/route.ts).
 *
 * These are NOT happy-path tests. A faithful in-memory Prisma models
 * `editTask.updateMany` as a WHERE-guarded compare-and-set (only rows whose
 * status=AVAILABLE + editorUserId=null + brandId match are mutated, returning
 * an exact `{ count }`). That lets us assert:
 *   - two editors racing the SAME AVAILABLE task → EXACTLY one CLAIMED win,
 *     the loser gets 409 and does NOT overwrite the winner's editorUserId,
 *   - already-CLAIMED / already-SUBMITTED tasks → 409, no state change,
 *   - cross-org (IDOR) accept → 404, no state change (no id enumeration),
 *   - non-existent id → 404,
 *   - a win also START-stamps the linked post (EDITING/IN_PROGRESS +
 *     editStartedAt + editedByUserId), and the NOT_STARTED guard makes the
 *     post-stamp a no-op when the post already moved,
 *   - the route never calls the claim for anon (401) / non-editor (403).
 *
 * If a test that SHOULD pass fails on the real code, that is a real bug —
 * reported, not weakened.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── In-memory Prisma store ──────────────────────────────────────────────────
type EditTaskRow = {
  id: string;
  scheduledPostId: string;
  creatorUserId: string;
  campaignId: string | null;
  brandId: string | null;
  status: string;
  editorUserId: string | null;
  claimedAt: Date | null;
  submittedAt: Date | null;
  revisionNote: string | null;
  editRevisionCount: number;
  lastNudgedAt: Date | null;
};

type ScheduledPostRow = {
  id: string;
  userId: string;
  campaignId: string | null;
  creativePhase: string;
  editorState: string;
  editStartedAt: Date | null;
  editedByUserId: string | null;
  /** PostStatus — S11 voids a claim whose post is dead (CANCELLED/FAILED/…). */
  status?: string;
};

const store = vi.hoisted(() => ({
  editTasks: new Map<string, Record<string, unknown>>(),
  posts: new Map<string, Record<string, unknown>>(),
  // ⚠️ ONBOARDING (v2/editor-discord-join): `acceptEditTask` now calls
  // `getEditorOnboardingRoadmap` before its transaction, same as
  // `claimEditRequest`. DISCORD_BOT_TOKEN/DISCORD_COMMUNITY_GUILD_ID are unset
  // in every test env, so the Discord step SKIPS itself
  // (checkDiscordMembershipForUser short-circuits on "not_configured" before
  // ever touching `prisma.user`) — completion here is purely
  // hasDestination + taxSatisfied. Absent from these two maps = fully
  // onboarded (the default every pre-existing race test in this file
  // implicitly relies on); explicitly seeded `null` = not onboarded, used by
  // the "onboarding gate" describe block below.
  payoutAccounts: new Map<string, Record<string, unknown> | null>(),
  taxForms: new Map<string, Record<string, unknown> | null>(),
}));

const DEFAULT_PAYOUT_ACCOUNT = {
  paypalEmailMasked: "e***@example.com",
  version: 1,
  updatedAt: new Date("2026-01-01T00:00:00Z"),
  usPerson: true,
};

const DEFAULT_TAX_FORM = {
  id: "tax-1",
  formType: "W9",
  status: "FILED",
  contentType: "application/pdf",
  sizeBytes: 1024,
  uploadedAt: new Date("2026-01-01T00:00:00Z"),
  supersededAt: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
};

/** Does a stored row satisfy every key present in a Prisma `where` clause?
 *  Understands flat equality (incl. explicit null) plus the `{ in }` / `{ notIn }`
 *  operators the S11 atomic accept uses on the linked post's status + the void. */
function whereMatches(
  row: Record<string, unknown>,
  where: Record<string, unknown>,
): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v !== null && typeof v === "object" && !(v instanceof Date)) {
      const cond = v as Record<string, unknown>;
      if ("notIn" in cond) {
        return !(cond.notIn as unknown[]).includes(row[k]);
      }
      if ("in" in cond) {
        return (cond.in as unknown[]).includes(row[k]);
      }
    }
    return row[k] === v;
  });
}

const mockPrisma = vi.hoisted(() => ({
  editTask: {
    // Compare-and-set: mutate ONLY matching rows, return exact count.
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        let count = 0;
        for (const [id, row] of store.editTasks) {
          if (whereMatches(row, where)) {
            // Immutable replace — never mutate the existing snapshot in place.
            store.editTasks.set(id, { ...row, ...data });
            count += 1;
          }
        }
        return { count };
      },
    ),
    findFirst: vi.fn(
      async ({ where }: { where: Record<string, unknown> }) => {
        for (const row of store.editTasks.values()) {
          if (whereMatches(row, where)) return { id: row.id };
        }
        return null;
      },
    ),
    findUnique: vi.fn(
      async ({ where }: { where: { id: string } }) =>
        store.editTasks.get(where.id) ?? null,
    ),
  },
  scheduledPost: {
    updateMany: vi.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        let count = 0;
        for (const [id, row] of store.posts) {
          if (whereMatches(row, where)) {
            store.posts.set(id, { ...row, ...data });
            count += 1;
          }
        }
        return { count };
      },
    ),
    findUnique: vi.fn(
      async ({ where }: { where: { id: string } }) =>
        store.posts.get(where.id) ?? null,
    ),
  },
  // S11: accept is now ONE interactive transaction (claim + validated post entry
  // + void-on-cancel). The mock runs the callback against the same in-memory
  // client; the writes mutate the shared store immediately (no internal awaits),
  // preserving the deterministic compare-and-set the race tests rely on.
  $transaction: vi.fn(
    async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
  ),
  // ── ONBOARDING GATE deps — see the store docblock above. ──────────────────
  editorPayoutAccount: {
    findUnique: vi.fn(async ({ where }: { where: { userId: string } }) =>
      store.payoutAccounts.has(where.userId)
        ? store.payoutAccounts.get(where.userId) ?? null
        : DEFAULT_PAYOUT_ACCOUNT,
    ),
  },
  editorTaxForm: {
    findFirst: vi.fn(async ({ where }: { where: { userId: string } }) =>
      store.taxForms.has(where.userId)
        ? store.taxForms.get(where.userId) ?? null
        : DEFAULT_TAX_FORM,
    ),
  },
  // Never reached in this test env: the Discord membership check short-circuits
  // on `not_configured` before it touches `prisma.user` (see the store
  // docblock). Present only so an accidental real call fails loudly rather
  // than with a "not a function" crash that hides which mock was missing.
  user: {
    findUnique: vi.fn(async () => {
      throw new Error(
        "unexpected prisma.user.findUnique — Discord config should have short-circuited first",
      );
    }),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// Controllable auth chokepoint for the route-level IDOR tests.
const requireEditorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => requireEditorMock(),
}));

import { NextRequest, NextResponse } from "next/server";
import { acceptEditTask, voidPoolTaskForCancelledPost } from "@/lib/editor/pool";
import { POST as acceptRoute } from "@/app/api/editor/tasks/[id]/accept/route";

// ── Seed helpers ────────────────────────────────────────────────────────────
const BRAND_A = "brand-A";
const BRAND_B = "brand-B";

function seedTask(overrides: Partial<EditTaskRow> = {}): EditTaskRow {
  const row: EditTaskRow = {
    id: "task-1",
    scheduledPostId: "post-1",
    creatorUserId: "creator-1",
    campaignId: "camp-1",
    brandId: BRAND_A,
    status: "AVAILABLE",
    editorUserId: null,
    claimedAt: null,
    submittedAt: null,
    revisionNote: null,
    editRevisionCount: 0,
    lastNudgedAt: null,
    ...overrides,
  };
  store.editTasks.set(row.id, { ...row });
  return row;
}

function seedPost(overrides: Partial<ScheduledPostRow> = {}): ScheduledPostRow {
  const row: ScheduledPostRow = {
    id: "post-1",
    userId: "creator-1",
    campaignId: "camp-1",
    creativePhase: "NOT_STARTED",
    editorState: "NOT_STARTED",
    editStartedAt: null,
    editedByUserId: null,
    ...overrides,
  };
  store.posts.set(row.id, { ...row });
  return row;
}

function getTask(id = "task-1"): EditTaskRow {
  return store.editTasks.get(id) as unknown as EditTaskRow;
}
function getPost(id = "post-1"): ScheduledPostRow {
  return store.posts.get(id) as unknown as ScheduledPostRow;
}

beforeEach(() => {
  store.editTasks.clear();
  store.posts.clear();
  store.payoutAccounts.clear();
  store.taxForms.clear();
  vi.clearAllMocks();
});

// ── acceptEditTask: the atomic claim ────────────────────────────────────────
describe("acceptEditTask — atomic Uber-ACCEPT", () => {
  it("claims an AVAILABLE task and START-stamps the linked post", async () => {
    seedTask();
    seedPost();

    const res = await acceptEditTask("task-1", "editor-1", BRAND_A);

    expect(res).toEqual({
      ok: true,
      scheduledPostId: "post-1",
      creatorUserId: "creator-1",
    });

    const task = getTask();
    expect(task.status).toBe("CLAIMED");
    expect(task.editorUserId).toBe("editor-1");
    expect(task.claimedAt).toBeInstanceOf(Date);

    // Ultra has no FILMING→HAND_OFF click — accept IS the phase entry.
    const post = getPost();
    expect(post.creativePhase).toBe("EDITING");
    expect(post.editorState).toBe("IN_PROGRESS");
    expect(post.editStartedAt).toBeInstanceOf(Date);
    expect(post.editedByUserId).toBe("editor-1");
  });

  it("two editors racing the SAME AVAILABLE task → exactly ONE wins, other 409", async () => {
    seedTask();
    seedPost();

    const [r1, r2] = await Promise.all([
      acceptEditTask("task-1", "editor-1", BRAND_A),
      acceptEditTask("task-1", "editor-2", BRAND_A),
    ]);

    const wins = [r1, r2].filter((r) => r.ok === true);
    const losses = [r1, r2].filter((r) => r.ok === false);
    expect(wins).toHaveLength(1);
    expect(losses).toHaveLength(1);

    // The loser is a 409 (task existed but was already claimed), never 404.
    const loser = losses[0] as { ok: false; status: number };
    expect(loser.status).toBe(409);

    // Exactly one compare-and-set actually mutated a row (count 1 then count 0).
    const claimCalls = mockPrisma.editTask.updateMany.mock.results.map(
      (r) => (r.value as Promise<{ count: number }>),
    );
    const counts = await Promise.all(claimCalls);
    // Only the two accept-claims target editTask.updateMany here.
    expect(counts.map((c) => c.count).sort()).toEqual([0, 1]);

    // Final row is CLAIMED by exactly one of the two — and the loser did NOT
    // clobber the winner's editorUserId.
    const task = getTask();
    expect(task.status).toBe("CLAIMED");
    expect(["editor-1", "editor-2"]).toContain(task.editorUserId);
    const winner = (wins[0] as { creatorUserId: string; scheduledPostId: string });
    expect(winner.scheduledPostId).toBe("post-1");
    // The post is stamped with the winner, not overwritten twice.
    expect(getPost().editedByUserId).toBe(task.editorUserId);
  });

  it("accepting an already-CLAIMED task → 409 with NO state change", async () => {
    const claimedAt = new Date("2026-01-01T00:00:00Z");
    seedTask({
      status: "CLAIMED",
      editorUserId: "editor-1",
      claimedAt,
    });
    seedPost({
      editorState: "IN_PROGRESS",
      editedByUserId: "editor-1",
    });

    const res = await acceptEditTask("task-1", "editor-2", BRAND_A);

    expect(res.ok).toBe(false);
    expect((res as { status: number }).status).toBe(409);

    // The interloper changed nothing: still editor-1, same claimedAt.
    const task = getTask();
    expect(task.status).toBe("CLAIMED");
    expect(task.editorUserId).toBe("editor-1");
    expect(task.claimedAt).toEqual(claimedAt);
    expect(getPost().editedByUserId).toBe("editor-1");
  });

  it("accepting an already-SUBMITTED task → 409, no re-claim", async () => {
    seedTask({
      status: "SUBMITTED",
      editorUserId: "editor-1",
      claimedAt: new Date("2026-01-01T00:00:00Z"),
      submittedAt: new Date("2026-01-02T00:00:00Z"),
    });

    const res = await acceptEditTask("task-1", "editor-2", BRAND_A);

    expect(res.ok).toBe(false);
    expect((res as { status: number }).status).toBe(409);
    const task = getTask();
    expect(task.status).toBe("SUBMITTED");
    expect(task.editorUserId).toBe("editor-1");
  });

  it("IDOR: editor from another org accepting a brand-A task → 404, no claim", async () => {
    seedTask({ brandId: BRAND_A });
    seedPost();

    // brand-B editor supplies their own org scope → compare-and-set filters on
    // brandId=brand-B → 0 rows → findFirst(brandId=brand-B) misses → 404
    // (never 409, so no cross-org existence is leaked).
    const res = await acceptEditTask("task-1", "editor-x", BRAND_B);

    expect(res.ok).toBe(false);
    expect((res as { status: number }).status).toBe(404);

    // Untouched: still AVAILABLE, unclaimed.
    const task = getTask();
    expect(task.status).toBe("AVAILABLE");
    expect(task.editorUserId).toBeNull();
    expect(task.claimedAt).toBeNull();
    // Linked post never entered EDITING.
    expect(getPost().editorState).toBe("NOT_STARTED");
  });

  it("accepting a non-existent task id → 404", async () => {
    const res = await acceptEditTask("ghost", "editor-1", BRAND_A);
    expect(res.ok).toBe(false);
    expect((res as { status: number }).status).toBe(404);
    expect(store.editTasks.size).toBe(0);
  });

  it("post START-stamp is guarded on NOT_STARTED — a task whose post already moved is not re-stamped", async () => {
    // A pathological AVAILABLE task whose linked post is already IN_PROGRESS
    // under a DIFFERENT editor. The claim still succeeds (task was AVAILABLE),
    // but the editorState!=NOT_STARTED guard must NOT overwrite the editor.
    seedTask();
    seedPost({
      creativePhase: "EDITING",
      editorState: "IN_PROGRESS",
      editStartedAt: new Date("2026-01-01T00:00:00Z"),
      editedByUserId: "editor-original",
    });

    const res = await acceptEditTask("task-1", "editor-late", BRAND_A);

    expect(res.ok).toBe(true);
    // Task itself was claimed by the late editor.
    expect(getTask().editorUserId).toBe("editor-late");
    // Post accountability stamp is NOT stolen.
    const post = getPost();
    expect(post.editedByUserId).toBe("editor-original");
    expect(post.editStartedAt).toEqual(new Date("2026-01-01T00:00:00Z"));
  });

  it("does NOT re-issue a claim after the first compare-and-set fails (single updateMany on miss)", async () => {
    seedTask({ status: "CLAIMED", editorUserId: "editor-1" });

    await acceptEditTask("task-1", "editor-2", BRAND_A);

    // Exactly one claim attempt was made; the loser path uses findFirst, not a
    // second updateMany (no accidental retry that could double-claim).
    expect(mockPrisma.editTask.updateMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.editTask.findFirst).toHaveBeenCalledTimes(1);
  });
});

// ── S11: accept must validate the post atomically (void a cancelled claim) ──
describe("acceptEditTask — S11 atomic post validation + cancel-void", () => {
  const DEAD = ["CANCELLED", "FAILED", "PUBLISHED", "PARTIALLY_PUBLISHED"] as const;

  it.each(DEAD)(
    "accepting a task whose post is %s → task VOIDED (leaves the pool), post UNTOUCHED, 409",
    async (deadStatus) => {
      seedTask(); // AVAILABLE
      seedPost({ status: deadStatus, editorState: "NOT_STARTED" });

      const res = await acceptEditTask("task-1", "editor-1", BRAND_A);

      // The creator-cancel message + a retryable 409 (never a silent claim).
      expect(res).toEqual({
        ok: false,
        status: 409,
        message: "This video was cancelled by the creator.",
      });

      // The task did NOT persist as CLAIMED — it was voided out of the pool.
      const task = getTask();
      expect(task.status).toBe("VOID");
      expect(task.editorUserId).toBeNull();
      expect(task.claimedAt).toBeNull();

      // The dead post was NEVER dragged into EDITING/IN_PROGRESS.
      const p = getPost();
      expect(p.status).toBe(deadStatus);
      expect(p.editorState).toBe("NOT_STARTED");
      expect(p.editedByUserId).toBeNull();
      expect(p.creativePhase).toBe("NOT_STARTED");
    },
  );

  it("a VOIDED task can never be re-accepted (409 not-found-ish), it stays out of the pool", async () => {
    seedTask({ status: "VOID", editorUserId: null, claimedAt: null });
    seedPost({ status: "CANCELLED" });

    const res = await acceptEditTask("task-1", "editor-2", BRAND_A);

    // Not AVAILABLE → claim misses → in-org but not claimable → 409, never re-claimed.
    expect(res.ok).toBe(false);
    expect((res as { status: number }).status).toBe(409);
    expect(getTask().status).toBe("VOID");
    expect(getTask().editorUserId).toBeNull();
  });

  it("a LIVE post already past NOT_STARTED still lets the claim stand (no void, no re-stamp) — S11 does NOT over-void", async () => {
    // The pre-S11 behavior for a benign already-moving live post must survive:
    // the claim succeeds and the START stamp is a no-op (not stolen, not voided).
    seedTask();
    seedPost({
      status: "SCHEDULED", // a LIVE status (not in the dead set)
      creativePhase: "EDITING",
      editorState: "IN_PROGRESS",
      editStartedAt: new Date("2026-01-01T00:00:00Z"),
      editedByUserId: "editor-original",
    });

    const res = await acceptEditTask("task-1", "editor-late", BRAND_A);

    expect(res.ok).toBe(true);
    const task = getTask();
    expect(task.status).toBe("CLAIMED"); // claim stands — NOT voided
    expect(task.editorUserId).toBe("editor-late");
    const p = getPost();
    expect(p.editedByUserId).toBe("editor-original"); // stamp not stolen
    expect(p.editStartedAt).toEqual(new Date("2026-01-01T00:00:00Z"));
  });

  it("the transition + void run in ONE transaction (atomic accept)", async () => {
    seedTask();
    seedPost({ status: "CANCELLED" });

    await acceptEditTask("task-1", "editor-1", BRAND_A);

    // Exactly one transaction wrapped claim → validate → void.
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("a NORMAL accept (live NOT_STARTED post) is unchanged: CLAIMED + post IN_PROGRESS, never voided", async () => {
    seedTask();
    seedPost({ status: "PENDING_APPROVAL", editorState: "NOT_STARTED" });

    const res = await acceptEditTask("task-1", "editor-1", BRAND_A);

    expect(res).toEqual({
      ok: true,
      scheduledPostId: "post-1",
      creatorUserId: "creator-1",
    });
    expect(getTask().status).toBe("CLAIMED");
    expect(getPost().editorState).toBe("IN_PROGRESS");
    expect(getPost().editedByUserId).toBe("editor-1");
  });
});

// ── Debrand: a brand-null Ultra OWN-content task is claimable (brandId null) ──
// mintEditTask only mints a brandId-null task for an ULTRA-managed creator, so a
// null claim inherently targets an Ultra own-content task. The claim guard was
// widened from `brandId: string` to `string | null`; passing null matches on
// `brandId IS NULL` and the compare-and-set winner-take-all is preserved.
describe("acceptEditTask — brand-null Ultra task (debrand)", () => {
  it("claims a brandId-null task when the editor passes null → CLAIMED, post entered", async () => {
    seedTask({ brandId: null });
    seedPost();

    const res = await acceptEditTask("task-1", "editor-1", null);

    expect(res).toEqual({
      ok: true,
      scheduledPostId: "post-1",
      creatorUserId: "creator-1",
    });
    const task = getTask();
    expect(task.status).toBe("CLAIMED");
    expect(task.editorUserId).toBe("editor-1");
    expect(getPost().editorState).toBe("IN_PROGRESS");
  });

  it("two editors racing the SAME brand-null task → exactly ONE wins, the other 409", async () => {
    seedTask({ brandId: null });
    seedPost();

    const [r1, r2] = await Promise.all([
      acceptEditTask("task-1", "editor-1", null),
      acceptEditTask("task-1", "editor-2", null),
    ]);

    expect([r1, r2].filter((r) => r.ok === true)).toHaveLength(1);
    const loss = [r1, r2].find((r) => r.ok === false) as { ok: false; status: number };
    expect(loss.status).toBe(409); // existed (IS NULL matched) → already-claimed, not 404
    const task = getTask();
    expect(task.status).toBe("CLAIMED");
    expect(["editor-1", "editor-2"]).toContain(task.editorUserId);
  });

  it("still refuses a cross-editor re-claim of an already-CLAIMED brand-null task → 409, no steal", async () => {
    seedTask({
      brandId: null,
      status: "CLAIMED",
      editorUserId: "editor-1",
      claimedAt: new Date("2026-01-01T00:00:00Z"),
    });
    seedPost({ editorState: "IN_PROGRESS", editedByUserId: "editor-1" });

    const res = await acceptEditTask("task-1", "editor-2", null);

    expect(res.ok).toBe(false);
    expect((res as { status: number }).status).toBe(409);
    expect(getTask().editorUserId).toBe("editor-1"); // not stolen
  });
});

// ── ONBOARDING GATE (v2/editor-discord-join scope-fix) ──────────────────────
// `acceptEditTask` is the EditTask/ULTRA accept path — a SEPARATE lane from
// the marketplace's `claimEditRequest`, which already had this gate. A
// not-yet-onboarded editor could still accept EditTask work with no gate at
// all, which is the exact bypass this suite pins shut. Same predicate
// (`isEditorOnboardingComplete`), same placement (before the transaction, so
// a refusal touches nothing).
describe("acceptEditTask — the onboarding gate", () => {
  it("refuses an editor with no PayPal destination on file, touching nothing", async () => {
    seedTask();
    seedPost();
    store.payoutAccounts.set("editor-1", null); // not configured → not onboarded

    const res = await acceptEditTask("task-1", "editor-1", BRAND_A);

    expect(res.ok).toBe(false);
    expect((res as { status: number }).status).toBe(403);
    expect((res as { message: string }).message).toMatch(/PayPal payout email/i);

    // Untouched — the task never left AVAILABLE, and the transaction was
    // never entered.
    expect(getTask().status).toBe("AVAILABLE");
    expect(getTask().editorUserId).toBeNull();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("refuses an editor with PayPal set but no tax form filed", async () => {
    seedTask();
    seedPost();
    store.taxForms.set("editor-1", null);

    const res = await acceptEditTask("task-1", "editor-1", BRAND_A);

    expect(res.ok).toBe(false);
    expect((res as { status: number }).status).toBe(403);
    expect((res as { message: string }).message).toMatch(/tax form/i);
    expect(getTask().status).toBe("AVAILABLE");
  });

  it("a fully onboarded editor (the default in this file) still accepts normally", async () => {
    seedTask();
    seedPost();

    const res = await acceptEditTask("task-1", "editor-1", BRAND_A);

    expect(res.ok).toBe(true);
    expect(getTask().status).toBe("CLAIMED");
  });

  it("an editor who finishes onboarding after an earlier refusal can then accept", async () => {
    seedTask();
    seedPost();
    store.payoutAccounts.set("editor-1", null);

    const first = await acceptEditTask("task-1", "editor-1", BRAND_A);
    expect(first.ok).toBe(false);

    store.payoutAccounts.delete("editor-1"); // back to the fully-onboarded default
    const second = await acceptEditTask("task-1", "editor-1", BRAND_A);
    expect(second.ok).toBe(true);
    expect(getTask().status).toBe("CLAIMED");
  });
});

// ── A6: creator-cancel voids the pool task ──────────────────────────────────
describe("voidPoolTaskForCancelledPost — A6 creator-cancel hook", () => {
  it("voids an AVAILABLE task for the post (leaves the pool)", async () => {
    seedTask({ status: "AVAILABLE", editorUserId: null, claimedAt: null });

    const voided = await voidPoolTaskForCancelledPost("post-1");

    expect(voided).toBe(1);
    expect(getTask().status).toBe("VOID");
  });

  it("voids a CLAIMED task too (an editor can never submit a cancelled post → no strand)", async () => {
    seedTask({
      status: "CLAIMED",
      editorUserId: "editor-1",
      claimedAt: new Date("2026-01-01T00:00:00Z"),
    });

    const voided = await voidPoolTaskForCancelledPost("post-1");

    expect(voided).toBe(1);
    const task = getTask();
    expect(task.status).toBe("VOID");
    expect(task.editorUserId).toBeNull();
    expect(task.claimedAt).toBeNull();
  });

  it.each(["SUBMITTED", "DONE", "VOID"] as const)(
    "leaves a terminal %s task UNTOUCHED (already out of the pool)",
    async (terminal) => {
      seedTask({ status: terminal, editorUserId: "editor-1" });

      const voided = await voidPoolTaskForCancelledPost("post-1");

      expect(voided).toBe(0);
      expect(getTask().status).toBe(terminal);
    },
  );

  it("is a no-op (0) for a post with NO pool task (non-Ultra row)", async () => {
    const voided = await voidPoolTaskForCancelledPost("ghost-post");
    expect(voided).toBe(0);
    expect(store.editTasks.size).toBe(0);
  });
});

// ── Route chokepoint: auth + IDOR before any claim ──────────────────────────
describe("POST /api/editor/tasks/[id]/accept — auth guard", () => {
  function callRoute(id: string) {
    return acceptRoute(new NextRequest("http://localhost/api/editor/tasks/x/accept", {
      method: "POST",
    }), { params: Promise.resolve({ id }) });
  }

  it("anon (401 from requireEditor) → 401 and NEVER claims", async () => {
    seedTask();
    seedPost();
    requireEditorMock.mockResolvedValue({
      userId: null,
      brandId: null,
      creatorUserIds: null,
      isHeadEditor: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const res = await callRoute("task-1");
    expect(res.status).toBe(401);

    // The atomic claim was never reached — task untouched.
    expect(mockPrisma.editTask.updateMany).not.toHaveBeenCalled();
    expect(getTask().status).toBe("AVAILABLE");
    expect(getTask().editorUserId).toBeNull();
  });

  it("authenticated non-editor (403 from requireEditor) → 403 and NEVER claims", async () => {
    seedTask();
    requireEditorMock.mockResolvedValue({
      userId: null,
      brandId: null,
      creatorUserIds: null,
      isHeadEditor: null,
      error: NextResponse.json({ error: "Editor access required" }, { status: 403 }),
    });

    const res = await callRoute("task-1");
    expect(res.status).toBe(403);
    expect(mockPrisma.editTask.updateMany).not.toHaveBeenCalled();
    expect(getTask().status).toBe("AVAILABLE");
  });

  it("valid editor from a DIFFERENT org → route surfaces 404 (IDOR-safe), task untouched", async () => {
    seedTask({ brandId: BRAND_A });
    seedPost();
    // requireEditor resolves the acting editor's OWN org (brand-B) — the route
    // passes that brandId straight into the org-scoped claim.
    requireEditorMock.mockResolvedValue({
      userId: "editor-x",
      brandId: BRAND_B,
      creatorUserIds: [],
      isHeadEditor: false,
      error: null,
    });

    const res = await callRoute("task-1");
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("Task not found.");
    expect(getTask().status).toBe("AVAILABLE");
    expect(getTask().editorUserId).toBeNull();
  });

  it("valid in-org editor wins → 200 with scheduledPostId, task CLAIMED", async () => {
    seedTask({ brandId: BRAND_A });
    seedPost();
    requireEditorMock.mockResolvedValue({
      userId: "editor-1",
      brandId: BRAND_A,
      creatorUserIds: [],
      isHeadEditor: false,
      error: null,
    });

    const res = await callRoute("task-1");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, scheduledPostId: "post-1" });
    expect(getTask().status).toBe("CLAIMED");
    expect(getTask().editorUserId).toBe("editor-1");
  });
});
