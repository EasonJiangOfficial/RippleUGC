/**
 * Source guards for the publishing-limbo fixes that live inside
 * `worker/index.ts`.
 *
 * ═══ WHY A SOURCE GUARD AND NOT A BEHAVIOURAL TEST ═════════════════════════
 * `worker/index.ts` cannot be imported from a test process: it registers BullMQ
 * Workers and node-cron schedules at module scope, so merely importing it opens
 * Redis connections and arms crons. That is exactly why the decision logic these
 * bugs live in was extracted to `lib/` (`derivePublishStatus`,
 * `findStuckPublishingTargetsWithProviderId`,
 * `recoverScheduledTargetsUnderSettledParent`, `runPublishOutcomeEffects`) and
 * is behaviourally tested there.
 *
 * What CANNOT be tested that way is the wiring — that the worker actually calls
 * the fixed helpers instead of keeping its own copy, and that two specific
 * variables are the right ones. Those are one-token regressions with no test
 * surface, so they are pinned here by reading the source.
 *
 * ═══ WHAT IS DELIBERATELY NOT ASSERTED ═════════════════════════════════════
 * Formatting, argument order, surrounding structure. Each assertion targets the
 * single fact whose loss re-arms a specific production bug.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(process.cwd(), "worker", "index.ts"), "utf8");

/**
 * Strip line and block comments so the long explanatory prose above each fix
 * (which necessarily quotes the OLD, broken code) can neither satisfy nor trip
 * an assertion.
 */
const code = src
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n")
  .map((l) => l.replace(/\/\/.*$/, ""))
  .join("\n");

/**
 * `expect(code).not.toContain(...)` on a 5,000-line file prints the whole file
 * on failure, which buries the actual finding. Assert on the boolean instead.
 */
const absent = (needle: string | RegExp): boolean =>
  typeof needle === "string" ? !code.includes(needle) : !needle.test(code);

describe("C13 — the Instagram remux and the corruption pre-check must use the LIVE storage key", () => {
  // The extension-fix block copies the object to a new key, repoints
  // Video.storagePath at it and DELETES the original, then reassigns
  // `publishStoragePath`. `videoCheck.storagePath` is a dead key from that
  // moment on: passing it made the download 404, which is not a
  // VideoDecodeError, so it fell into the generic catch and logged
  // "Transcoding failed … — proceeding with original" while silently skipping
  // the IG remux (and, on the else branch, the corruption check entirely).
  it("ensureInstagramCompatible is handed publishStoragePath", () => {
    expect(code).toContain("ensureInstagramCompatible(publishStoragePath)");
    expect(absent("ensureInstagramCompatible(videoCheck.storagePath)")).toBe(true);
  });

  it("assertDecodableVideo is handed publishStoragePath", () => {
    expect(code).toContain("assertDecodableVideo(publishStoragePath)");
    expect(absent("assertDecodableVideo(videoCheck.storagePath)")).toBe(true);
  });

  // Sanity: the two assertions above must not be satisfiable by deleting the
  // extension-fix block wholesale. That block is the ONE place that must keep
  // using the original key (it deletes it), and dropping it would "fix" C13 by
  // reintroducing the extensionless-key bug the block exists to solve.
  it("the extension-fix block still rekeys the object and deletes the ORIGINAL", () => {
    expect(code).toMatch(/deleteStorageObject\(publishStoragePath\)/);
    expect(code).toMatch(/publishStoragePath = fixedPath/);
  });
});

describe("C8 — the post's final status comes from the shared ladder, not a second inline copy", () => {
  it("both the publish job and the recovery recompute call derivePublishStatus", () => {
    const calls = code.match(/derivePublishStatus\(/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  it("no inline `publishedTargets > 0 ? … : unresolvedTargets > 0` ladder survives", () => {
    // The exact shape of the bug: `published > 0` tested BEFORE the in-flight
    // check, which made the PUBLISHING arm unreachable once any target was live.
    expect(absent(/publishedTargets\s*>\s*0\s*\n?\s*\?/)).toBe(true);
    expect(absent(/notLiveTargets/)).toBe(true);
  });

  it("the settlement effects run through the shared helper from BOTH the publish job and the recompute", () => {
    const calls = code.match(/runPublishOutcomeEffects\(/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  it("the worker no longer sends the post-publish emails/notifications itself", () => {
    // If these come back inline, they come back UNGATED by the shared status
    // ladder — which is how the premature failure email happened.
    expect(absent(/sendPostSuccessEmail\(\s*post\.user\.email/)).toBe(true);
    expect(absent(/notifyPostFailed\(\{\s*\n?\s*userId: post\.userId/)).toBe(true);
  });
});

describe("C2 / C7 — the recovery cron runs all three sweeps against the fixed windows", () => {
  it("the PFM-settlement scan is the lib helper, not an inline query keyed on the parent post", () => {
    expect(code).toContain("findStuckPublishingTargetsWithProviderId(");
    // The precise filter that made 100% of stuck production targets invisible
    // to their own recovery sweep.
    expect(absent(/scheduledPost:\s*\{\s*\n?\s*updatedAt:/)).toBe(true);
  });

  it("the stranded-SCHEDULED sweep is wired into the cron", () => {
    expect(code).toContain("recoverScheduledTargetsUnderSettledParent(");
  });

  it("every sweep's touched posts feed the parent recompute", () => {
    expect(code).toContain("recomputeScheduledPostStatusAfterRecovery(");
  });
});
