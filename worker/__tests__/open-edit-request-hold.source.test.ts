/**
 * worker/__tests__/open-edit-request-hold.source.test.ts — THE WORKER REFUSES
 * TO PUBLISH RAW CLIPS WHILE A PAID RIPPLE-POOL EDIT IS OUT.
 *
 * editing-assignment-14 (BLOCKER). Reason 3 of `lib/posts/editor-hold.ts` reads
 * a field that is OPTIONAL on `EditorHoldRow` — absent means "there are none" —
 * so the predicate is only as good as the worker's projection. THIS FILE IS
 * WHAT MAKES THAT OPTIONAL FIELD SAFE, and it is what stops the QA hunter's
 * fixture (`__tests__/qa/editing-assignment/pool-request-publish-hold.test.ts`,
 * which now passes the relation on the post object) from becoming a lie about
 * the production call.
 *
 * `worker/index.ts` CANNOT be imported into vitest — it constructs BullMQ
 * Workers (live Redis connections) at module load — so this pins the invariant
 * at the SOURCE level, exactly as `worker/__tests__/edit-gate-hold.source.test.ts`
 * pins the auto-edit gates it sits beside.
 *
 * WHAT IS PINNED, AND WHY EACH MATTERS:
 *   1. The publish select LOADS the linked editing requests. Without it the
 *      relation is `undefined`, reason 3 fails open, and the raw clips go out.
 *   2. `editorHoldReason` is called on THAT SAME loaded post — not on a
 *      hand-built subset that would drop the relation on the floor.
 *   3. The hold is RE-ASSERTED inside the atomic claim's own WHERE. The
 *      pre-check reads a snapshot taken ~one round trip earlier (there is an
 *      `await log(...)` between them); a creator who presses "Send to Ripple
 *      editors" inside that window has ALREADY been charged 4 credits. Postgres
 *      evaluating the fragment in the same statement that flips
 *      SCHEDULED → PUBLISHING is the guarantee; the pre-check is only the
 *      correctly-worded refusal.
 *   4. The hold still PRECEDES the claim, so a held post is never flipped to
 *      PUBLISHING (a PUBLISHING row is one the creator can no longer edit —
 *      holding a post by making it uneditable is not a hold).
 *
 * SIMULATION CAVEAT: this asserts the worker SOURCE encodes the refusal, not
 * its runtime behaviour against Postgres. There is no driven `Promise.all` lane
 * test for the race, and deliberately so: the guard is evaluated by POSTGRES
 * inside the claim's own statement, so the proof is this source guard (the
 * fragment is in the CAS) plus the mirror guard in
 * `lib/posts/__tests__/open-paid-edit-hold.test.ts` (the fragment and the JS
 * predicate describe one set) plus `tsc`. That proves the code, not the
 * database.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import ts from "typescript";

/**
 * ⚠️ COMMENTS ARE STRIPPED BEFORE ANY MATCH, INCLUDING THIS FILE'S OWN
 * SUBJECT-MATTER. `worker/index.ts` discusses the holds at length in prose;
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

describe("the worker loads the facts reason 3 reads", () => {
  it("selects the post's linked editing requests on the publish path", () => {
    // `EDIT_GATE_REQUEST_SELECT` is `{ autoEdit, status }` — it already carries
    // the one column reason 3 needs, which is why no select change was made.
    expect(CODE).toMatch(
      /plannedEditRequests:\s*\{\s*select:\s*EDIT_GATE_REQUEST_SELECT\s*\}/,
    );
  });

  it("imports the shared hold rather than re-deriving it", () => {
    expect(CODE).toMatch(
      /import\s*\{[\s\S]*?editorHoldReason[\s\S]*?\}\s*from\s*["']@\/lib\/posts\/editor-hold["']/,
    );
    expect(CODE).toMatch(
      /import\s*\{[\s\S]*?NO_OPEN_PAID_EDIT_REQUEST_WHERE[\s\S]*?\}\s*from\s*["']@\/lib\/posts\/editor-hold["']/,
    );
  });

  it("passes the LOADED post — the relation rides on the row it selected", () => {
    // A hand-built subset here would drop `plannedEditRequests` and reason 3
    // would fail open on every publish. This is also the exact call shape the
    // QA hunter's fixture now mirrors.
    expect(CODE).toContain("editorHoldReason(post)");
    expect(at(/plannedEditRequests:\s*\{\s*select:/)).toBeLessThan(
      at("editorHoldReason(post)"),
    );
  });
});

describe("the hold is re-asserted by Postgres inside the claim", () => {
  it("the atomic claim's WHERE spreads NO_OPEN_PAID_EDIT_REQUEST_WHERE", () => {
    const claim = at("const claim = await prisma.scheduledPost.updateMany({");
    // Bounded window: the claim statement itself, not the publish machinery
    // that follows it.
    const body = CODE.slice(claim, claim + 900);
    expect(body).toMatch(/\.\.\.NO_OPEN_PAID_EDIT_REQUEST_WHERE/);
    // …and it is in the WHERE, not the DATA.
    const whereAt = body.indexOf("where:");
    const dataAt = body.indexOf("data:");
    const fragAt = body.indexOf("...NO_OPEN_PAID_EDIT_REQUEST_WHERE");
    expect(whereAt).toBeGreaterThan(-1);
    expect(dataAt).toBeGreaterThan(-1);
    expect(fragAt).toBeGreaterThan(whereAt);
    expect(fragAt).toBeLessThan(dataAt);
  });

  it("the claim keeps its existing compare-and-set — the fragment ADDS, never replaces", () => {
    // Losing `publishJobId` or the status set here would re-open the
    // double-publish race the fragment sits beside.
    const claim = at("const claim = await prisma.scheduledPost.updateMany({");
    const body = CODE.slice(claim, claim + 900);
    expect(body).toMatch(/publishJobId:\s*post\.publishJobId/);
    expect(body).toMatch(/status:\s*\{\s*in:\s*\["SCHEDULED",\s*"PUBLISHING"\]\s*\}/);
    expect(body).toMatch(/data:\s*\{\s*status:\s*"PUBLISHING"\s*\}/);
  });

  it("the pre-check still PRECEDES the claim — a held post is never flipped to PUBLISHING", () => {
    expect(at("editorHoldReason(post)")).toBeLessThan(
      at("const claim = await prisma.scheduledPost.updateMany({"),
    );
  });

  it("a zero-row claim aborts rather than publishing anyway", () => {
    // With the fragment in the WHERE, `count === 0` is now ALSO how a
    // last-millisecond pool request stops the publish.
    const claim = at("const claim = await prisma.scheduledPost.updateMany({");
    const body = CODE.slice(claim, claim + 1400);
    expect(body).toMatch(/if\s*\(claim\.count\s*===\s*0\)/);
    expect(body).toMatch(/\breturn;/);
  });

  /**
   * ⚠️ ADDED 2026-09-05. The test above acknowledged the new cause and the
   * MESSAGE was never changed for it. On that cause the creator-visible PostLog
   * read "Could not claim post for publishing — another worker or a newer job
   * already owns it. Aborting." — which is FALSE: nothing else owns the row,
   * the creator's own 4-credit job does. Worse, that tick wrote no hold PostLog
   * and sent no notification at all, so the ONE path the compare-and-set exists
   * to cover was the one path that told the creator nothing true. It is the
   * truth-to-user protocol, and it is cheap: the branch is already the rare one.
   */
  it("a zero-row claim NAMES the pool hold when that is what refused it", () => {
    const claim = at("const claim = await prisma.scheduledPost.updateMany({");
    const body = CODE.slice(claim, claim + 2600);
    // It re-reads the relation rather than trusting the stale snapshot — the
    // whole point of this branch is that the row changed under us.
    expect(body).toMatch(/plannedEditRequests:\s*\{\s*select:\s*EDIT_HOLD_REQUEST_SELECT\s*\}/);
    expect(body).toMatch(/hasOpenPaidEditRequest\(/);
    // …and logs the SAME sentence every other hold surface uses, never a
    // re-worded local copy.
    expect(body).toMatch(/EDITOR_HOLD_OPEN_REQUEST_REASON/);
    // The "another worker owns it" sentence survives for the cause it is
    // actually true of, and is reached only AFTER the hold branch returns.
    const holdAt = body.indexOf("EDITOR_HOLD_OPEN_REQUEST_REASON");
    const raceAt = body.indexOf("another worker or a newer job already owns it");
    expect(holdAt).toBeGreaterThan(-1);
    expect(raceAt).toBeGreaterThan(holdAt);
  });
});

/**
 * ── THE OTHER DOOR, AND THE WAY IT BROKE ───────────────────────────────────
 *
 * `PATCH /api/posts/[id]` is not the chokepoint (the worker above is), but it
 * is what keeps a raw-clips job from reaching the queue at all. Reason 3 has to
 * be answered there too, and the FIRST attempt answered it with a fresh query
 * spliced into `canEnqueue`'s `&&` chain:
 *
 *     (await prisma.scheduledPost.count({
 *       where: { id, ...OPEN_PAID_EDIT_REQUEST_WHERE },
 *     })) === 0 &&
 *
 * That is a NEW database call on the hot path of every PATCH that was otherwise
 * going to enqueue — which is the publish path of posts that have no editor at
 * all. A call that throws there does not hold a post: it 500s the endpoint.
 * Five suites that drive this route went 200 → 500, INCLUDING the two that
 * assert a post with no editor, and a post whose edit was accepted, still
 * enqueue. A hold that breaks PATCH for every post is worse than the leak it
 * closes.
 *
 * The shape that cannot repeat it: the fact comes from the relation the handler
 * ALREADY READ at the top of the request. The two pins below are that shape —
 * the read carries it, and the decision point asks no database.
 */
const ROUTE = stripComments(
  readFileSync(
    join(__dirname, "..", "..", "app", "api", "posts", "[id]", "route.ts"),
    "utf8",
  ),
);

describe("PATCH /api/posts/[id] answers reason 3 from the row it already read", () => {
  /** Inspect only the predicate, independent of later transport selection. */
  function canEnqueueSource(): string {
    const source = ts.createSourceFile("route.ts", ROUTE, ts.ScriptTarget.Latest, true);
    const predicates: string[] = [];
    function visit(node: ts.Node): void {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) &&
          node.name.text === "canEnqueue" && node.initializer) {
        predicates.push(node.initializer.getText(source));
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    expect(predicates, "route must declare exactly one canEnqueue predicate").toHaveLength(1);
    return predicates[0];
  }

  it("the handler's own read carries the linked requests", () => {
    // Without this the relation is `undefined` on the row the decision reads,
    // reason 3 fails open, and a pool-held post is enqueued on every PATCH.
    const patch = ROUTE.slice(ROUTE.indexOf("async function patchHandler"));
    expect(patch).toMatch(
      /plannedEditRequests:\s*\{[\s\S]{0,200}?select:\s*EDIT_HOLD_REQUEST_SELECT/,
    );
  });

  it("the enqueue decision asks the ROW, not the database", () => {
    const canEnqueue = canEnqueueSource();
    // Reasons 1 and 2 from the post-update row…
    expect(canEnqueue).toContain("!editorHoldReason(updated) &&");
    // …reason 3 from the pre-update read, which is the one that has the
    // relation. `updated` is a bare `ScheduledPost` and would fail open.
    expect(canEnqueue).toContain("!hasOpenPaidEditRequest(post) &&");
    expect(canEnqueue).not.toContain("hasOpenPaidEditRequest(updated)");
  });

  it("⛔ no ScheduledPost query is spliced into the enqueue predicate", () => {
    // THE REGRESSION ITSELF. Any `prisma.scheduledPost.*` inside this `&&`
    // chain can throw, and a throw here is a 500 on PATCH — not a hold.
    expect(canEnqueueSource()).not.toMatch(/prisma\.scheduledPost\./);
  });
});
