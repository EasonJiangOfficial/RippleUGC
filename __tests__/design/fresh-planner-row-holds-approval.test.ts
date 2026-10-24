/**
 * ⛳ EVERY FRESH CREATOR PLANNER ROW IS BORN WITH THE SHARED APPROVAL DEFAULT.
 *
 * ⚠️ SPEC CHANGE, owner 2026-10-22: *"make require approval off by defualt
 * instead of on"*. The shared constant is now `false`, so every fresh row is
 * born with the hold explicitly OFF. The filename predates that ruling; the
 * property it guards — every seam writes the ONE shared constant — is unchanged.
 *
 * History: owner, 2026-08-10: *"this should be on by default not off it should
 * be opt out not opt in"* — the slide-out's "Require approval before
 * publishing" toggle, rendered OFF.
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
 * ⚠️ THE LITERAL MOVED TO A NAMED CONSTANT. This file used to scan for
 * `creatorRequireApproval: true`. All four minting paths now write
 * `creatorRequireApproval: NEW_POST_REQUIRE_APPROVAL`
 * (lib/posts/new-post-defaults.ts), and that module's own docblock says
 * "Import it; never restate the literal, or the paths drift" — so the old
 * substring is now the thing the codebase forbids, not the thing it wants.
 * `app/api/posts/__tests__/new-post-approval-default.test.ts` owns the wider
 * property (the constant is `false`, ALL FOUR paths import it, and none of them
 * restates the literal) and asserts the NULL invariant behaviourally. What is
 * left here, and what this file keeps, is the two seams that have no
 * handler-level test of their own.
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
import { NEW_POST_REQUIRE_APPROVAL } from "@/lib/posts/new-post-defaults";

const ROOT = path.resolve(__dirname, "..", "..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");

const ENSURE_DAILY = read("lib/posts/ensure-daily-rows.ts");
const BATCH_PLAN = read("app/api/posts/batch-plan/route.ts");

describe("fresh creator planner rows take the shared approval default", () => {
  it("the daily placeholder rows set it", () => {
    // Guard the guard: this file must still be the thing that builds row data.
    expect(ENSURE_DAILY).toContain("createMany");
    expect(ENSURE_DAILY).toContain('creativePhase: "NOT_STARTED"');

    // Owner 2026-10-23: the creator's Settings default, read through the
    // shared loader (which falls back to NEW_POST_REQUIRE_APPROVAL).
    expect(ENSURE_DAILY).toContain("loadNewPostRequireApproval(userId)");
    expect(ENSURE_DAILY).toContain("creatorRequireApproval: requireApprovalDefault");
  });

  it("batch-planned rows set it", () => {
    expect(BATCH_PLAN).toContain("scheduledPost.create");

    /**
     * ⚠️ THE PHASE SCAN WAS RE-EXPRESSED (V2 catch-up, 2026-08-26), NOT DROPPED.
     *
     * It used to look for the two flat literals `creativePhase: "NOT_STARTED"`
     * and `status: "SCHEDULED"` in the create payload, because the production
     * re-port of this route wrote both by hand. V2's route is restored and
     * derives them TOGETHER from one source — `phaseRow(phase)`, spread into the
     * payload as `...bornAs` — so the flat literals are gone and a substring
     * scan for them can only be red.
     *
     * The property is unchanged and the derived form is the stronger one: a row
     * with no phase is still born NOT_STARTED / SCHEDULED, and `phaseRow` also
     * closes the case the flat literals got WRONG — a POSTED row must be born
     * PUBLISHED, not SCHEDULED, or the planner mints a row that can double-post.
     * So this asserts the derivation and its default rather than the literals.
     */
    expect(BATCH_PLAN).toContain("...bornAs");
    expect(BATCH_PLAN).toMatch(/const bornAs = phaseRow\(/);
    // The default: no phase from the client ⇒ NOT_STARTED ⇒ SCHEDULED.
    expect(BATCH_PLAN).toMatch(/phase \?\? "NOT_STARTED"/);
    expect(BATCH_PLAN).toMatch(
      /creativePhase === "POSTED" \? "PUBLISHED" : "SCHEDULED"/,
    );

    expect(BATCH_PLAN).toContain("creatorRequireApproval: newPostRequireApproval(planUser)");
    expect(BATCH_PLAN).toMatch(/requireApprovalByDefault: true/);
  });

  it("neither seam restates a literal — the constant is the only default", () => {
    for (const src of [ENSURE_DAILY, BATCH_PLAN]) {
      // A literal `false` is the default's VALUE now, but restating it is how
      // the seams drift from the shared constant. (`true` is not scanned: the
      // batch-plan route cites it in a comment about an old regression.)
      expect(src).not.toContain("creatorRequireApproval: false");
    }
  });

  it("GUARDS THE GUARD: the shared constant they import is OFF", () => {
    // Without this, both scans above would stay green if someone flipped the
    // constant back to true — the whole point of hoisting it is that ONE edit
    // moves every path, which cuts both ways. Owner 2026-10-22: OFF.
    expect(NEW_POST_REQUIRE_APPROVAL).toBe(false);
    expect(ENSURE_DAILY).toContain('from "@/lib/posts/load-new-post-approval-default"');
    expect(BATCH_PLAN).toContain('from "@/lib/posts/new-post-defaults"');
  });
});
