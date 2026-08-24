/**
 * Guard: the Drive-watch alerts (DRIVE_TOKEN_AUTH_FAILED and
 * DRIVE_READY_FOLDER_MISSING) must AUTO-RESOLVE, and must resolve on the right
 * evidence.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * PR #1419 found that nothing ever closed a SystemAlert row, so a fixed
 * problem kept re-notifying every 6 hours until a human cleared it by hand.
 * The fix files a `resolveAlert` on each code's SUCCESS path. For Drive-watch
 * there are two rows with two different fingerprints, and clearing either one
 * on the wrong evidence is worse than never clearing it:
 *
 *   - the PER-FOLDER row (sha256(source:code:driveWatchFolder:<id>)) may only
 *     be cleared once Google has actually ACCEPTED that folder's credentials.
 *     `processDriveWatchFolder` returns early for an inactive folder and for
 *     one with no tokens at all — neither reaches Google. A resolve placed
 *     above `getValidDriveAccessToken` would let a merely SKIPPED folder clear
 *     its own "imports are STOPPED" alert.
 *   - the CYCLE-LEVEL row is filed with NO entity pointer, so its fingerprint
 *     is the legacy sha256(source:code) shape. Giving the resolve an entity
 *     pointer would miss that row entirely; giving the per-folder resolve none
 *     would clear every folder's row at once.
 *
 * DRIVE_READY_FOLDER_MISSING is the same shape a third time: the raise sits in
 * a fail-closed branch that RETURNS, so the resolve has to sit on the
 * fall-through below it. Placed above the branch, a folder whose config is
 * still unsafe would clear its own "auto-import paused" alert on the way out.
 *
 * ═══ WHY A SOURCE GUARD AND NOT A UNIT TEST ════════════════════════════════
 * `worker/index.ts` is the Railway worker entrypoint: importing it constructs
 * BullMQ workers and a Redis connection at module scope. No test in this repo
 * imports it — the suites that care about worker behaviour MIRROR the logic
 * instead. So the property is pinned as text, the same way
 * `__tests__/railway-worker-build-guard.test.ts` pins railway.toml.
 *
 * ═══ WHAT IS DELIBERATELY NOT ASSERTED ═════════════════════════════════════
 * The `.catch(() => {})` wrapper, the comment prose, and the exact ordering of
 * the keys inside the call. The invariants are WHERE the resolve sits and WHICH
 * fingerprint it targets, not how it is formatted.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const rawSource = readFileSync(join(process.cwd(), "worker", "index.ts"), "utf8");

/**
 * Strip whole-line comments. The blocks under test carry long explanatory
 * prose that names `entityType`, `driveWatchFolder` and `folders.length`
 * verbatim, so a comment could satisfy every assertion below on its own.
 * Only full-line comments are removed: `//` also appears inside URL literals,
 * and this file has no need to parse those.
 */
const source = rawSource
  .split("\n")
  .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
  .join("\n");

/** Every `resolveAlert({ ... })` call in the file, with its offset. */
function resolveAlertCalls(): Array<{ index: number; body: string }> {
  const calls: Array<{ index: number; body: string }> = [];
  const re = /resolveAlert\(\{([\s\S]*?)\}\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    calls.push({ index: m.index, body: m[1] });
  }
  return calls;
}

const driveCalls = resolveAlertCalls().filter(
  (c) =>
    /ALERT_SOURCES\.DRIVE_WATCH/.test(c.body) &&
    /ALERT_CODES\.DRIVE_TOKEN_AUTH_FAILED/.test(c.body),
);

describe("worker/index.ts resolves the Drive token alerts", () => {
  it("files both the per-folder and the cycle-level resolve", () => {
    expect(
      driveCalls,
      "expected two DRIVE_TOKEN_AUTH_FAILED resolveAlert calls: one per folder, one per poll cycle",
    ).toHaveLength(2);
  });

  it("clears a folder's row only AFTER Google accepted that folder's credentials", () => {
    const proofPoint = source.indexOf(
      "const accessToken = await getValidDriveAccessToken(folder.id);",
    );
    expect(
      proofPoint,
      "the token exchange this resolve depends on is gone or was renamed",
    ).toBeGreaterThan(-1);

    const perFolder = driveCalls.filter((c) =>
      /entityType:\s*"driveWatchFolder"/.test(c.body),
    );
    expect(perFolder).toHaveLength(1);
    expect(perFolder[0].body).toMatch(/entityId:\s*folder\.id/);
    // Above the token exchange sit the inactive-folder and missing-tokens early
    // returns, which never reach Google. A resolve up there would let a SKIPPED
    // folder clear its own alert.
    expect(
      perFolder[0].index,
      "the per-folder resolve must sit AFTER getValidDriveAccessToken, or a " +
        "folder that was merely skipped clears its own auth-failure alert",
    ).toBeGreaterThan(proofPoint);
  });

  it("clears the cycle-level row only when folders were polled and none failed on auth", () => {
    const cycleLevel = driveCalls.filter(
      (c) => !/entityType:/.test(c.body) && !/entityId:/.test(c.body),
    );
    expect(
      cycleLevel,
      "the cycle-level row is filed with no entity pointer, so its resolve " +
        "must pass none either or it targets a fingerprint that does not exist",
    ).toHaveLength(1);

    const guard = source.indexOf(
      "if (folders.length > 0 && authFailedFolders === 0) {",
    );
    expect(
      guard,
      "the cycle-level resolve must be guarded on folders.length > 0 (a cycle " +
        "with nothing to poll is silence, not evidence) AND on a zero " +
        "auth-failure count",
    ).toBeGreaterThan(-1);
    expect(cycleLevel[0].index).toBeGreaterThan(guard);
    // Immediately inside the guard, not merely somewhere below it.
    expect(cycleLevel[0].index - guard).toBeLessThan(200);
  });

  it("keeps the two fingerprints apart", () => {
    // The per-folder resolve must NOT be the entity-less one and vice versa:
    // an entity-less resolve run per folder would clear the integration-wide
    // row on any single folder's success, and an entity-scoped cycle-level
    // resolve would never touch it at all.
    const scoped = driveCalls.filter((c) => /entityType:/.test(c.body));
    const unscoped = driveCalls.filter((c) => !/entityType:/.test(c.body));
    expect(scoped).toHaveLength(1);
    expect(unscoped).toHaveLength(1);
  });
});

const readyFolderCalls = resolveAlertCalls().filter(
  (c) =>
    /ALERT_SOURCES\.DRIVE_WATCH/.test(c.body) &&
    /ALERT_CODES\.DRIVE_READY_FOLDER_MISSING/.test(c.body),
);

describe("worker/index.ts resolves DRIVE_READY_FOLDER_MISSING on the fall-through", () => {
  /** Offset of the `recordAlert` that RAISES DRIVE_READY_FOLDER_MISSING. */
  const raise = (() => {
    const re = /recordAlert\(\{[\s\S]*?\}\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      if (/ALERT_CODES\.DRIVE_READY_FOLDER_MISSING/.test(m[0])) {
        return { start: m.index, end: m.index + m[0].length };
      }
    }
    return null;
  })();

  it("still raises the alert it now clears", () => {
    expect(
      raise,
      "the DRIVE_READY_FOLDER_MISSING raise is gone — the resolve below it is " +
        "then clearing a row nothing files",
    ).not.toBeNull();
  });

  it("files exactly one per-folder resolve for the code", () => {
    expect(readyFolderCalls).toHaveLength(1);
    // Per folder, never global: the raise is scoped to this folder, so a
    // global source:code resolve would clear every other folder's row too.
    expect(readyFolderCalls[0].body).toMatch(/entityType:\s*"driveWatchFolder"/);
    expect(readyFolderCalls[0].body).toMatch(/entityId:\s*folder\.id/);
  });

  it("sits BELOW the fail-closed branch's `return`, not inside it", () => {
    // The whole guarantee. `resolveDriveImportFolderId` is re-tested on every
    // poll tick; reaching the line past the branch IS the proof that the config
    // is safe again. A folder still misconfigured returns inside the branch and
    // must never clear its own alert on the way out.
    const branchReturn = source.indexOf("return;", raise!.end);
    expect(
      branchReturn,
      "the fail-closed branch no longer returns — the resolve is then reachable " +
        "with an unsafe folder config",
    ).toBeGreaterThan(-1);
    expect(readyFolderCalls[0].index).toBeGreaterThan(branchReturn);
  });
});
