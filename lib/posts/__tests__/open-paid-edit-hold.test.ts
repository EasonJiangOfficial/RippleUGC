/**
 * lib/posts/__tests__/open-paid-edit-hold.test.ts — REASON 3 OF THE EDITOR
 * HOLD: A PAID RIPPLE-POOL EDIT IS OUT AND NOTHING IS BACK YET.
 *
 * editing-assignment-14 (BLOCKER), verbatim: *"A planner row sent to the Ripple
 * pool is not held at publish: the raw clips publish while the paid pool job is
 * claimed."* The /editing send panel raises the pool request through
 * `PATCH /api/posts/[id]` HAND_OFF `ripple:pool`; that arm creates the
 * EditRequest with `autoEdit: false` and DELIBERATELY leaves the row at
 * `creativePhase: FILMING`. Both existing holds were therefore inert —
 * `evaluateEditGates` only governs `autoEdit: true`, and `editorHoldReason`
 * only fired on EDITING or an unaccepted cut — so the creator's RAW clips went
 * to their real accounts while a pool editor was cutting the job they had
 * already paid 4 credits for.
 *
 * THE INVARIANT: a post whose PAID edit is outstanding is HELD at publish, is
 * TOLD about it, and still has a way out.
 *
 * ⚠️ THIS FILE IS THE MAIN-SUITE REGRESSION. The QA hunter
 * (`__tests__/qa/editing-assignment/pool-request-publish-hold.test.ts`) proves
 * the same fact, but `__tests__/qa/**` is EXCLUDED from `vitest.config.ts` and
 * runs only under `vitest.qa.config.ts`, so it would not catch a re-regression
 * on `main`. The regression test lives beside the code.
 *
 * SIMULATION CAVEAT: `OPEN_PAID_EDIT_REQUEST_WHERE` is a Prisma `where`
 * fragment. Its semantics are interpreted IN MEMORY here (an `EXISTS` /
 * `NOT EXISTS` over the relation), exactly as `edit-gates.test.ts` does for its
 * own pair — what is proven is that the fragment EXPRESSES the same rule as the
 * predicate, not that Prisma compiles it to the SQL we expect.
 */
import { describe, it, expect } from "vitest";
import {
  EDITOR_HOLD_OPEN_REQUEST_EXPLANATION,
  EDITOR_HOLD_OPEN_REQUEST_LABEL,
  EDITOR_HOLD_OPEN_REQUEST_REASON,
  EDITOR_HOLD_OPEN_REQUEST_TITLE,
  EDIT_HOLD_REQUEST_SELECT,
  EDIT_REQUEST_OPEN_STATUSES,
  NO_OPEN_PAID_EDIT_REQUEST_WHERE,
  OPEN_PAID_EDIT_REQUEST_WHERE,
  editorHoldReason,
  hasOpenPaidEditRequest,
  type EditorHoldRow,
} from "@/lib/posts/editor-hold";
import { evaluateEditGates } from "@/lib/posts/edit-gates";

/** The reported blocker row, exactly as the lane recorded it. */
function poolRow(over: Partial<EditorHoldRow> = {}): EditorHoldRow {
  return {
    creativePhase: "FILMING",
    videoId: "raw",
    editedVideoId: null,
    plannedEditRequests: [{ status: "CLAIMED" }],
    ...over,
  };
}

const ALL_STATUSES = ["AVAILABLE", "CLAIMED", "DELIVERED", "CANCELLED"] as const;

// ═══════════════════════════════════════════════════════════════════════════
// THE PREDICATE — which statuses hold, and what "no relation" means
// ═══════════════════════════════════════════════════════════════════════════

describe("reason 3 holds exactly the open window, AVAILABLE..CLAIMED", () => {
  it("AVAILABLE and CLAIMED hold; DELIVERED and CANCELLED do not", () => {
    // DELIVERED hands over to reason 2 IN THE SAME TRANSACTION that flips the
    // status (`attachDeliveredCutInTx` writes `editedVideoId` alongside it), so
    // there is no window between the two holds. CANCELLED refunded the credits,
    // so nothing is outstanding — that is the anti-stranding half.
    for (const status of ALL_STATUSES) {
      const open = status === "AVAILABLE" || status === "CLAIMED";
      expect(
        hasOpenPaidEditRequest({ plannedEditRequests: [{ status }] }),
        `status ${status}`,
      ).toBe(open);
    }
  });

  it("an ABSENT, null or empty relation is the same answer as 'there are none'", () => {
    // Failing open here is deliberate and is what makes the field safe to add
    // to a shared row type: every caller that does not select the relation
    // (lib/review-link/gate.ts, RawClipsArea, use-awaiting-editor) keeps exactly
    // today's behaviour. The ONE caller where a wrong answer publishes raw clips
    // — worker/index.ts — both selects it AND re-asserts it inside the publish
    // claim's own WHERE, which is pinned by
    // worker/__tests__/open-edit-request-hold.source.test.ts.
    expect(hasOpenPaidEditRequest({})).toBe(false);
    expect(hasOpenPaidEditRequest({ plannedEditRequests: null })).toBe(false);
    expect(hasOpenPaidEditRequest({ plannedEditRequests: [] })).toBe(false);
    expect(hasOpenPaidEditRequest({ plannedEditRequests: [{}] })).toBe(false);
    expect(
      hasOpenPaidEditRequest({ plannedEditRequests: [{ status: null }] }),
    ).toBe(false);
  });

  it("one open request among several terminal ones still holds", () => {
    // A creator who cancelled twice and re-sent has three rows; the live one
    // governs, exactly as `firstUnmetGate` treats a live auto-edit request.
    expect(
      hasOpenPaidEditRequest({
        plannedEditRequests: [
          { status: "CANCELLED" },
          { status: "DELIVERED" },
          { status: "AVAILABLE" },
        ],
      }),
    ).toBe(true);
  });

  it("an UNRECOGNISED status does not hold — and the partition guard below is what makes that safe", () => {
    // The allowlist fails OPEN, so a fifth `EditRequest.status` added later
    // would publish rather than hold. That is caught by the partition test, not
    // by hoping someone reads this comment.
    expect(
      hasOpenPaidEditRequest({ plannedEditRequests: [{ status: "PAUSED" }] }),
    ).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE REPORTED BLOCKER
// ═══════════════════════════════════════════════════════════════════════════

describe("editing-assignment-14 — the exact row that published raw clips", () => {
  it("is now held, with reason 3's sentence", () => {
    expect(editorHoldReason(poolRow())).toBe(EDITOR_HOLD_OPEN_REQUEST_REASON);
  });

  it("is held by the HOLD, not by a quiet widening of the auto-edit gates", () => {
    // If this ever starts returning `applies: true`, `LIVE_AUTO_EDIT_REQUEST`
    // has been widened after all — which takes every pool post out of
    // `recoverOverdueScheduledPosts` PERMANENTLY (NOT_EDIT_GATED_WHERE,
    // lib/posts/recover-scheduled.ts:415) and strands it on a manual reschedule.
    const verdict = evaluateEditGates(
      { status: "SCHEDULED", videoId: "raw", reviewDecidedVideoId: null },
      [{ autoEdit: false, status: "CLAIMED" }],
    );
    expect(verdict.applies).toBe(false);
    expect(verdict.mayPublish).toBe(true);
  });

  it("the sentence is the EXPORTED constant — no surface may re-word a hold", () => {
    // The worker logs it verbatim to PostLog; a copy edited at one surface and
    // not the others is how a creator concludes the system is confused.
    const held = editorHoldReason(poolRow());
    expect(held).toBe(EDITOR_HOLD_OPEN_REQUEST_REASON);
    expect(held).toContain("Ripple editors");
    // ⚠️ It must NOT tell a CLAIMED creator to cancel: `cancelEditRequestByCreator`
    // is AVAILABLE-only, so that would point them at a button that is not there.
    expect(held?.toLowerCase()).not.toContain("cancel");
    expect(EDITOR_HOLD_OPEN_REQUEST_EXPLANATION.toLowerCase()).not.toContain(
      "cancel",
    );
    // The explanation carries no "Held:" prefix — the notifier adds none and the
    // worker adds its own.
    expect(EDITOR_HOLD_OPEN_REQUEST_EXPLANATION.startsWith("Held:")).toBe(false);
    expect(EDITOR_HOLD_OPEN_REQUEST_REASON.startsWith("Held:")).toBe(true);
    // The title is a literal, not `label.toLowerCase()` — that would print
    // "waiting on ripple editors" and lower-case the brand name.
    expect(EDITOR_HOLD_OPEN_REQUEST_TITLE).toContain("Ripple");
    expect(EDITOR_HOLD_OPEN_REQUEST_LABEL).toContain("Ripple");
  });

  it("releases the moment the request leaves the open window", () => {
    for (const status of ["DELIVERED", "CANCELLED"] as const) {
      expect(
        editorHoldReason(poolRow({ plannedEditRequests: [{ status }] })),
      ).toBeNull();
    }
    expect(editorHoldReason(poolRow({ plannedEditRequests: [] }))).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ORDERING, AND THE HAND-OVER WITH NO GAP
// ═══════════════════════════════════════════════════════════════════════════

describe("reason 3 is LAST — reasons 1 and 2 are later phases of the same trip", () => {
  it("an EDITING row with an open request gets reason 1's sentence", () => {
    const held = editorHoldReason(poolRow({ creativePhase: "EDITING" }));
    expect(held).toContain("with your editor");
    expect(held).not.toBe(EDITOR_HOLD_OPEN_REQUEST_REASON);
  });

  it("an unaccepted-cut row gets reason 2's sentence", () => {
    const held = editorHoldReason(
      poolRow({ creativePhase: "FEEDBACK", editedVideoId: "cut" }),
    );
    expect(held).toContain("Use this video");
    expect(held).not.toBe(EDITOR_HOLD_OPEN_REQUEST_REASON);
  });

  it("hands over to reason 2 with NO gap when the pool editor delivers", () => {
    // `attachDeliveredCutInTx` writes `editedVideoId`, `creativePhase: FEEDBACK`
    // and the DELIVERED status inside ONE transaction (lib/editor/requests.ts),
    // so the instant reason 3 stops, reason 2 starts. This is the row a
    // millisecond after that commit: `videoId` is still the raw clips.
    const delivered = poolRow({
      creativePhase: "FEEDBACK",
      videoId: "raw",
      editedVideoId: "cut",
      plannedEditRequests: [{ status: "DELIVERED" }],
    });
    expect(hasOpenPaidEditRequest(delivered)).toBe(false);
    expect(editorHoldReason(delivered)).toContain("Use this video");
  });

  it("publishes once the creator chooses the cut — the way out is unchanged", () => {
    const chosen = poolRow({
      creativePhase: "FEEDBACK",
      videoId: "cut",
      editedVideoId: "cut",
      plannedEditRequests: [{ status: "DELIVERED" }],
    });
    expect(editorHoldReason(chosen)).toBeNull();
  });

  it("an ordinary post with no editing request at all is untouched", () => {
    // The whole change has to be a no-op for every row in production today.
    expect(
      editorHoldReason({
        creativePhase: "FILMING",
        videoId: "raw",
        editedVideoId: null,
      }),
    ).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// PARTITION GUARD — what turns "someone added a fifth status" into a red suite
// ═══════════════════════════════════════════════════════════════════════════

describe("the open-status allowlist partitions EditRequest.status", () => {
  it("OPEN ∪ {DELIVERED, CANCELLED} is exactly EDIT_REQUEST_STATUS, and the two sets are disjoint", async () => {
    // The allowlist FAILS OPEN on an unknown status (see above), so a fifth
    // status added to the lifecycle would silently publish a paid post. This is
    // the guard that makes the restated literals safe — the same
    // guarded-duplication pattern lib/posts/edit-gates.ts:136-138 uses, and the
    // heavy module (Prisma client, credit ledger) is imported dynamically here
    // exactly as `edit-gates.test.ts` does it.
    const { EDIT_REQUEST_STATUS } = await import("@/lib/editor/requests");
    const all = Object.values(EDIT_REQUEST_STATUS).sort();
    const open = [...EDIT_REQUEST_OPEN_STATUSES];
    const closed = ["DELIVERED", "CANCELLED"];
    expect([...open, ...closed].sort()).toEqual(all);
    expect(open.filter((s) => closed.includes(s))).toEqual([]);
    expect(open).toEqual([
      EDIT_REQUEST_STATUS.AVAILABLE,
      EDIT_REQUEST_STATUS.CLAIMED,
    ]);
  });

  it("is frozen, and so is the select it publishes", () => {
    expect(Object.isFrozen(EDIT_REQUEST_OPEN_STATUSES)).toBe(true);
    expect(Object.isFrozen(EDIT_HOLD_REQUEST_SELECT)).toBe(true);
    // The columns reason 3 reads. A projection that forgets `status` reads as
    // `undefined` and silently publishes.
    expect(EDIT_HOLD_REQUEST_SELECT).toEqual({ status: true });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// MIRROR GUARD — the SQL fragment and the JS predicate describe ONE set
// ═══════════════════════════════════════════════════════════════════════════

/** Every request shape the schema admits, plus the two degenerate ones. */
const ALL_REQUEST_SHAPES: Array<{ status?: string | null }> = [
  ...ALL_STATUSES.map((status) => ({ status })),
  { status: "PAUSED" },
  { status: null },
  {},
];

/** Power set of a bounded sample of request combinations, plus the empty row. */
const REQUEST_SETS: Array<Array<{ status?: string | null }>> = [
  [],
  ...ALL_REQUEST_SHAPES.map((r) => [r]),
  ...ALL_REQUEST_SHAPES.flatMap((a) => ALL_REQUEST_SHAPES.map((b) => [a, b])),
];

type RelationPredicate = { status: { in: readonly string[] } };

const somePred = (
  OPEN_PAID_EDIT_REQUEST_WHERE as unknown as {
    plannedEditRequests: { some: RelationPredicate };
  }
).plannedEditRequests.some;
const nonePred = (
  NO_OPEN_PAID_EDIT_REQUEST_WHERE as unknown as {
    plannedEditRequests: { none: RelationPredicate };
  }
).plannedEditRequests.none;

/** Interpret one Prisma relation predicate against one request row, in memory. */
function requestMatches(
  pred: RelationPredicate,
  row: { status?: string | null },
): boolean {
  return typeof row.status === "string" && pred.status.in.includes(row.status);
}

describe("OPEN_PAID_EDIT_REQUEST_WHERE mirrors the predicate", () => {
  it("guards the guard — the matrix is big enough to contain both answers", () => {
    const answers = REQUEST_SETS.map((rs) =>
      hasOpenPaidEditRequest({ plannedEditRequests: rs }),
    );
    expect(answers).toContain(true);
    expect(answers).toContain(false);
    expect(REQUEST_SETS.length).toBeGreaterThan(40);
  });

  it("the `some` fragment matches EXACTLY the rows the predicate holds", () => {
    // This is the drift that matters. The sweep that TELLS creators selects on
    // the `some` form; the worker's publish claim re-asserts the `none` form.
    // If either were narrower than the JS predicate, the worker would refuse a
    // row nobody was told about — a silent disappearance.
    for (const requests of REQUEST_SETS) {
      const heldBySql = requests.some((r) => requestMatches(somePred, r));
      const heldByJs = hasOpenPaidEditRequest({ plannedEditRequests: requests });
      expect(heldBySql).toBe(heldByJs);
    }
  });

  it("the `none` fragment is the exact inverse of the `some` fragment", () => {
    expect(nonePred).toEqual(somePred);
    for (const requests of REQUEST_SETS) {
      const sqlSome = requests.some((r) => requestMatches(somePred, r));
      const sqlNone = !requests.some((r) => requestMatches(nonePred, r));
      expect(sqlSome).toBe(!sqlNone);
    }
  });

  it("both fragments are frozen and key on the relation the schema indexes", () => {
    // `EditRequest` carries `@@index([scheduledPostId])`, which is what makes
    // the NOT EXISTS cheap enough to sit inside the publish claim's own WHERE.
    expect(Object.keys(OPEN_PAID_EDIT_REQUEST_WHERE)).toEqual([
      "plannedEditRequests",
    ]);
    expect(Object.keys(NO_OPEN_PAID_EDIT_REQUEST_WHERE)).toEqual([
      "plannedEditRequests",
    ]);
    expect(Object.isFrozen(OPEN_PAID_EDIT_REQUEST_WHERE)).toBe(true);
    expect(Object.isFrozen(NO_OPEN_PAID_EDIT_REQUEST_WHERE)).toBe(true);
  });
});
