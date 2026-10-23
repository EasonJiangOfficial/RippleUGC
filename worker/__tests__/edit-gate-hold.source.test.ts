/**
 * worker/__tests__/edit-gate-hold.source.test.ts — THE WORKER REFUSES TO
 * PUBLISH A GATED POST.
 *
 * Owner, 2026-08-04: "each one of these steps should stop the video from
 * posting if it's past the scheduled time."
 *
 * `worker/index.ts` CANNOT be imported into vitest — it constructs BullMQ
 * Workers (live Redis connections) at module load — so this pins the invariant
 * at the SOURCE level, exactly as
 * `worker/__tests__/pending-approval-not-claimable.regression.test.ts` pins the
 * PENDING_APPROVAL hold this one extends.
 *
 * WHAT IS PINNED, AND WHY EACH MATTERS:
 *   1. The gate is EVALUATED at all, on the row's own linked requests.
 *   2. It refuses BEFORE the re-enqueue helper. Re-enqueuing a gated post would
 *      put it back on the queue to be refused again on every tick — the silent
 *      re-queue loop the brief forbids.
 *   3. It refuses BEFORE the atomic claim. A claim flips the row to PUBLISHING,
 *      and a PUBLISHING row is one the creator can no longer edit; holding a
 *      post by making it uneditable is not a hold.
 *   4. It HOLDS rather than FAILS. FAILED is terminal and reads to the creator
 *      as "your post broke" when the truth is "your post is waiting".
 *   5. The refusal is decided BEFORE the notification, so a notification
 *      failure can never turn a hold into a publish.
 *
 * SIMULATION CAVEAT: this asserts the worker SOURCE encodes the refusal, not the
 * worker's runtime behaviour against Postgres/Redis. The pure decision itself is
 * exercised for real in `lib/posts/__tests__/edit-gates.test.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

/**
 * ⚠️ COMMENTS ARE STRIPPED BEFORE ANY MATCH, INCLUDING THIS FILE'S OWN
 * SUBJECT-MATTER. `worker/index.ts` discusses the gates at length in prose;
 * without this, a guard could be satisfied by a docblock and pass over deleted
 * code. Strings are NOT stripped — the log lines are real code.
 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const CODE = stripComments(
  readFileSync(join(__dirname, "..", "index.ts"), "utf8"),
);

/** Index of the first occurrence of `needle` in the comment-stripped source. */
function at(needle: string | RegExp): number {
  const i =
    typeof needle === "string" ? CODE.indexOf(needle) : CODE.search(needle);
  expect(i, `expected worker source to contain ${needle}`).toBeGreaterThan(-1);
  return i;
}

/**
 * The BODY of the refusal branch, delimited by brace matching rather than by a
 * character budget.
 *
 * A fixed-size slice is the trap here: too small and the guard cannot see the
 * whole block; too large and it spills into the publish machinery that follows,
 * so a "the hold never claims the post" assertion fails on the REAL claim
 * twenty lines later and has to be weakened until it proves nothing. Matching
 * braces makes the window exactly the branch under test.
 */
function refusalBranchBody(): string {
  const guard = CODE.indexOf(
    "editGate.applies",
    at(/const\s+editGate\s*=\s*evaluateEditGates\(/),
  );
  expect(guard).toBeGreaterThan(-1);
  const open = CODE.indexOf("{", guard);
  expect(open).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = open; i < CODE.length; i += 1) {
    if (CODE[i] === "{") depth += 1;
    else if (CODE[i] === "}") {
      depth -= 1;
      if (depth === 0) return CODE.slice(open, i + 1);
    }
  }
  throw new Error("unbalanced braces in the edit-gate refusal branch");
}

describe("the worker evaluates the auto-edit publish gates", () => {
  it("imports the shared evaluator rather than re-deriving the rule", () => {
    // A second copy of "is this post allowed to publish?" in the worker is how
    // the sweep exclusion and the publish refusal drift apart.
    expect(CODE).toMatch(
      /import\s*\{[\s\S]*?evaluateEditGates[\s\S]*?\}\s*from\s*["']@\/lib\/posts\/edit-gates["']/,
    );
  });

  it("loads the post's linked editing requests through the gate module's own select", () => {
    // A projection that forgets a column reads as `undefined` and silently
    // changes the verdict — in the unsafe direction for `status`.
    expect(CODE).toMatch(/plannedEditRequests:\s*\{\s*select:\s*EDIT_GATE_REQUEST_SELECT\s*\}/);
  });

  it("calls the evaluator on the loaded post and returns when it refuses", () => {
    const call = at(/const\s+editGate\s*=\s*evaluateEditGates\(/);
    const guard = CODE.slice(call);
    // The refusal must be `applies && !mayPublish` — reading `blocking` alone
    // would publish a cleared-but-stale post at its stale time, which is the
    // second harm the owner named.
    expect(guard).toMatch(/editGate\.applies\s*&&\s*!editGate\.mayPublish/);
    // …and it must actually stop. The `return` has to be inside the guard, not
    // three hundred lines later.
    const guardStart = guard.indexOf("editGate.applies");
    const guardBody = guard.slice(guardStart, guardStart + 2500);
    expect(guardBody).toMatch(/\breturn;/);
  });
});

describe("the refusal happens before anything can publish the post", () => {
  it("precedes the mistimed-job re-enqueue (no silent re-queue loop)", () => {
    expect(at(/const\s+editGate\s*=\s*evaluateEditGates\(/)).toBeLessThan(
      at("reEnqueueScheduledPublish({"),
    );
  });

  it("precedes the atomic publish claim (a claimed post is an uneditable post)", () => {
    expect(at(/const\s+editGate\s*=\s*evaluateEditGates\(/)).toBeLessThan(
      at("const claim = await prisma.scheduledPost.updateMany({"),
    );
  });

  it("sits with the other holds, after the PENDING_APPROVAL refusal it extends", () => {
    expect(at('post.status === "PENDING_APPROVAL"')).toBeLessThan(
      at(/const\s+editGate\s*=\s*evaluateEditGates\(/),
    );
  });
});

describe("a hold is not a failure and not a drop", () => {
  it("guards the guard — the branch body is a real, bounded slice of the worker", () => {
    // A brace-matched window that silently collapsed to `{}` would make every
    // negative assertion below vacuously true.
    const block = refusalBranchBody();
    expect(block.length).toBeGreaterThan(300);
    expect(block.length).toBeLessThan(4000);
    expect(block.startsWith("{")).toBe(true);
    expect(block.endsWith("}")).toBe(true);
  });

  it("the hold block never writes a terminal status and never mutates the post", () => {
    // FAILED / CANCELLED here would be a DROP: terminal, unrecoverable from the
    // planner, and a lie about what happened. The row must stay SCHEDULED so it
    // remains visible, editable and reschedulable.
    const block = refusalBranchBody();
    expect(block).not.toMatch(/status:\s*["'](FAILED|CANCELLED|REJECTED)["']/);
    expect(block).not.toMatch(/prisma\.scheduledPost\./);
    expect(block).not.toMatch(/postQueue\./);
  });

  it("writes a PostLog so the hold is explicable on the post's own timeline", () => {
    const block = refusalBranchBody();
    expect(block).toMatch(/prisma\.postLog[\s\S]{0,40}\.create\(/);
    expect(block).toMatch(/EDIT_GATE_EXPLANATION\[/);
  });

  it("notifies the creator — a hold nobody is told about is a disappearance", () => {
    const block = refusalBranchBody();
    expect(block).toMatch(/notifyCreatorPostHeldByEditGate\(/);
    expect(block).toMatch(/notifyCreatorPostNeedsReschedule\(/);
  });

  it("the notification cannot rescue a publish — both notifiers are inside the refusal and cannot throw", () => {
    const block = refusalBranchBody();
    expect(block).toMatch(/notifyCreatorPostHeldByEditGate\([\s\S]{0,200}?\)\.catch\(/);
    expect(block).toMatch(/notifyCreatorPostNeedsReschedule\([\s\S]{0,160}?\)\.catch\(/);
  });
});

describe("the creator-facing sweep is actually registered", () => {
  it("runs on the same recurring tick as the overdue-recovery sweep", () => {
    // The exclusion in `recoverOverdueScheduledPosts` is silent by itself. If
    // this call is ever dropped, held posts stop being announced and the hold
    // becomes indistinguishable from the post vanishing.
    expect(CODE).toMatch(
      /import\s*\{\s*sweepEditGateHeldPosts\s*\}\s*from\s*["']@\/lib\/posts\/edit-gate-sweep["']/,
    );
    const recovery = at("await recoverOverdueScheduledPosts();");
    const sweep = at("sweepEditGateHeldPosts()");
    expect(sweep).toBeGreaterThan(recovery);
    // Same cron callback — within the `scheduled-overdue-recovery` lock body.
    expect(sweep - recovery).toBeLessThan(600);
  });
});
