/**
 * SOURCE guards over the REAL worker/index.ts for the 2026-07-30 cross-review
 * findings F17/F18/F19 (codex GPT-5.6).
 *
 * WHY SOURCE ASSERTIONS. worker/index.ts registers BullMQ Workers and cron
 * schedules at module top level, so it cannot be imported into a test process;
 * the repo's existing worker suites therefore MIRROR its blocks
 * (drive-import-tx-cleanup.test.ts, drive-watch-archived-skip.test.ts,
 * drive-slot-fill.test.ts). A mirror proves the LOGIC but not that the shipped
 * file still has that logic — which is exactly how F18 shipped: the F15 fix
 * added a lock whose NAME differed from the other call site's, so the two
 * excluded nothing. These regex guards pin the shipped file itself. Same
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const WORKER_PATH = path.resolve(__dirname, "..", "index.ts");
const raw = readFileSync(WORKER_PATH, "utf8");

/** Source with comment lines stripped, so a guard can never pass on prose. */
const code = raw
  .split("\n")
  .filter((line) => {
    const t = line.trim();
    return (
      !t.startsWith("//") &&
      !t.startsWith("*") &&
      !t.startsWith("/*") &&
      !t.startsWith("/**")
    );
  })
  .join("\n");

describe("F18 — the destructive Drive target-less sweep is single-flight fleet-wide", () => {
  it("calls recoverDriveTargetlessShells from exactly two sites, each inside a cron lock", () => {
    const callSites = code.match(/recoverDriveTargetlessShells\(\)/g) ?? [];
    expect(callSites).toHaveLength(2);
  });

  it("guards BOTH call sites with the SAME lock name — two different names exclude nothing", () => {
    // For each destructive-sweep call, walk BACKWARD to the nearest enclosing
    // safeWithCronLock( and read its lock-name argument. (Scanning backward,
    // rather than matching forward across the file, is what stops the regex
    // from picking up the unrelated "scheduled-overdue-recovery" lock that
    // wraps the whole recurring tick.)
    const lockNames: string[] = [];
    const callRe = /recoverDriveTargetlessShells\(\)/g;
    for (let m = callRe.exec(code); m; m = callRe.exec(code)) {
      const before = code.slice(0, m.index);
      const openIdx = before.lastIndexOf("safeWithCronLock(");
      expect(openIdx).toBeGreaterThan(-1);
      const arg = /safeWithCronLock\(\s*([A-Za-z_$][\w$]*|"[^"]+")\s*,/.exec(
        code.slice(openIdx),
      );
      expect(arg).not.toBeNull();
      lockNames.push(arg![1]);
    }

    expect(lockNames).toHaveLength(2);
    expect(new Set(lockNames).size).toBe(1);
    // And it must be the shared constant, not a bare string literal per site.
    expect(lockNames[0]).toBe("DESTRUCTIVE_SWEEP_LOCK");
  });

  it("no longer uses the F15 boot-only lock name that excluded nothing", () => {
    expect(code).not.toContain("drive-targetless-recovery-boot");
  });

  it("defines the shared lock name and TTL as single constants", () => {
    expect(code).toMatch(
      /const DESTRUCTIVE_SWEEP_LOCK = "drive-targetless-recovery";/,
    );
    expect(code).toMatch(/const DESTRUCTIVE_SWEEP_LOCK_TTL_MS = 5 \* 60 \* 1000;/);
  });
});

describe("F17 — the drive-import cleanup confirms the rollback before compensating", () => {
  /**
   * The tx-failure catch block: from the commit-witness read (its first
   * statement) through the `return null;` that ends it.
   */
  // Computed lazily (not at collection time) so a missing witness read fails the
  // individual guards instead of aborting the whole file's collection.
  const catchBlock = (): string => {
    const start = code.indexOf("const committed = await prisma.scheduledPost");
    if (start === -1) return "";
    return code.slice(start, code.indexOf("return null;", start));
  };

  it("reads a commit witness (a ScheduledPost pointing at the pre-created Video) in the catch", () => {
    expect(code).toMatch(
      /findFirst\(\{\s*where:\s*\{\s*videoId:\s*video\.id\s*\}\s*\}\)/,
    );
  });

  it("performs the video delete ONLY under a negative, non-throwing witness", () => {
    // Ordering INSIDE the catch block; other callers use the same helper but
    // do not establish this unknown-commit witness boundary.
    const iWitness = catchBlock().indexOf("where: { videoId: video.id }");
    const iUnverified = catchBlock().indexOf(
      "const unverified = committed === undefined;",
    );
    const iDelete = catchBlock().indexOf(
      "await cleanupUncommittedDriveVideo(",
    );
    expect(iWitness).toBeGreaterThan(-1);
    expect(iUnverified).toBeGreaterThan(iWitness);
    expect(iDelete).toBeGreaterThan(iUnverified);
    // Exactly one cleanup call, inside the negative-witness guard, scoped to
    // this upload. The helper separately locks/rechecks references before delete.
    expect(catchBlock().match(/await cleanupUncommittedDriveVideo\(/g)).toHaveLength(1);
    expect(catchBlock()).toMatch(/if \(!unverified\) \{\s*await cleanupUncommittedDriveVideo\(\s*\{ id: video\.id, userId: folder\.userId, storagePath \},\s*deleteStorageObject,\s*\);\s*\}/);
    expect(catchBlock()).not.toContain("prisma.video.delete(");
    expect(catchBlock()).not.toContain("await deleteStorageObject(");
  });

  it("adopts a committed post instead of deleting it", () => {
    expect(catchBlock()).toMatch(/if \(committed\) \{[\s\S]*return committed;/);
    expect(catchBlock()).toContain("committed-adopted");
    expect(catchBlock()).toContain("unverified-left-in-place");
  });
});

describe("F19 — a benign 409 retry conflict is not an ERROR log", () => {
  it("classifies status 409 as a benign conflict", () => {
    expect(code).toMatch(/const benignConflict = result\.status === 409;/);
  });

  it("downgrades the log level and drops the 'Retry failed' wording for 409s", () => {
    expect(code).toMatch(/level: benignConflict \? "INFO" : "ERROR"/);
    expect(code).toMatch(/benignConflict\s*\n?\s*\? `Retry skipped for target /);
  });

  it("still records genuine failures (non-409) as ERROR with the original wording", () => {
    expect(code).toMatch(/: `Retry failed for target \$\{targetId\}/);
  });

  /**
   * Behavioural mirror of the shipped classification, exercised against EVERY
   * `{ ok: false }` status `retryPublishTarget` can actually return
   * (lib/posts/retry-publish.ts). Every 409 it produces is an expected
   * concurrency/idempotency outcome — most importantly "target is
   * PUBLISHING/PUBLISHED", i.e. the FIRST of two rapid retries published fine
   * and the second lost the atomic claim. Logging that as ERROR wrote "Retry
   * failed" into the creator-visible post timeline for a target that published.
   */
  describe("classification over retryPublishTarget's real statuses", () => {
    const logFor = (status: number, error: string, targetId = "tgt-1") => {
      const benignConflict = status === 409;
      return {
        level: benignConflict ? "INFO" : "ERROR",
        message: benignConflict
          ? `Retry skipped for target ${targetId}: ${error} (status ${status})`
          : `Retry failed for target ${targetId}: ${error} (status ${status})`,
      };
    };

    it.each([
      [409, "Target is PUBLISHED. Only FAILED targets can be retried"],
      [409, "This target can no longer be retried (already published, cancelled, or retrying)."],
      [409, "Post for Me is still processing the previous attempt."],
      [409, "Post for Me accepted this post and is still finishing it"],
      [409, "This post's campaign was deleted."],
    ])("logs status %i (%s) as INFO, not a failure", (status, error) => {
      const log = logFor(status as number, error as string);
      expect(log.level).toBe("INFO");
      expect(log.message).toContain("Retry skipped");
      expect(log.message).not.toContain("Retry failed");
    });

    it.each([
      [404, "Target not found"],
      [400, "Account is disconnected. Reconnect first."],
      [403, "Provider not eligible"],
      [429, "TikTok active-creator cap reached"],
      [500, "Unknown error"],
    ])("still logs status %i (%s) as ERROR", (status, error) => {
      const log = logFor(status as number, error as string);
      expect(log.level).toBe("ERROR");
      expect(log.message).toContain("Retry failed");
    });
  });
});
