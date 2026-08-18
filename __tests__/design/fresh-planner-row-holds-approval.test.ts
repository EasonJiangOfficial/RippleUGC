/**
 * ⛳ EVERY FRESH CREATOR PLANNER ROW IS BORN WITH THE APPROVAL HOLD SET.
 *
 * Owner, 2026-08-10: *"this should be on by default not off it should be opt
 * out not opt in"* — the slide-out's "Require approval before publishing"
 * toggle, rendered OFF.
 *
 * ─── Why the default cannot live in the component ──────────────────────────
 * `PlannerSlideout` already had `useState(true)`. It never applied, because
 * `effectiveRequireApproval` reads the PERSISTED column the instant a row
 * exists — a deliberate design that fixed the owner's thrice-reported
 * #1198/#1199 bug, where the control showed green while the column said null.
 * The planner PRE-CREATES the row before opening the slide-out, so the local
 * default is dead code on the real path and every row rendered OFF.
 *
 * Nor can it live in the client's READ of the column: `lib/approval/gate.ts`
 * treats `null` and `false` alike as "no hold", so reinterpreting `null` as
 * "on" would put the control back out of step with what actually publishes —
 * and would retroactively re-describe every existing row. `prisma/schema.prisma`
 * refuses a column `@default` for the same reason (a default backfills history).
 *
 * That leaves exactly one honest place: the row-creation seams. There are three
 * that mint a creator planner row, and they must not drift apart — a creator
 * whose "+ Add" rows hold but whose auto-created daily rows do not would be
 * worse than the bug.
 *
 * ⚠️ THIS IS A SOURCE SCAN over the two seams that have no handler-level test.
 * The third, `POST /api/posts/draft`, is asserted BEHAVIOURALLY (against the
 * real handler, on the object actually passed to `prisma.scheduledPost.create`)
 * in `__tests__/api/posts-draft-route.test.ts` — prefer that shape when adding
 * a seam. A substring check proves only that the text is present, so each
 * assertion below is paired with a guard-the-guard that fails if the file moved,
 * was renamed, or stopped creating rows at all.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");

const ENSURE_DAILY = read("lib/posts/ensure-daily-rows.ts");
const BATCH_PLAN = read("app/api/posts/batch-plan/route.ts");

describe("fresh creator planner rows hold approval by default", () => {
  it("the daily placeholder rows set it", () => {
    // Guard the guard: this file must still be the thing that builds row data.
    expect(ENSURE_DAILY).toContain("createMany");
    expect(ENSURE_DAILY).toContain('creativePhase: "NOT_STARTED"');

    expect(ENSURE_DAILY).toContain("creatorRequireApproval: true");
  });

  it("batch-planned rows set it", () => {
    expect(BATCH_PLAN).toContain("scheduledPost.create");
    // Phase and status are one write (`...bornAs`). The default is still
    // NOT_STARTED; POSTED is the one value that also moves status.
    expect(BATCH_PLAN).toContain("...bornAs");
    expect(BATCH_PLAN).toContain('phase ?? "NOT_STARTED"');

    expect(BATCH_PLAN).toContain("creatorRequireApproval: true");
  });

  it("neither seam writes a literal false — that would clobber, not default", () => {
    for (const src of [ENSURE_DAILY, BATCH_PLAN]) {
      expect(src).not.toContain("creatorRequireApproval: false");
    }
  });
});
