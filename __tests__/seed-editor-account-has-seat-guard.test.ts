/**
 * Guard: the LOCAL seed's editor account must actually be an editor.
 *
 * ═══ WHY THIS EXISTS (owner report, 2026-08-27) ════════════════════════════
 * The owner logged into the local editor account and was shown "Choose your
 * plan" with Lite/Pro/Max and *"You have posted all 5 of your free videos"*.
 * Verbatim: *"these plans are for creators"*.
 *
 * Nothing in the app was misbehaving. `scripts/seed-local-logins.mts` created
 * `editor@ripple.local` ("Ed the Editor") as a plain `plan: "FREE"` creator
 * with NO editor seat, and every hop after that was the app working exactly as
 * designed on a non-editor:
 *
 *   /editor    → middleware.ts finds no editor seat → redirect to /dashboard
 *   /dashboard → a shell-FULL creator route, so AppLayout mounts TrialGate
 *   TrialGate  → /api/user/plan returns needsDecision:true — via the FREE-PLAN
 *                wall (`needsFreePlanUpgrade`, owner ruling 2026-08-11 "there
 *                will no longer be a free plan"), NOT the 5-post trial. This
 *                account has no `trialEndsAt` and has posted nothing.
 *              → router.replace("/pricing/decide")
 *
 * ═══ THE INVARIANT ════════════════════════════════════════════════════════
 * EDITOR IDENTITY IS THE SEAT AND NOTHING ELSE. `sessionIsEditor`
 * (lib/editor/session.ts), the middleware confinement (middleware.ts) and
 * `requireEditor` (lib/editor/auth.ts) all read `BrandTeamMember.role` being
 * EDITOR/HEAD_EDITOR. An `EditorProfile` row grants nothing on its own, and
 * neither does a name. So a seed account meant for testing the editor
 * workspace MUST hold the seat, or it tests the creator app instead.
 *
 * ═══ WHAT IS DELIBERATELY NOT ASSERTED ════════════════════════════════════
 * The trial gate itself. It is NOT weakened here and must not be: a creator
 * still owes a decision after five free posts, and a FREE creator is still
 * walled. This file only pins that the seeded EDITOR is seated, which is what
 * keeps it out of the creator surfaces the wall guards.
 *
 * ⛔ `isCreatorEnabled` must stay OFF for the seed editor. That flag lifts the
 * middleware confinement (it exists for dual-account editors), which would put
 * this FREE account back on a creator page and back behind the same wall.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const seed = readFileSync(
  join(process.cwd(), "scripts/seed-local-logins.mts"),
  "utf8",
);

/** Source with comment lines dropped, so the prose above cannot satisfy or
 *  trip an assertion about what the script actually DOES. */
const code = seed
  .split("\n")
  .filter(
    (l) =>
      !l.trimStart().startsWith("*") &&
      !l.trimStart().startsWith("/*") &&
      !l.trimStart().startsWith("//"),
  )
  .join("\n");

const editorSpecLine = code
  .split("\n")
  .find((l) => l.includes('email: "editor@ripple.local"'));

describe("seed-local-logins: editor@ripple.local is a real editor", () => {
  it("seeds the editor account at all", () => {
    expect(editorSpecLine).toBeDefined();
  });

  it("flags it for an editor seat", () => {
    expect(editorSpecLine).toMatch(/editorSeat:\s*true/);
  });

  it("mints an EDITOR BrandTeamMember in the Ripple platform org", () => {
    // The seat, not a bespoke role string: the same two symbols
    // lib/editor/provisioning.ts uses when it approves a real applicant.
    expect(code).toContain("getOrCreatePlatformOrg");
    expect(code).toContain("EDITOR_TEAM_ROLE");
    expect(code).toMatch(/db\.brandTeamMember\.upsert/);
  });

  it("does NOT set isCreatorEnabled on a seeded editor", () => {
    // See the docblock: the flag would un-confine them onto creator surfaces,
    // which is precisely where the plan chooser lives.
    expect(code).not.toMatch(/isCreatorEnabled/);
  });
});
