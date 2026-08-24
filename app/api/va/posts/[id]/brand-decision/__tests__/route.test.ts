/**
 * POST /api/va/posts/[id]/brand-decision — the Ultra VA brand-approval action
 * (Inc 4, plan §3). ADVERSARIAL, NEGATIVE tests: each asserts EXACT status
 * codes, the precise side effects that must (or must NOT) happen, and the
 * response shape — never merely "did not throw".
 *
 * The full route → lib/va/brand-decision → lib/footage/workflow chain runs for
 * real; only the true boundaries are mocked (prisma, requireVa, rate-limit,
 * handleApprovalDecision, and the best-effort notify/cancel side effects).
 *
 * Invariants under test:
 *   - IDOR: an out-of-scope / nonexistent id (loader → null) is 404, never a
 *     decision; empty assignment scope short-circuits to 404.
 *   - APPROVED delegates to handleApprovalDecision("APPROVED", …) and, ONLY on
 *     success, stamps vaDecidedAt + returns the dispatch-assigned scheduledAt.
 *   - A dispatch !ok (e.g. no open grid slot) surfaces the error to the VA and
 *     the post stays PENDING_APPROVAL (retryable) — a 400/409, NEVER a 500, and
 *     NEVER a vaDecidedAt stamp.
 *   - NEEDS_CHANGES takes the footage REQUEST_REVISION path (back to the editor)
 *     and NEVER schedules / NEVER calls handleApprovalDecision.
 *   - SENT stamps vaSentToBrandAt only (no transition, no scheduling).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

// ── Boundary mocks ───────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  scheduledPost: {
    findFirst: vi.fn(),
    updateMany: vi.fn(),
    findUnique: vi.fn(),
  },
  user: { findUnique: vi.fn() },
  // S10: the revision write + pool re-open now run in ONE transaction. These are
  // the boundaries reopenEditTaskForRevision touches; the default in beforeEach
  // makes the re-open a no-op (non-Ultra post has no pool task) so it commits.
  editTask: { findUnique: vi.fn(), update: vi.fn() },
  brandTeamMember: { findFirst: vi.fn() },
  // Durable "iterations per brand" ledger (owner directive 2026-07-10): the
  // revision tx also writes a PostRevisionEvent row (source VA_BRAND).
  postRevisionEvent: { create: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockRequireVa = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/auth", () => ({ requireVa: () => mockRequireVa() }));

const mockCheckRateLimit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: () => mockCheckRateLimit() }));

const mockHandleApprovalDecision = vi.hoisted(() => vi.fn());
vi.mock("@/lib/messaging", () => ({
  handleApprovalDecision: (...args: unknown[]) => mockHandleApprovalDecision(...args),
}));

// Best-effort side effects of the revision path — kept as spies so we can assert
// they are fired, and prove a failure in them never fails the decision.
const mockNotifyEditors = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notification-service", () => ({
  notifyEditorsRevisionRequested: (...a: unknown[]) => mockNotifyEditors(...a),
}));
const mockCancelReminder = vi.hoisted(() => vi.fn());
vi.mock("@/lib/queue", () => ({
  cancelPostReminderJob: (...a: unknown[]) => mockCancelReminder(...a),
}));

import { POST } from "../route";

// ── Fixtures / helpers ───────────────────────────────────────────────────────
const POST_ID = "post-abc";

function call(id: string, body: unknown) {
  return POST(
    new Request(`http://localhost/api/va/posts/${id}/brand-decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );
}

function vaOk(creatorIds: string[]) {
  return { vaUserId: "va1", brandId: "org1", creatorIds, error: null };
}

/** A held, brand-sponsored post in the VA's scope, ready to decide. */
function heldPost(overrides: Record<string, unknown> = {}) {
  return {
    id: POST_ID,
    userId: "cA",
    status: "PENDING_APPROVAL",
    // REQUEST_REVISION preconditions satisfied by default:
    creativePhase: "FEEDBACK",
    editorState: "DONE",
    editRevisionCount: 1,
    footageApprovedAt: new Date("2026-07-01T00:00:00.000Z"),
    description: "Nike spring cut",
    script: "hook / body / cta",
    scheduledAt: new Date("2026-07-10T15:00:00.000Z"),
    // The editor's delivered cut. Stamped onto the ledger row as
    // `supersededVideoId` so this round's cut survives the next delivery
    // overwriting `editedVideoId`.
    editedVideoId: "edited-cut-1",
    // Non-Ultra by default (manually-created / non-script). Ultra tests override
    // with a Date to exercise the scoped revision video-clear (Fix #2).
    ultraScriptDroppedAt: null,
    // Denormalized at load time by loadScopedApprovalPost's `campaign.brandId`
    // select (owner directive 2026-07-10 — revision iterations per brand).
    campaign: { brandId: "brand-1" },
    ...overrides,
  };
}

/** Find the scheduledPost.updateMany call whose `data` carries `key`. */
function updateManyCallWith(key: string) {
  return mockPrisma.scheduledPost.updateMany.mock.calls.find(
    ([arg]) => arg?.data && Object.prototype.hasOwnProperty.call(arg.data, key),
  )?.[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireVa.mockResolvedValue(vaOk(["cA", "cB"]));
  mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 19, retryAfterSec: 0 });
  mockPrisma.scheduledPost.findFirst.mockResolvedValue(heldPost());
  mockPrisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.scheduledPost.findUnique.mockResolvedValue({
    scheduledAt: new Date("2026-07-10T15:00:00.000Z"),
  });
  mockPrisma.user.findUnique.mockResolvedValue({ name: "Val the VA", email: "val@org.com" });
  mockHandleApprovalDecision.mockResolvedValue({ success: true });
  mockNotifyEditors.mockResolvedValue(undefined);
  mockCancelReminder.mockResolvedValue(undefined);
  // Default: the held post is non-Ultra → no pool task → re-open is a no-op that
  // commits with the revision. The tx runs its callback against the same client.
  mockPrisma.editTask.findUnique.mockResolvedValue(null);
  mockPrisma.editTask.update.mockResolvedValue({});
  mockPrisma.brandTeamMember.findFirst.mockResolvedValue(null);
  mockPrisma.postRevisionEvent.create.mockResolvedValue({});
  mockPrisma.$transaction.mockImplementation(
    async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma),
  );
});

// ── Auth / guard / validation ────────────────────────────────────────────────
describe("brand-decision — auth, rate-limit & validation gates", () => {
  it("non-VA session → returns requireVa's error verbatim, touches nothing", async () => {
    mockRequireVa.mockResolvedValue({
      vaUserId: null,
      creatorIds: null,
      error: NextResponse.json({ error: "VA access required" }, { status: 403 }),
    });

    const res = await call(POST_ID, { action: "APPROVED" });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "VA access required" });
    expect(mockCheckRateLimit).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.findFirst).not.toHaveBeenCalled();
    expect(mockHandleApprovalDecision).not.toHaveBeenCalled();
  });

  it("rate limit exceeded → 429, never loads the post nor decides", async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 30 });

    const res = await call(POST_ID, { action: "APPROVED" });

    expect(res.status).toBe(429);
    expect(mockPrisma.scheduledPost.findFirst).not.toHaveBeenCalled();
    expect(mockHandleApprovalDecision).not.toHaveBeenCalled();
  });

  it("unknown action → 400, no load, no decision", async () => {
    const res = await call(POST_ID, { action: "DELETE_EVERYTHING" });

    expect(res.status).toBe(400);
    expect(mockPrisma.scheduledPost.findFirst).not.toHaveBeenCalled();
    expect(mockHandleApprovalDecision).not.toHaveBeenCalled();
  });

  it("note over 1000 chars → 400 (input validation at the boundary)", async () => {
    const res = await call(POST_ID, { action: "NEEDS_CHANGES", note: "x".repeat(1001) });

    expect(res.status).toBe(400);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

// ── IDOR / existence / status ────────────────────────────────────────────────
describe("brand-decision — IDOR & lifecycle guards", () => {
  it("id NOT in the VA's scope (loader → null) → 404, and NEVER schedules", async () => {
    mockPrisma.scheduledPost.findFirst.mockResolvedValue(null);

    const res = await call(POST_ID, { action: "APPROVED" });

    expect(res.status).toBe(404);
    expect(mockHandleApprovalDecision).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("loader is scoped to the acting VA's creatorIds (no cross-tenant read)", async () => {
    await call(POST_ID, { action: "SENT" });

    const arg = mockPrisma.scheduledPost.findFirst.mock.calls[0][0];
    expect(arg.where).toMatchObject({ id: POST_ID, userId: { in: ["cA", "cB"] } });
  });

  it("empty assignment scope → 404 without any DB read (short-circuit)", async () => {
    mockRequireVa.mockResolvedValue(vaOk([]));

    const res = await call(POST_ID, { action: "APPROVED" });

    expect(res.status).toBe(404);
    expect(mockPrisma.scheduledPost.findFirst).not.toHaveBeenCalled();
    expect(mockHandleApprovalDecision).not.toHaveBeenCalled();
  });

  it("post already SCHEDULED (not pending) → 409, never re-schedules", async () => {
    mockPrisma.scheduledPost.findFirst.mockResolvedValue(
      heldPost({ status: "SCHEDULED" }),
    );

    const res = await call(POST_ID, { action: "APPROVED" });

    expect(res.status).toBe(409);
    expect(mockHandleApprovalDecision).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

// ── SENT (mark-sent accountability) ──────────────────────────────────────────
describe("brand-decision — SENT stamps vaSentToBrandAt only", () => {
  it("stamps vaSentToBrandAt guarded on status+scope; NO transition, NO scheduling", async () => {
    const res = await call(POST_ID, { action: "SENT" });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(typeof body.vaSentToBrandAt).toBe("string");
    expect(Number.isNaN(Date.parse(body.vaSentToBrandAt))).toBe(false);

    const stamp = updateManyCallWith("vaSentToBrandAt");
    expect(stamp).toBeTruthy();
    expect(stamp.where).toMatchObject({
      id: POST_ID,
      userId: { in: ["cA", "cB"] },
      status: "PENDING_APPROVAL",
    });
    expect(stamp.data.vaSentToBrandAt).toBeInstanceOf(Date);

    // Accountability only — must not touch the decision paths.
    expect(mockHandleApprovalDecision).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.findUnique).not.toHaveBeenCalled();
    expect(updateManyCallWith("vaDecidedAt")).toBeFalsy();
  });

  it("SENT loses the guarded race (updateMany count 0) → 409, ok not returned", async () => {
    mockPrisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    const res = await call(POST_ID, { action: "SENT" });

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.ok).toBeUndefined();
    expect(body.error).toBeTruthy();
  });
});

// ── APPROVED (delegates to handleApprovalDecision) ───────────────────────────
describe("brand-decision — APPROVED", () => {
  it("calls handleApprovalDecision('APPROVED', …) then stamps vaDecidedAt and returns scheduledAt", async () => {
    const res = await call(POST_ID, { action: "APPROVED" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      scheduledAt: "2026-07-10T15:00:00.000Z",
    });

    // Exact delegation contract: (postId, null, "APPROVED", vaUserId, vaName).
    expect(mockHandleApprovalDecision).toHaveBeenCalledTimes(1);
    expect(mockHandleApprovalDecision).toHaveBeenCalledWith(
      POST_ID,
      null,
      "APPROVED",
      "va1",
      "Val the VA",
    );

    // Accountability stamp only AFTER a successful dispatch.
    const stamp = updateManyCallWith("vaDecidedAt");
    expect(stamp).toBeTruthy();
    expect(stamp.data.vaDecidedAt).toBeInstanceOf(Date);
    expect(stamp.where).toMatchObject({ id: POST_ID, userId: { in: ["cA", "cB"] } });

    // Route must re-read the dispatch-assigned time, not invent it.
    expect(mockPrisma.scheduledPost.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: POST_ID } }),
    );
  });

  it("dispatch !ok with a NON-conflict reason (no open grid slot) → 400, post STAYS pending (retryable), NOT 500", async () => {
    mockHandleApprovalDecision.mockResolvedValue({
      success: false,
      error: "No open grid slot for the target window.",
    });

    const res = await call(POST_ID, { action: "APPROVED" });

    // Retryable failure surfaced to the VA — never a 5xx.
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("No open grid slot for the target window.");
    expect(body.ok).toBeUndefined();

    // Critically: NO accountability stamp, so the post is untouched & retryable.
    expect(updateManyCallWith("vaDecidedAt")).toBeFalsy();
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("dispatch !ok that is a real conflict ('Post is already …') → 409", async () => {
    mockHandleApprovalDecision.mockResolvedValue({
      success: false,
      error: "Post is already scheduled.",
    });

    const res = await call(POST_ID, { action: "APPROVED" });

    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("Post is already scheduled.");
    expect(updateManyCallWith("vaDecidedAt")).toBeFalsy();
  });

  // R7 (privacy): decidedByName is rendered to the CREATOR ("approved by …" in
  // the decision email / Slack / Discord). A nameless VA must NEVER leak their
  // raw email — the route falls through to the neutral "VA" label instead.
  it("a nameless VA falls back to 'VA' and NEVER leaks their email (R7)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ name: null, email: "val@org.com" });

    await call(POST_ID, { action: "APPROVED" });

    expect(mockHandleApprovalDecision).toHaveBeenCalledWith(
      POST_ID,
      null,
      "APPROVED",
      "va1",
      "VA",
    );
    // The email must appear in NONE of the delegation arguments.
    const args = mockHandleApprovalDecision.mock.calls[0];
    expect(JSON.stringify(args)).not.toContain("val@org.com");
  });

  it("uses the VA's display NAME when present (unchanged)", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ name: "Val the VA", email: "val@org.com" });

    await call(POST_ID, { action: "APPROVED" });

    expect(mockHandleApprovalDecision).toHaveBeenCalledWith(
      POST_ID,
      null,
      "APPROVED",
      "va1",
      "Val the VA",
    );
  });

  it("falls back to 'VA' when the actor row is missing entirely", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);

    await call(POST_ID, { action: "APPROVED" });

    expect(mockHandleApprovalDecision).toHaveBeenCalledWith(
      POST_ID,
      null,
      "APPROVED",
      "va1",
      "VA",
    );
  });

  it("scheduledAt re-read returns null-ish → response scheduledAt is null (no crash)", async () => {
    mockPrisma.scheduledPost.findUnique.mockResolvedValue({ scheduledAt: null });

    const res = await call(POST_ID, { action: "APPROVED" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, scheduledAt: null });
  });
});

// ── NEEDS_CHANGES (footage REQUEST_REVISION back to editor) ──────────────────
describe("brand-decision — NEEDS_CHANGES routes to the editor, never schedules", () => {
  it("applies the REQUEST_REVISION patch (+vaDecidedAt) and returns ok, without approving", async () => {
    const res = await call(POST_ID, { action: "NEEDS_CHANGES", note: "tighten the hook" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    // The revision write: guarded on status+scope, carries the reset patch.
    const patch = updateManyCallWith("creativePhase");
    expect(patch).toBeTruthy();
    expect(patch.where).toMatchObject({
      id: POST_ID,
      userId: { in: ["cA", "cB"] },
      status: "PENDING_APPROVAL",
    });
    expect(patch.data).toMatchObject({
      creativePhase: "EDITING",
      editorState: "NOT_STARTED",
      editStartedAt: null,
      editDoneAt: null,
      editedByUserId: null,
      editRevisionCount: 2, // bumped from 1
      footageApprovedAt: null,
      vaDecidedAt: expect.any(Date),
    });

    // MUST NOT schedule / approve.
    expect(mockHandleApprovalDecision).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.findUnique).not.toHaveBeenCalled();

    // Best-effort editor handoff fired.
    expect(mockNotifyEditors).toHaveBeenCalledWith(
      expect.objectContaining({ creatorUserId: "cA", postId: POST_ID }),
    );
    expect(mockCancelReminder).toHaveBeenCalledWith(POST_ID);
  });

  // CODEX-711 finding #2: the revision must RESET the "sent to brand" stamp.
  // Otherwise `vaSentToBrandAt` from the previous cut survives, and when the
  // editor's re-exported READY cut re-attaches (FEEDBACK/DONE) the row re-enters
  // the VA queue still rendering a stale "Sent ✓ waiting Nh" chip
  // (VaBrandApprovalCard) — the VA would think the NEW cut was already sent.
  it("clears the stale vaSentToBrandAt in the revision write (no phantom 'Sent' on re-entry)", async () => {
    const res = await call(POST_ID, { action: "NEEDS_CHANGES", note: "redo the CTA" });
    expect(res.status).toBe(200);

    // Same guarded write as the phase reset — it must carry vaSentToBrandAt:null.
    const patch = updateManyCallWith("vaSentToBrandAt");
    expect(patch).toBeTruthy();
    expect(patch.where).toMatchObject({ id: POST_ID, status: "PENDING_APPROVAL" });
    expect(patch.data).toMatchObject({ creativePhase: "EDITING", vaSentToBrandAt: null });
    expect(patch.data.vaSentToBrandAt).toBeNull();
    // vaDecidedAt records THIS decision and never renders in the queue card — set, not cleared.
    expect(patch.data.vaDecidedAt).toBeInstanceOf(Date);
  });

  it("workflow precondition fails (editor not DONE) → 409, NO write, NO notify", async () => {
    mockPrisma.scheduledPost.findFirst.mockResolvedValue(
      heldPost({ editorState: "IN_PROGRESS" }),
    );

    const res = await call(POST_ID, { action: "NEEDS_CHANGES" });

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/finished this video/i);
    expect(updateManyCallWith("creativePhase")).toBeFalsy();
    expect(mockNotifyEditors).not.toHaveBeenCalled();
    expect(mockHandleApprovalDecision).not.toHaveBeenCalled();
  });

  it("workflow precondition fails (not in FEEDBACK phase) → 409, no write", async () => {
    mockPrisma.scheduledPost.findFirst.mockResolvedValue(
      heldPost({ creativePhase: "EDITING" }),
    );

    const res = await call(POST_ID, { action: "NEEDS_CHANGES" });

    expect(res.status).toBe(409);
    expect(updateManyCallWith("creativePhase")).toBeFalsy();
    expect(mockNotifyEditors).not.toHaveBeenCalled();
  });

  it("revision write loses the guarded race (count 0) → 409", async () => {
    mockPrisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    const res = await call(POST_ID, { action: "NEEDS_CHANGES" });

    expect(res.status).toBe(409);
    expect((await res.json()).ok).toBeUndefined();
  });

  it("best-effort side-effect failure does NOT fail the decision (still 200 ok)", async () => {
    mockNotifyEditors.mockRejectedValue(new Error("editor pool offline"));
    mockCancelReminder.mockRejectedValue(new Error("redis down"));

    const res = await call(POST_ID, { action: "NEEDS_CHANGES" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  // FIX 2: the VA's trimmed note must reach the editor. The route mocks only the
  // notifier boundary, so this proves the WHOLE route → requestBrandRevision →
  // notifyEditorsRevisionRequested chain forwards `note` verbatim.
  it("FIX 2: threads the VA note through to the editor notifier when present", async () => {
    await call(POST_ID, { action: "NEEDS_CHANGES", note: "tighten the hook" });

    expect(mockNotifyEditors).toHaveBeenCalledWith(
      expect.objectContaining({
        creatorUserId: "cA",
        postId: POST_ID,
        note: "tighten the hook",
      }),
    );
  });

  it("FIX 2: forwards an undefined note (generic notification) when the VA left it blank", async () => {
    await call(POST_ID, { action: "NEEDS_CHANGES" });

    expect(mockNotifyEditors).toHaveBeenCalledWith(
      expect.objectContaining({ creatorUserId: "cA", postId: POST_ID, note: undefined }),
    );
  });

  it("INC8 FIX 2: a NON-Ultra post (ultraScriptDroppedAt null) KEEPS its video through the revision", async () => {
    // Default heldPost() is non-Ultra (ultraScriptDroppedAt null).
    const res = await call(POST_ID, { action: "NEEDS_CHANGES", note: "re-cut the intro" });
    expect(res.status).toBe(200);

    const patch = updateManyCallWith("creativePhase");
    expect(patch).toBeTruthy();
    // The video FK is NEVER touched — no non-Ultra READY path exists to refill it.
    expect(Object.prototype.hasOwnProperty.call(patch.data, "videoId")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(patch.data, "filledFromDriveAt")).toBe(false);
    // The footage reset (back to the editor) still happens.
    expect(patch.data).toMatchObject({ creativePhase: "EDITING", editorState: "NOT_STARTED" });
    expect(mockHandleApprovalDecision).not.toHaveBeenCalled();
  });
});

// ── PostRevisionEvent ledger (owner directive 2026-07-10) ────────────────────
describe("brand-decision — durable PostRevisionEvent ledger", () => {
  it("NEEDS_CHANGES creates exactly one event: source VA_BRAND, exact note, brandId, requestedByUserId, scheduledPostId", async () => {
    const res = await call(POST_ID, { action: "NEEDS_CHANGES", note: "tighten the hook" });
    expect(res.status).toBe(200);

    expect(mockPrisma.postRevisionEvent.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.postRevisionEvent.create).toHaveBeenCalledWith({
      data: {
        scheduledPostId: POST_ID,
        source: "VA_BRAND",
        note: "tighten the hook",
        requestedByUserId: "va1",
        brandId: "brand-1",
        // THE ROUND: editRevisionCount was 1, so this row opens round 2 — the
        // same 2 the guarded write above bumped the column to.
        revisionNumber: 2,
        // THE CUT IT REJECTS: without this the next delivery overwrites
        // `editedVideoId` and round 2's predecessor becomes unidentifiable.
        supersededVideoId: "edited-cut-1",
      },
    });
  });

  it("the round number is the post's editRevisionCount AFTER the bump, not a running row count", async () => {
    // A post that has already been round-tripped four times by the OLD
    // (pre-numbering) flow: `editRevisionCount` says 4 even though the ledger
    // may hold no rows at all. The next round is 5 — never "row 1".
    mockPrisma.scheduledPost.findFirst.mockResolvedValue(
      heldPost({ editRevisionCount: 4 }),
    );

    await call(POST_ID, { action: "NEEDS_CHANGES", note: "again" });

    expect(mockPrisma.postRevisionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ revisionNumber: 5 }),
    });
  });

  it("no delivered cut → supersededVideoId is null, never a placeholder", async () => {
    mockPrisma.scheduledPost.findFirst.mockResolvedValue(
      heldPost({ editedVideoId: null }),
    );

    await call(POST_ID, { action: "NEEDS_CHANGES", note: "redo" });

    expect(mockPrisma.postRevisionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ supersededVideoId: null }),
    });
  });

  it("DOUBLE SUBMIT: the unique index rejects the second round → 409, never a 500", async () => {
    mockPrisma.postRevisionEvent.create.mockRejectedValue(
      Object.assign(new Error("Unique constraint failed"), {
        code: "P2002",
        meta: { target: ["scheduledPostId", "revisionNumber"] },
      }),
    );

    const res = await call(POST_ID, { action: "NEEDS_CHANGES", note: "twice" });

    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("This revision was already sent.");
  });

  it("NEEDS_CHANGES with no note → event note is null (never undefined/empty string)", async () => {
    await call(POST_ID, { action: "NEEDS_CHANGES" });

    expect(mockPrisma.postRevisionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ note: null }),
    });
  });

  it("brandId is null when the post's campaign has no sponsoring brand", async () => {
    mockPrisma.scheduledPost.findFirst.mockResolvedValue(
      heldPost({ campaign: { brandId: null } }),
    );

    await call(POST_ID, { action: "NEEDS_CHANGES", note: "redo" });

    expect(mockPrisma.postRevisionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ brandId: null }),
    });
  });

  it("APPROVED never writes a PostRevisionEvent", async () => {
    const res = await call(POST_ID, { action: "APPROVED" });
    expect(res.status).toBe(200);
    expect(mockPrisma.postRevisionEvent.create).not.toHaveBeenCalled();
  });

  it("SENT never writes a PostRevisionEvent", async () => {
    const res = await call(POST_ID, { action: "SENT" });
    expect(res.status).toBe(200);
    expect(mockPrisma.postRevisionEvent.create).not.toHaveBeenCalled();
  });

  it("revision write loses the guarded race (count 0) → 409, and NO event is written", async () => {
    mockPrisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    const res = await call(POST_ID, { action: "NEEDS_CHANGES", note: "too late" });

    expect(res.status).toBe(409);
    expect(mockPrisma.postRevisionEvent.create).not.toHaveBeenCalled();
  });
});

// ── FIX 1: footage-readiness gate on the brand-facing actions ────────────────
// A post kicked back to editing via NEEDS_CHANGES keeps status PENDING_APPROVAL
// but flips to creativePhase EDITING / editorState reset. It must be UNAPPROVABLE
// and UN-SENDABLE until the editor re-finishes it — otherwise a VA schedules the
// stale/rejected cut mid-revision.
describe("brand-decision — FIX 1 footage-readiness gate (stale cut can't be approved/sent)", () => {
  it("APPROVED on a post kicked back to EDITING → 409 not-ready, NEVER dispatches or stamps", async () => {
    mockPrisma.scheduledPost.findFirst.mockResolvedValue(
      heldPost({ creativePhase: "EDITING", editorState: "NOT_STARTED" }),
    );

    const res = await call(POST_ID, { action: "APPROVED" });

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/not ready for brand approval/i);
    // The invariant the bug violated: the stale cut is never scheduled or stamped.
    expect(mockHandleApprovalDecision).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.findUnique).not.toHaveBeenCalled();
  });

  it("SENT on a post kicked back to EDITING → 409 not-ready, NO vaSentToBrandAt stamp", async () => {
    mockPrisma.scheduledPost.findFirst.mockResolvedValue(
      heldPost({ creativePhase: "EDITING", editorState: "NOT_STARTED" }),
    );

    const res = await call(POST_ID, { action: "SENT" });

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/not ready for brand approval/i);
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("mid-edit (FEEDBACK but editorState IN_PROGRESS) is NOT brand-ready → APPROVED 409", async () => {
    mockPrisma.scheduledPost.findFirst.mockResolvedValue(
      heldPost({ creativePhase: "FEEDBACK", editorState: "IN_PROGRESS" }),
    );

    const res = await call(POST_ID, { action: "APPROVED" });

    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/not ready for brand approval/i);
    expect(mockHandleApprovalDecision).not.toHaveBeenCalled();
  });

  it("full cycle: NEEDS_CHANGES kicks the cut to EDITING (leaves the queue), then APPROVED on it is refused", async () => {
    // 1) Send back for changes from a brand-ready (FEEDBACK/DONE) post.
    const res1 = await call(POST_ID, { action: "NEEDS_CHANGES", note: "re-cut the intro" });
    expect(res1.status).toBe(200);

    // The revision patch flips creativePhase → EDITING (+ resets editorState):
    // that is precisely what makes it drop out of getVaApprovalQueue.
    const patch = updateManyCallWith("creativePhase");
    expect(patch.data).toMatchObject({
      creativePhase: "EDITING",
      editorState: "NOT_STARTED",
    });
    expect(mockHandleApprovalDecision).not.toHaveBeenCalled();

    // 2) The DB now reflects the kicked-back state. A VA who still had the row on
    //    screen tries to approve the stale cut → must be refused (409), never
    //    scheduled. This is the exact scenario FIX 1 closes.
    vi.clearAllMocks();
    mockRequireVa.mockResolvedValue(vaOk(["cA", "cB"]));
    mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 19, retryAfterSec: 0 });
    mockPrisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.scheduledPost.findFirst.mockResolvedValue(
      heldPost({ creativePhase: "EDITING", editorState: "NOT_STARTED" }),
    );

    const res2 = await call(POST_ID, { action: "APPROVED" });

    expect(res2.status).toBe(409);
    expect((await res2.json()).error).toMatch(/not ready for brand approval/i);
    expect(mockHandleApprovalDecision).not.toHaveBeenCalled();
    expect(mockPrisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});
