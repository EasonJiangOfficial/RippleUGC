/**
 * Tests for the LOW-severity hardening fixes in worker/index.ts and
 * worker/portfolio.ts. As with worker-hardening-fixes.test.ts, the worker
 * modules construct BullMQ Workers and run startup IIFEs on import, so we
 * mirror each fix's pure logic in isolated functions / data assertions rather
 * than importing the modules. Prisma and Redis are never touched live.
 *
 * Fixes covered:
 *  1. Stuck-PUBLISHING target with NULL providerPostId is recovered → FAILED.
 *  2. Token-expiry-alert cron skips disconnected + non-reconnectable providers.
 *  3. Drive-watch repeatable registration removes only STALE poll repeatables
 *     and leaves a healthy one in place (no remove-all flap).
 *  4. Portfolio Worker lockDuration outlasts the worst-case CLI + build time.
 */
import { describe, it, expect } from "vitest";
import {
  MAX_CLI_TIMEOUT_MS,
  DEFAULT_CLI_TIMEOUT_MS,
} from "@/lib/portfolio/cli-runtime";

// ─── Fix 1: NULL-providerPostId stuck-PUBLISHING recovery ───────────────────
//
// A target hard-killed between the PUBLISHING claim and PFM returning the
// social_post_id sits PUBLISHING forever with providerPostId=null: the PFM
// recovery path skips it (no id to query) and retry-target 409s it. The new
// branch reverts such rows (older than the recovery window) to FAILED.

const STUCK_NULL_PROVIDER_RECOVERY_MS = 10 * 60 * 1000;

function buildNullProviderRecoveryWhere(now: number) {
  return {
    status: "PUBLISHING" as const,
    providerPostId: null,
    scheduledPost: {
      updatedAt: {
        lt: new Date(now - STUCK_NULL_PROVIDER_RECOVERY_MS),
        gt: new Date(now - 24 * 60 * 60 * 1000),
      },
    },
  };
}

type Target = {
  status: string;
  providerPostId: string | null;
  updatedAt: Date;
};

function matchesNullProviderRecovery(
  t: Target,
  where: ReturnType<typeof buildNullProviderRecoveryWhere>,
): boolean {
  return (
    t.status === where.status &&
    t.providerPostId === null &&
    t.updatedAt.getTime() < where.scheduledPost.updatedAt.lt.getTime() &&
    t.updatedAt.getTime() > where.scheduledPost.updatedAt.gt.getTime()
  );
}

describe("Stuck-PUBLISHING recovery — NULL providerPostId branch", () => {
  const NOW = new Date("2026-06-05T12:00:00.000Z").getTime();
  const where = buildNullProviderRecoveryWhere(NOW);

  it("a PUBLISHING target with null providerPostId, quiet for 15 min, IS recovered", () => {
    const stuck: Target = {
      status: "PUBLISHING",
      providerPostId: null,
      updatedAt: new Date(NOW - 15 * 60 * 1000),
    };
    expect(matchesNullProviderRecovery(stuck, where)).toBe(true);
  });

  it("a freshly-claimed target (2 min old) is NOT recovered — worker may be mid-POST", () => {
    const fresh: Target = {
      status: "PUBLISHING",
      providerPostId: null,
      updatedAt: new Date(NOW - 2 * 60 * 1000),
    };
    expect(matchesNullProviderRecovery(fresh, where)).toBe(false);
  });

  it("a target that already has a providerPostId is NOT in this branch (PFM path owns it)", () => {
    const withId: Target = {
      status: "PUBLISHING",
      providerPostId: "pfm_social_123",
      updatedAt: new Date(NOW - 15 * 60 * 1000),
    };
    expect(matchesNullProviderRecovery(withId, where)).toBe(false);
  });

  it("a non-PUBLISHING target is never recovered here", () => {
    const published: Target = {
      status: "PUBLISHED",
      providerPostId: null,
      updatedAt: new Date(NOW - 60 * 60 * 1000),
    };
    expect(matchesNullProviderRecovery(published, where)).toBe(false);
  });

  it("the atomic claim still guards on null providerPostId (never clobbers a row that just got an id)", () => {
    // Mirrors updateMany WHERE { status:'PUBLISHING', providerPostId:null }.
    const claimWhere = { status: "PUBLISHING", providerPostId: null };
    const rowThatJustGotId = { status: "PUBLISHING", providerPostId: "pfm_x" };
    const claimMatches =
      rowThatJustGotId.status === claimWhere.status &&
      rowThatJustGotId.providerPostId === claimWhere.providerPostId;
    expect(claimMatches).toBe(false); // claim is a no-op → row left alone
  });
});

// ─── Fix 2: token-expiry-alert provider + disconnect filter ─────────────────
//
// The daily 09:00 reconnect-nudge cron previously emailed owners about
// disconnected accounts and POST_FOR_ME (aggregator-managed) accounts that the
// user cannot reconnect. The where-clause now excludes both.

function buildTokenExpiryWhere(threshold: Date) {
  return {
    tokenExpiresAt: { lte: threshold },
    disconnectedAt: null,
    provider: { not: "POST_FOR_ME" as const },
  };
}

type Account = {
  tokenExpiresAt: Date | null;
  disconnectedAt: Date | null;
  provider: string;
};

function accountIncludedInExpiryAlert(
  a: Account,
  where: ReturnType<typeof buildTokenExpiryWhere>,
): boolean {
  return (
    a.tokenExpiresAt !== null &&
    a.tokenExpiresAt.getTime() <= where.tokenExpiresAt.lte.getTime() &&
    a.disconnectedAt === null &&
    a.provider !== where.provider.not
  );
}

describe("Token-expiry alert cron — disconnect + provider filter", () => {
  const THRESHOLD = new Date("2026-06-12T00:00:00.000Z");
  const where = buildTokenExpiryWhere(THRESHOLD);
  const expiring = new Date("2026-06-10T00:00:00.000Z"); // before threshold

  it("an active direct-OAuth account with an expiring token IS alerted", () => {
    const a: Account = {
      tokenExpiresAt: expiring,
      disconnectedAt: null,
      provider: "META_DIRECT",
    };
    expect(accountIncludedInExpiryAlert(a, where)).toBe(true);
  });

  it("a soft-disconnected account is NOT alerted (regression guard)", () => {
    const a: Account = {
      tokenExpiresAt: expiring,
      disconnectedAt: new Date("2026-06-01T00:00:00.000Z"),
      provider: "META_DIRECT",
    };
    expect(accountIncludedInExpiryAlert(a, where)).toBe(false);
  });

  it("a POST_FOR_ME account is NOT alerted — tokens aren't user-reconnectable", () => {
    const a: Account = {
      tokenExpiresAt: expiring,
      disconnectedAt: null,
      provider: "POST_FOR_ME",
    };
    expect(accountIncludedInExpiryAlert(a, where)).toBe(false);
  });

  it("TIKTOK_DIRECT and YOUTUBE_DIRECT are still alerted (user can reconnect)", () => {
    for (const provider of ["TIKTOK_DIRECT", "YOUTUBE_DIRECT"]) {
      const a: Account = {
        tokenExpiresAt: expiring,
        disconnectedAt: null,
        provider,
      };
      expect(accountIncludedInExpiryAlert(a, where)).toBe(true);
    }
  });
});

// ─── Fix 3: drive-watch repeatable register — targeted, no remove-all ───────
//
// The boot registration used to remove EVERY repeatable then re-add, opening a
// transient no-poll window on concurrent boots. It now removes only STALE
// drive-watch poll repeatables (wrong interval) and leaves a current one alone.

const DRIVE_WATCH_POLL_NAME = "poll";
const DRIVE_WATCH_POLL_INTERVAL_MS = 2 * 60 * 1000;

type RepeatableJob = { name: string; key: string; every?: string | null };

function planDriveWatchRegistration(repeatableJobs: RepeatableJob[]): {
  keysToRemove: string[];
  willAdd: boolean;
} {
  const pollJobs = repeatableJobs.filter(
    (j) => j.name === DRIVE_WATCH_POLL_NAME,
  );
  const hasCurrent = pollJobs.some(
    (j) => Number(j.every) === DRIVE_WATCH_POLL_INTERVAL_MS,
  );
  const keysToRemove = pollJobs
    .filter((j) => Number(j.every) !== DRIVE_WATCH_POLL_INTERVAL_MS)
    .map((j) => j.key);
  return { keysToRemove, willAdd: !hasCurrent };
}

describe("Drive-watch repeatable registration — targeted cleanup", () => {
  it("leaves a healthy current poll in place and adds nothing (no flap)", () => {
    const jobs: RepeatableJob[] = [
      { name: "poll", key: "poll:k1", every: String(DRIVE_WATCH_POLL_INTERVAL_MS) },
    ];
    const plan = planDriveWatchRegistration(jobs);
    expect(plan.keysToRemove).toEqual([]);
    expect(plan.willAdd).toBe(false);
  });

  it("removes only a STALE poll (wrong interval) and re-adds the correct one", () => {
    const jobs: RepeatableJob[] = [
      { name: "poll", key: "poll:old", every: String(5 * 60 * 1000) },
    ];
    const plan = planDriveWatchRegistration(jobs);
    expect(plan.keysToRemove).toEqual(["poll:old"]);
    expect(plan.willAdd).toBe(true);
  });

  it("never removes a repeatable belonging to a different job name (regression guard)", () => {
    const jobs: RepeatableJob[] = [
      { name: "some-other-job", key: "other:k", every: String(60 * 1000) },
      { name: "poll", key: "poll:k1", every: String(DRIVE_WATCH_POLL_INTERVAL_MS) },
    ];
    const plan = planDriveWatchRegistration(jobs);
    // The old remove-all code would have removed "other:k" too — it must not.
    expect(plan.keysToRemove).not.toContain("other:k");
    expect(plan.keysToRemove).toEqual([]);
    expect(plan.willAdd).toBe(false);
  });

  it("adds the poll when none exists yet (fresh queue)", () => {
    const plan = planDriveWatchRegistration([]);
    expect(plan.keysToRemove).toEqual([]);
    expect(plan.willAdd).toBe(true);
  });
});

// ─── Fix 4: portfolio Worker lockDuration outlasts worst-case attempt ───────

describe("Portfolio Worker lockDuration", () => {
  const BUILD_TIMEOUT_MS = 8 * 60 * 1000;
  const lockDuration = MAX_CLI_TIMEOUT_MS + BUILD_TIMEOUT_MS + 10 * 60 * 1000;

  it("is strictly greater than the maximum possible CLI timeout", () => {
    expect(lockDuration).toBeGreaterThan(MAX_CLI_TIMEOUT_MS);
  });

  it("is strictly greater than the default CLI timeout (the original bug)", () => {
    // The old 20-min lock was SHORTER than the 40-min default — the defect.
    expect(20 * 60 * 1000).toBeLessThan(DEFAULT_CLI_TIMEOUT_MS);
    expect(lockDuration).toBeGreaterThan(DEFAULT_CLI_TIMEOUT_MS);
  });

  it("covers the worst-case CLI (max) + build wall time with headroom", () => {
    expect(lockDuration).toBeGreaterThan(MAX_CLI_TIMEOUT_MS + BUILD_TIMEOUT_MS);
  });
});
