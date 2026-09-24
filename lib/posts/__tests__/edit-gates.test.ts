/**
 * lib/posts/__tests__/edit-gates.test.ts — THE PROOF THAT A GATED POST CANNOT
 * PUBLISH.
 *
 * The pure half. Everything here is a total function over plain objects, so the
 * matrix below is the actual decision table the worker and both sweeps act on,
 * not a paraphrase of it.
 *
 * WHAT THIS FILE IS RESPONSIBLE FOR PINNING:
 *   1. Each of the three gates BLOCKS ON ITS OWN. A post that has cleared two
 *      of them still cannot publish.
 *   2. The gates are evaluated in the order the creator can act on, so the
 *      message names the step they can actually do something about.
 *   3. `mayPublish` is the ONLY affirmative, and it is false in every blocked
 *      state AND in the cleared-but-stale state.
 *   4. The Prisma sweep fragment and the JS predicate agree about WHICH ROWS are
 *      governed — the drift that would let a sweep re-enqueue a post the worker
 *      would refuse (or, far worse, the reverse).
 *   5. The status literals restated in the module still match the real
 *      `EDIT_REQUEST_STATUS`.
 *
 * SIMULATION CAVEAT: `NOT_EDIT_GATED_WHERE` is a Prisma `where` fragment. This
 * file interprets its semantics IN MEMORY (a `NOT EXISTS` / `EXISTS` over the
 * relation) rather than running it against Postgres, so what is proven is that
 * the fragment EXPRESSES the same rule as the predicate — not that Prisma
 * compiles it to the SQL we expect. That second half would need an integration
 * database.
 */
import { describe, it, expect } from "vitest";
// The windows the scheduling notice is DERIVED from — imported here so the
// copy assertions below cannot restate a number and drift from it, which is
// exactly the defect that made this block need inverting.
import {
  EDIT_REQUEST_CLAIM_WINDOW_MS,
  EDIT_REQUEST_DELIVERY_WINDOW_MS,
  EDIT_TURNAROUND_WORST_CASE_HOURS,
} from "@/lib/editor/windows";
import {
  AUTO_EDIT_SCHEDULE_NOTICE,
  EDIT_GATE,
  EDIT_GATED_WHERE,
  EDIT_GATE_EXPLANATION,
  EDIT_GATE_LABEL,
  EDIT_GATE_ORDER,
  EDIT_GATE_POST_SELECT,
  EDIT_GATE_REQUEST_SELECT,
  EDIT_GATE_RESCHEDULE_EXPLANATION,
  EDIT_GATE_STALE_GRACE_MS,
  NOT_EDIT_GATED_WHERE,
  editGateSurface,
  evaluateEditGates,
  firstUnmetGate,
  isLiveAutoEditRequest,
  type EditGateId,
  type EditGatePostInput,
  type EditGateRequestInput,
} from "@/lib/posts/edit-gates";

const NOW = new Date("2026-08-10T09:00:00.000Z").getTime();
const VIDEO = "vid_the_edited_cut";
const OTHER_VIDEO = "vid_a_different_cut";

/** A post whose scheduled moment is already behind us — the case that matters. */
function overduePost(over: Partial<EditGatePostInput> = {}): EditGatePostInput {
  return {
    status: "SCHEDULED",
    videoId: VIDEO,
    scheduledAt: new Date(NOW - 60 * 60 * 1000),
    reviewDecidedVideoId: null,
    ...over,
  };
}

const req = (
  status: string,
  autoEdit = true,
): EditGateRequestInput => ({ autoEdit, status });

const evalAt = (
  post: EditGatePostInput,
  requests: ReadonlyArray<EditGateRequestInput>,
) => evaluateEditGates(post, requests, { now: NOW });

// ═══════════════════════════════════════════════════════════════════════════
// WHO IS GOVERNED AT ALL
// ═══════════════════════════════════════════════════════════════════════════

describe("scope — only an auto-edit post is gated", () => {
  it("a post with NO editing request at all is untouched (every row in production today)", () => {
    // The whole feature has to be a no-op for the existing product. If this
    // ever fails, the gates have started holding ordinary posts.
    const v = evalAt(overduePost(), []);
    expect(v.applies).toBe(false);
    expect(v.mayPublish).toBe(true);
    expect(v.blocking).toBeNull();
    expect(v.needsReschedule).toBe(false);
  });

  it("a post with a NON-auto-edit request is untouched — a human edit is not an auto edit", () => {
    // A creator who sent material to a human editor and did NOT tick the box
    // asked for none of this.
    const v = evalAt(overduePost({ videoId: null }), [req("AVAILABLE", false)]);
    expect(v.applies).toBe(false);
    expect(v.mayPublish).toBe(true);
  });

  it("a CANCELLED auto-edit request releases the post — THE ANTI-STRANDING RULE", () => {
    // Both Q14 timeouts and a creator withdrawal land on CANCELLED with the
    // credits refunded. At that moment no edit is coming, and holding a post
    // forever on a refunded request would be the stranding bug this design
    // exists to avoid. The Q14 timers therefore bound every hold.
    const v = evalAt(overduePost({ videoId: null }), [req("CANCELLED")]);
    expect(v.applies).toBe(false);
    expect(v.mayPublish).toBe(true);
  });

  it("one CANCELLED and one live request still gates — the live one governs", () => {
    const v = evalAt(overduePost({ videoId: null }), [
      req("CANCELLED"),
      req("CLAIMED"),
    ]);
    expect(v.applies).toBe(true);
    expect(v.mayPublish).toBe(false);
  });

  it("isLiveAutoEditRequest is the single definition of 'governs'", () => {
    expect(isLiveAutoEditRequest({ autoEdit: true, status: "AVAILABLE" })).toBe(true);
    expect(isLiveAutoEditRequest({ autoEdit: true, status: "CLAIMED" })).toBe(true);
    expect(isLiveAutoEditRequest({ autoEdit: true, status: "DELIVERED" })).toBe(true);
    expect(isLiveAutoEditRequest({ autoEdit: true, status: "CANCELLED" })).toBe(false);
    expect(isLiveAutoEditRequest({ autoEdit: false, status: "DELIVERED" })).toBe(false);
    expect(isLiveAutoEditRequest({ status: "DELIVERED" })).toBe(false);
    expect(isLiveAutoEditRequest({ autoEdit: null, status: "CLAIMED" })).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// EACH GATE BLOCKS ON ITS OWN — the core safety claim
// ═══════════════════════════════════════════════════════════════════════════

describe("G1 EDIT_DELIVERED — the editor has not handed the cut back", () => {
  for (const status of ["AVAILABLE", "CLAIMED"]) {
    it(`a ${status} auto-edit request blocks publish even with a video attached AND an approval on file`, () => {
      // Two of three gates satisfied. This is the "creator uploaded their own
      // file while the editing request was still in flight" shape — the reason
      // G1 and G2 cannot be collapsed into one condition.
      const v = evalAt(
        overduePost({ reviewDecidedVideoId: VIDEO }),
        [req(status)],
      );
      expect(v.applies).toBe(true);
      expect(v.blocking).toBe(EDIT_GATE.EDIT_DELIVERED);
      expect(v.mayPublish).toBe(false);
      expect(v.needsReschedule).toBe(false);
    });
  }

  it("ANY delivered live request clears G1 — a second in-flight re-cut cannot hold an approved post hostage", () => {
    // The published bytes are whatever is ON THE ROW, and G3 proves a human
    // decided on that cut. Requiring ALL requests to be delivered would let one
    // speculative extra request strand a finished post.
    const v = evalAt(overduePost({ reviewDecidedVideoId: VIDEO }), [
      req("DELIVERED"),
      req("CLAIMED"),
    ]);
    expect(v.blocking).toBeNull();
  });

  it("an unrecognised request status is NOT treated as delivered", () => {
    // Totality in the safe direction: garbage in the column can only make the
    // answer more conservative.
    const v = evalAt(overduePost({ reviewDecidedVideoId: VIDEO }), [
      req("SOMETHING_NEW"),
    ]);
    expect(v.blocking).toBe(EDIT_GATE.EDIT_DELIVERED);
    expect(v.mayPublish).toBe(false);
  });
});

describe("G2 EDIT_ATTACHED — the delivered cut is not on the row", () => {
  it("DELIVERED but videoId null blocks publish", () => {
    // `addDeliveredEditToPlanner` only runs when the creator presses "Add to
    // Post Planner". A delivered cut can sit unattached indefinitely — which is
    // the other direction in which G1 and G2 fail to collapse.
    const v = evalAt(overduePost({ videoId: null }), [req("DELIVERED")]);
    expect(v.blocking).toBe(EDIT_GATE.EDIT_ATTACHED);
    expect(v.mayPublish).toBe(false);
  });

  it("an empty-string videoId does not count as attached", () => {
    const v = evalAt(overduePost({ videoId: "" }), [req("DELIVERED")]);
    // "" is falsy but not null; the gate reads it as attached-with-a-blank-id,
    // which then cannot match any approval anchor. Either way it MUST NOT
    // publish, and that is the property under test.
    expect(v.mayPublish).toBe(false);
  });
});

describe("G3 BRAND_APPROVAL — the existing approval path, not a new one", () => {
  it("a PENDING_APPROVAL post blocks, and the gate NAMES review rather than editing", () => {
    // The worker already refuses to publish this row. Naming it as G3 is what
    // lets the creator be told which of the three waits they are in.
    const v = evalAt(
      overduePost({ status: "PENDING_APPROVAL" }),
      [req("DELIVERED")],
    );
    expect(v.blocking).toBe(EDIT_GATE.BRAND_APPROVAL);
    expect(v.mayPublish).toBe(false);
  });

  it("an approval anchored to a DIFFERENT cut blocks — the swap-after-approval hazard", () => {
    // `addDeliveredEditToPlanner` writes `videoId` with a bare `updateMany`, so
    // it bypasses the PATCH route's supersede re-hold entirely. Enforcing the
    // anchor here covers every attach path instead of one.
    const v = evalAt(
      overduePost({ reviewDecidedVideoId: OTHER_VIDEO }),
      [req("DELIVERED")],
    );
    expect(v.blocking).toBe(EDIT_GATE.BRAND_APPROVAL);
    expect(v.mayPublish).toBe(false);
  });

  it("an approval anchored to the ATTACHED cut clears G3", () => {
    const v = evalAt(
      overduePost({ reviewDecidedVideoId: VIDEO }),
      [req("DELIVERED")],
    );
    expect(v.blocking).toBeNull();
  });

  it("a post NOBODY ever reviewed is not blocked by G3 — and that is deliberate", () => {
    // ⚠️ DO NOT "FIX" THIS INTO A UNIVERSAL APPROVAL REQUIREMENT.
    // `applyReviewLinkDecision` refuses to act on any post that is not
    // PENDING_APPROVAL, so a SCHEDULED post that was never routed through the
    // approval gate has NO door an approval could arrive through. Requiring one
    // would park the post forever, which is the same stranding class the design
    // rejects a new PostStatus for. Same reasoning, and the same anchor rule, as
    // the PATCH route's "GATED ON THE ANCHOR, NOT ON 'THE VIDEO CHANGED'".
    const v = evalAt(
      overduePost({ reviewDecidedVideoId: null }),
      [req("DELIVERED")],
    );
    expect(v.blocking).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ORDER
// ═══════════════════════════════════════════════════════════════════════════

describe("the creator is told the EARLIEST unmet step", () => {
  it("all three unmet reports EDIT_DELIVERED, not BRAND_APPROVAL", () => {
    // Telling someone "waiting for approval" when the edit has not been
    // delivered sends them to chase the wrong person.
    const v = evalAt(
      overduePost({ videoId: null, status: "PENDING_APPROVAL" }),
      [req("AVAILABLE")],
    );
    expect(v.blocking).toBe(EDIT_GATE.EDIT_DELIVERED);
  });

  it("delivered-but-unattached-and-unapproved reports EDIT_ATTACHED", () => {
    const v = evalAt(
      overduePost({ videoId: null, status: "PENDING_APPROVAL" }),
      [req("DELIVERED")],
    );
    expect(v.blocking).toBe(EDIT_GATE.EDIT_ATTACHED);
  });

  it("firstUnmetGate is the SAME answer the verdict carries", () => {
    // The creator surface calls this directly; a second derivation is how a UI
    // starts telling a different story from the pipeline.
    const post = overduePost({ videoId: null });
    const requests = [req("DELIVERED")];
    expect(firstUnmetGate(post, requests)).toBe(
      evalAt(post, requests).blocking,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// "ONCE BOTH GATES CLEAR THE USER SHOULD BE ASKED TO RESCHEDULE POST"
// ═══════════════════════════════════════════════════════════════════════════

describe("cleared gates do NOT resurrect a stale schedule", () => {
  const cleared = () => [req("DELIVERED")];

  it("cleared but an hour past the time → needsReschedule, and STILL cannot publish", () => {
    // Owner: posting a "9am" video at 4pm is its own harm. The moment has
    // passed, so the decision goes back to the creator.
    const v = evalAt(overduePost({ reviewDecidedVideoId: VIDEO }), cleared());
    expect(v.applies).toBe(true);
    expect(v.blocking).toBeNull();
    expect(v.needsReschedule).toBe(true);
    expect(v.mayPublish).toBe(false);
  });

  it("cleared and firing ON TIME publishes normally", () => {
    // The gates must not turn an ordinary, punctual auto-edit post into a
    // reschedule prompt.
    const v = evalAt(
      overduePost({
        reviewDecidedVideoId: VIDEO,
        scheduledAt: new Date(NOW),
      }),
      cleared(),
    );
    expect(v.mayPublish).toBe(true);
    expect(v.needsReschedule).toBe(false);
  });

  it("the stale boundary is EDIT_GATE_STALE_GRACE_MS, exclusive", () => {
    const at = (deltaMs: number) =>
      evalAt(
        overduePost({
          reviewDecidedVideoId: VIDEO,
          scheduledAt: new Date(NOW - deltaMs),
        }),
        cleared(),
      );
    // Exactly at the grace window: still on time.
    expect(at(EDIT_GATE_STALE_GRACE_MS).needsReschedule).toBe(false);
    expect(at(EDIT_GATE_STALE_GRACE_MS).mayPublish).toBe(true);
    // One millisecond beyond: stale.
    expect(at(EDIT_GATE_STALE_GRACE_MS + 1).needsReschedule).toBe(true);
    expect(at(EDIT_GATE_STALE_GRACE_MS + 1).mayPublish).toBe(false);
  });

  it("a BLOCKED post is never also reported as needing a reschedule", () => {
    // The two states are mutually exclusive and the surfaces render different
    // things for each; reporting both would show a "pick a new time" prompt on
    // a post that cannot go out at ANY time yet.
    const v = evalAt(overduePost({ videoId: null }), [req("CLAIMED")]);
    expect(v.blocking).not.toBeNull();
    expect(v.needsReschedule).toBe(false);
  });

  it("an unreadable scheduledAt is never called stale", () => {
    // The reschedule prompt asserts that a specific moment passed. Without a
    // readable moment we cannot make that assertion.
    for (const bad of [null, undefined, "not-a-date"]) {
      const v = evalAt(
        overduePost({ reviewDecidedVideoId: VIDEO, scheduledAt: bad }),
        cleared(),
      );
      expect(v.needsReschedule).toBe(false);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE PRISMA MIRROR — the fragment and the predicate describe ONE set
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Interpret the relation predicate the exported fragments carry, IN MEMORY.
 *
 * Read OUT OF the exported constant rather than restated, so a change to the
 * fragment changes what this checks instead of quietly diverging from it.
 */
type RelationPredicate = { autoEdit?: boolean; status?: { not?: string } };

function requestMatches(
  pred: RelationPredicate,
  row: EditGateRequestInput,
): boolean {
  if (pred.autoEdit !== undefined && row.autoEdit !== pred.autoEdit) return false;
  if (pred.status?.not !== undefined && row.status === pred.status.not) {
    return false;
  }
  return true;
}

const nonePred = (
  NOT_EDIT_GATED_WHERE as unknown as {
    plannedEditRequests: { none: RelationPredicate };
  }
).plannedEditRequests.none;
const somePred = (
  EDIT_GATED_WHERE as unknown as {
    OR: [{ plannedEditRequests: { some: RelationPredicate } }, { batchEditRequest: { is: RelationPredicate } }];
  }
).OR[0].plannedEditRequests.some;
const batchNonePred = (NOT_EDIT_GATED_WHERE as unknown as {
  batchEditRequest: { isNot: RelationPredicate };
}).batchEditRequest.isNot;
const batchSomePred = (EDIT_GATED_WHERE as unknown as {
  OR: [{ plannedEditRequests: { some: RelationPredicate } }, { batchEditRequest: { is: RelationPredicate } }];
}).OR[1].batchEditRequest.is;

/** Every request shape the schema admits — DERIVED, not a hand-picked sample. */
const ALL_REQUEST_SHAPES: EditGateRequestInput[] = [true, false].flatMap((autoEdit) =>
  ["AVAILABLE", "CLAIMED", "DELIVERED", "CANCELLED"].map((status) => ({
    autoEdit,
    status,
  })),
);

/** Power set of a bounded sample of request combinations, plus the empty row. */
const REQUEST_SETS: EditGateRequestInput[][] = [
  [],
  ...ALL_REQUEST_SHAPES.map((r) => [r]),
  ...ALL_REQUEST_SHAPES.flatMap((a) => ALL_REQUEST_SHAPES.map((b) => [a, b])),
];

describe("NOT_EDIT_GATED_WHERE mirrors the predicate", () => {
  it("guards the guard — the matrix is big enough to contain both answers", () => {
    const applies = REQUEST_SETS.map((rs) => evalAt(overduePost(), rs).applies);
    expect(applies).toContain(true);
    expect(applies).toContain(false);
    expect(REQUEST_SETS.length).toBeGreaterThan(60);
  });

  it("the `none` fragment matches EXACTLY the rows the predicate leaves ungoverned", () => {
    // This is the drift that matters: if the sweep's exclusion were narrower
    // than the predicate, the sweep would re-enqueue a post the worker refuses
    // — an endless queue loop. If it were WIDER, an ordinary post would stop
    // being recovered.
    for (const requests of REQUEST_SETS) {
      const excludedBySql = !requests.some((r) => requestMatches(nonePred, r));
      const ungovernedByJs = !evalAt(overduePost(), requests).applies;
      expect(excludedBySql).toBe(ungovernedByJs);
    }
  });

  it("the `some` fragment is the exact inverse of the `none` fragment", () => {
    // The sweep that HOLDS rows and the sweep that TELLS creators about held
    // rows must describe the same set, or a held post goes unannounced.
    expect(somePred).toEqual(nonePred);
    expect(batchSomePred).toEqual(batchNonePred);
    expect(batchSomePred).toEqual(somePred);
    for (const requests of REQUEST_SETS) {
      const sqlSome = requests.some((r) => requestMatches(somePred, r));
      const sqlNone = !requests.some((r) => requestMatches(nonePred, r));
      expect(sqlSome).toBe(!sqlNone);
    }
  });

  it("the batch relation has the same live, delivered and cancelled verdicts", () => {
    for (const request of ALL_REQUEST_SHAPES) {
      const heldByJs = isLiveAutoEditRequest(request);
      expect(requestMatches(batchSomePred, request)).toBe(heldByJs);
      expect(!requestMatches(batchNonePred, request)).toBe(!heldByJs);
    }
    // A post with no batch relation satisfies isNot and not is, like SQL.
    expect(batchSomePred).toEqual(batchNonePred);
  });

  it("the fragments key on the relation the schema actually indexes", () => {
    // `EditRequest` carries `@@index([scheduledPostId])`, which is what makes
    // the NOT EXISTS cheap enough to sit in a hot sweep query with no migration.
    expect(Object.keys(NOT_EDIT_GATED_WHERE)).toEqual(["plannedEditRequests", "batchEditRequest"]);
    expect(Object.keys(EDIT_GATED_WHERE)).toEqual(["OR"]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// DRIFT GUARDS
// ═══════════════════════════════════════════════════════════════════════════

describe("the restated literals still match their sources", () => {
  it("DELIVERED and CANCELLED are byte-equal to EDIT_REQUEST_STATUS", async () => {
    // The module restates two `EditRequest.status` literals rather than
    // importing `lib/editor/requests.ts` (which pulls in the Prisma client, the
    // credit ledger and the notification service, and could not be imported
    // from a client component). A test may import the heavy module; this is what
    // makes the duplication safe.
    const { EDIT_REQUEST_STATUS } = await import("@/lib/editor/requests");
    // DELIVERED clears G1 …
    expect(
      evalAt(overduePost({ reviewDecidedVideoId: VIDEO }), [
        req(EDIT_REQUEST_STATUS.DELIVERED),
      ]).blocking,
    ).toBeNull();
    // … and CANCELLED releases the post entirely.
    expect(
      evalAt(overduePost(), [req(EDIT_REQUEST_STATUS.CANCELLED)]).applies,
    ).toBe(false);
    // The other two are live-but-undelivered.
    for (const s of [
      EDIT_REQUEST_STATUS.AVAILABLE,
      EDIT_REQUEST_STATUS.CLAIMED,
    ]) {
      const v = evalAt(overduePost({ reviewDecidedVideoId: VIDEO }), [req(s)]);
      expect(v.applies).toBe(true);
      expect(v.blocking).toBe(EDIT_GATE.EDIT_DELIVERED);
    }
  });

  it("every gate id has an ordering slot, a label and an explanation", () => {
    // DERIVED FROM THE ENUM, so a fourth gate added without copy fails here
    // rather than rendering `undefined` at a creator.
    const ids = Object.values(EDIT_GATE) as EditGateId[];
    expect([...EDIT_GATE_ORDER].sort()).toEqual([...ids].sort());
    for (const id of ids) {
      expect(typeof EDIT_GATE_LABEL[id]).toBe("string");
      expect(EDIT_GATE_LABEL[id].length).toBeGreaterThan(0);
      expect(typeof EDIT_GATE_EXPLANATION[id]).toBe("string");
      expect(EDIT_GATE_EXPLANATION[id].length).toBeGreaterThan(0);
    }
  });

  it("the select fragments name the columns the predicate actually reads", () => {
    // A caller that projects a row through EDIT_GATE_POST_SELECT must end up
    // with every field the evaluator consults — a missing column would read as
    // `undefined` and silently change the verdict.
    expect(Object.keys(EDIT_GATE_POST_SELECT).sort()).toEqual([
      "reviewDecidedVideoId",
      "scheduledAt",
      "status",
      "videoId",
    ]);
    expect(Object.keys(EDIT_GATE_REQUEST_SELECT).sort()).toEqual([
      "autoEdit",
      "status",
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE SURFACE THE PLANNER SLIDE-OUT RENDERS
// ═══════════════════════════════════════════════════════════════════════════

describe("editGateSurface — one set of words for every surface", () => {
  it("says nothing about a post it does not govern", () => {
    expect(editGateSurface(overduePost(), [], { now: NOW })).toBeNull();
  });

  it("says nothing about a governed post that is simply going to publish", () => {
    expect(
      editGateSurface(
        overduePost({ reviewDecidedVideoId: VIDEO, scheduledAt: new Date(NOW) }),
        [req("DELIVERED")],
        { now: NOW },
      ),
    ).toBeNull();
  });

  it("carries the SAME gate the pipeline acted on, with its shared copy", () => {
    const post = overduePost({ videoId: null });
    const requests = [req("DELIVERED")];
    const surface = editGateSurface(post, requests, { now: NOW });
    expect(surface).not.toBeNull();
    expect(surface!.gate).toBe(evalAt(post, requests).blocking);
    expect(surface!.held).toBe(true);
    expect(surface!.needsReschedule).toBe(false);
    expect(surface!.label).toBe(EDIT_GATE_LABEL[EDIT_GATE.EDIT_ATTACHED]);
    expect(surface!.explanation).toBe(
      EDIT_GATE_EXPLANATION[EDIT_GATE.EDIT_ATTACHED],
    );
  });

  it("asks for a new time once the gates clear on a stale post", () => {
    const surface = editGateSurface(
      overduePost({ reviewDecidedVideoId: VIDEO }),
      [req("DELIVERED")],
      { now: NOW },
    );
    expect(surface!.needsReschedule).toBe(true);
    expect(surface!.gate).toBeNull();
    expect(surface!.held).toBe(true);
    expect(surface!.explanation).toBe(EDIT_GATE_RESCHEDULE_EXPLANATION);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE COMPOSER'S COPY
// ═══════════════════════════════════════════════════════════════════════════

describe("the scheduling-step notice", () => {
  // ═════════════════════════════════════════════════════════════════════════
  // ⚠️ INVERTED 2026-08-08. The guard this replaces read:
  //
  //   expect(AUTO_EDIT_SCHEDULE_NOTICE).toMatch(/24 hours/);
  //   // Owner: "mention how editing might take up to 24 hours…"
  //
  // It pinned a HARD-CODED number against an owner sentence, and the number
  // disagreed with the code. The marketplace gives an editor
  // EDIT_REQUEST_CLAIM_WINDOW_MS (24h) to TAKE the job and then
  // EDIT_REQUEST_DELIVERY_WINDOW_MS (72h) to DELIVER it, and the refund sweeps
  // enforce exactly that — so a creator told "up to 24 hours" was being given a
  // figure the product does not keep.
  //
  // The guard is REPLACED, not dropped: it now pins the sentence to the
  // CONSTANTS, so re-tuning a window re-tunes the copy and the two can never
  // disagree again. If the owner wants the promise to be 24h, that is a
  // one-line change in lib/editor/windows.ts and this test follows it.
  // ═════════════════════════════════════════════════════════════════════════
  it("states the REAL worst-case turnaround, derived from the enforced windows", () => {
    expect(AUTO_EDIT_SCHEDULE_NOTICE).toContain(
      `${EDIT_TURNAROUND_WORST_CASE_HOURS} hours`,
    );
    expect(AUTO_EDIT_SCHEDULE_NOTICE).toMatch(/take that into account/i);
    // And the half a creator would otherwise read as a bug: it does not go out
    // until the edit is back.
    expect(AUTO_EDIT_SCHEDULE_NOTICE).toMatch(/won't go out/i);
  });

  it("the worst case IS claim + delivery, not one of them", () => {
    // Non-vacuity: a derivation that quietly used only the delivery window
    // would still be "derived" and would still under-promise by a full day.
    expect(EDIT_TURNAROUND_WORST_CASE_HOURS).toBe(
      EDIT_REQUEST_CLAIM_WINDOW_MS / 3_600_000 +
        EDIT_REQUEST_DELIVERY_WINDOW_MS / 3_600_000,
    );
  });

  it("✅ THE DISAGREEMENT IS RESOLVED — the enforced window IS the owner's 24h", () => {
    // ⚠️ THIS REPLACES A TRIPWIRE, AND THE TRIPWIRE FIRED EXACTLY AS DESIGNED.
    //
    // It used to assert `... === 72`, with the note: "the owner said 24 hours,
    // twice... if someone re-tunes the constant to match him, this fails and
    // they delete it deliberately." On 2026-08-15 the owner closed it —
    // *"editors should only take 24 hours to get a vid back to you, somewhere
    // in the code I think it says more but reduce to 24 hours"* — so the
    // constant moved, and this is that deliberate deletion.
    //
    // INVERTED rather than dropped: the guard now pins the ENFORCED window to
    // the owner's figure, so the divergence cannot quietly come back. Anyone
    // widening it past 24h has to change this line and own it.
    expect(EDIT_REQUEST_DELIVERY_WINDOW_MS / 3_600_000).toBe(24);
    // Worst case is now 24h waiting for a claim + 24h editing. Still DERIVED —
    // the notice never restates a number.
    expect(EDIT_TURNAROUND_WORST_CASE_HOURS).toBe(48);
    expect(AUTO_EDIT_SCHEDULE_NOTICE).toContain("48 hours");
  });

  it("is short enough to sit under a date picker", () => {
    expect(AUTO_EDIT_SCHEDULE_NOTICE.length).toBeLessThan(200);
  });
});
