/**
 * Pure-logic tests for worker/index.ts helpers that cannot be imported
 * directly (the module constructs BullMQ Workers + runs startup IIFEs on
 * import — see worker-guards.test.ts / worker-hardening-fixes.test.ts for the
 * established convention). We mirror each helper's exact where-clause / filter
 * logic in an isolated pure function and pin its boundaries adversarially.
 *
 * Covered:
 *  1. recoverStuckPublishingTargets — the providerPostId-present sweep
 *     (>3min stale, <24h floor, providerPostId NOT null).
 *  2. recoverStuckPublishingTargetsWithoutProviderId — the null-providerPostId
 *     sweep (>10min stale, <24h floor, providerPostId IS null) + its atomic
 *     re-claim guard (only flip from PUBLISHING && still-null id).
 *  3. post-reminder worker — stale-guard (status must be SCHEDULED +
 *     emailOnPostReminder) + target dedup by platform:username.
 *
 * Constants below are copied verbatim from worker/index.ts; if the source
 * changes these, the mirrored tests will (correctly) need updating.
 */
import { describe, it, expect } from "vitest";

const DAY_MS = 24 * 60 * 60 * 1000;
const STUCK_PROVIDER_PRESENT_STALE_MS = 3 * 60 * 1000; // recoverStuckPublishingTargets
const STUCK_NULL_PROVIDER_RECOVERY_MS = 10 * 60 * 1000; // …WithoutProviderId

// ─── 1. providerPostId-present sweep where-clause ───────────────────────────

interface TargetRow {
  id: string;
  status: string;
  providerPostId: string | null;
  postUpdatedAt: Date;
}

function matchesProviderPresentSweep(t: TargetRow, now: number): boolean {
  const staleBefore = new Date(now - STUCK_PROVIDER_PRESENT_STALE_MS);
  const dayFloor = new Date(now - DAY_MS);
  return (
    t.status === "PUBLISHING" &&
    t.providerPostId !== null &&
    t.postUpdatedAt.getTime() < staleBefore.getTime() &&
    t.postUpdatedAt.getTime() > dayFloor.getTime()
  );
}

describe("recoverStuckPublishingTargets — providerPostId-present sweep", () => {
  const NOW = new Date("2026-06-06T12:00:00.000Z").getTime();

  it("matches a PUBLISHING target with an id that's been quiet 4 minutes", () => {
    expect(
      matchesProviderPresentSweep(
        { id: "t1", status: "PUBLISHING", providerPostId: "pid-1", postUpdatedAt: new Date(NOW - 4 * 60 * 1000) },
        NOW,
      ),
    ).toBe(true);
  });

  it("does NOT match a fresh target updated 2 minutes ago (likely actively polling)", () => {
    expect(
      matchesProviderPresentSweep(
        { id: "t1", status: "PUBLISHING", providerPostId: "pid-1", postUpdatedAt: new Date(NOW - 2 * 60 * 1000) },
        NOW,
      ),
    ).toBe(false);
  });

  it("does NOT match a NULL-providerPostId row (that's the other sweep's job)", () => {
    expect(
      matchesProviderPresentSweep(
        { id: "t1", status: "PUBLISHING", providerPostId: null, postUpdatedAt: new Date(NOW - 30 * 60 * 1000) },
        NOW,
      ),
    ).toBe(false);
  });

  it("does NOT match a row older than the 24h floor (abandoned — left for manual cleanup)", () => {
    expect(
      matchesProviderPresentSweep(
        { id: "t1", status: "PUBLISHING", providerPostId: "pid-1", postUpdatedAt: new Date(NOW - 25 * 60 * 60 * 1000) },
        NOW,
      ),
    ).toBe(false);
  });

  it("does NOT match a non-PUBLISHING status even when stale", () => {
    expect(
      matchesProviderPresentSweep(
        { id: "t1", status: "PUBLISHED", providerPostId: "pid-1", postUpdatedAt: new Date(NOW - 30 * 60 * 1000) },
        NOW,
      ),
    ).toBe(false);
  });

  it("BOUNDARY: exactly at the 3-min cutoff is NOT stale (strict less-than)", () => {
    // where uses `lt`, so updatedAt === staleBefore must NOT match.
    expect(
      matchesProviderPresentSweep(
        { id: "t1", status: "PUBLISHING", providerPostId: "pid-1", postUpdatedAt: new Date(NOW - STUCK_PROVIDER_PRESENT_STALE_MS) },
        NOW,
      ),
    ).toBe(false);
  });
});

// ─── 2. null-providerPostId sweep where-clause + atomic claim ───────────────

function matchesNullProviderSweep(t: TargetRow, now: number): boolean {
  const cutoff = new Date(now - STUCK_NULL_PROVIDER_RECOVERY_MS);
  const dayFloor = new Date(now - DAY_MS);
  return (
    t.status === "PUBLISHING" &&
    t.providerPostId === null &&
    t.postUpdatedAt.getTime() < cutoff.getTime() &&
    t.postUpdatedAt.getTime() > dayFloor.getTime()
  );
}

// Mirrors the atomic re-claim: updateMany where { id, status: PUBLISHING,
// providerPostId: null } → only flips a row that is STILL PUBLISHING with a
// STILL-null id, so a worker that just recorded an id mid-POST is never reverted.
function nullSweepClaimWins(current: { status: string; providerPostId: string | null }): boolean {
  return current.status === "PUBLISHING" && current.providerPostId === null;
}

describe("recoverStuckPublishingTargetsWithoutProviderId — null-id sweep", () => {
  const NOW = new Date("2026-06-06T12:00:00.000Z").getTime();

  it("matches a null-id PUBLISHING target quiet for 12 minutes", () => {
    expect(
      matchesNullProviderSweep(
        { id: "t1", status: "PUBLISHING", providerPostId: null, postUpdatedAt: new Date(NOW - 12 * 60 * 1000) },
        NOW,
      ),
    ).toBe(true);
  });

  it("does NOT match at 8 minutes — null-id grace window is LONGER (10min) than the id-present one (3min)", () => {
    // Critical asymmetry: with an id we can ask PFM after 3 min; with no id we
    // must wait 10 min to be sure the worker really died mid-POST.
    const row: TargetRow = { id: "t1", status: "PUBLISHING", providerPostId: null, postUpdatedAt: new Date(NOW - 8 * 60 * 1000) };
    expect(matchesNullProviderSweep(row, NOW)).toBe(false);
    // …yet the id-present sweep would have matched the same age (>3min) — proving
    // the two cutoffs are genuinely different.
    expect(
      matchesProviderPresentSweep(
        { ...row, providerPostId: "pid" },
        NOW,
      ),
    ).toBe(true);
  });

  it("does NOT match a row WITH a providerPostId (id-present sweep handles it)", () => {
    expect(
      matchesNullProviderSweep(
        { id: "t1", status: "PUBLISHING", providerPostId: "pid", postUpdatedAt: new Date(NOW - 30 * 60 * 1000) },
        NOW,
      ),
    ).toBe(false);
  });

  it("does NOT match past the 24h floor", () => {
    expect(
      matchesNullProviderSweep(
        { id: "t1", status: "PUBLISHING", providerPostId: null, postUpdatedAt: new Date(NOW - 26 * 60 * 60 * 1000) },
        NOW,
      ),
    ).toBe(false);
  });

  it("atomic claim WINS only when the row is still PUBLISHING and still null-id", () => {
    expect(nullSweepClaimWins({ status: "PUBLISHING", providerPostId: null })).toBe(true);
  });

  it("atomic claim LOSES when a worker just recorded a providerPostId (mid-POST race) — never reverted", () => {
    expect(nullSweepClaimWins({ status: "PUBLISHING", providerPostId: "just-set" })).toBe(false);
  });

  it("atomic claim LOSES when the row already left PUBLISHING (already PUBLISHED)", () => {
    expect(nullSweepClaimWins({ status: "PUBLISHED", providerPostId: null })).toBe(false);
  });
});

// ─── 3. post-reminder worker stale-guard + target dedup ─────────────────────

type ReminderPlatform = "INSTAGRAM" | "TIKTOK" | "YOUTUBE";

interface ReminderPost {
  status: string;
  user: { email: string | null; emailOnPostReminder: boolean } | null;
}

// Mirrors: `if (!post || post.status !== "SCHEDULED") return; if
// (!post.user?.email || !post.user.emailOnPostReminder) return;`
function shouldSendReminder(post: ReminderPost | null): boolean {
  if (!post || post.status !== "SCHEDULED") return false;
  if (!post.user?.email || !post.user.emailOnPostReminder) return false;
  return true;
}

// Mirrors the dedup: drop null accounts, dedupe by `${platform}:${username}`.
function dedupeReminderAccounts(
  raw: Array<{ platform: ReminderPlatform; username: string } | null>,
): Array<{ platform: ReminderPlatform; username: string }> {
  const seen = new Set<string>();
  return raw
    .filter((a): a is { platform: ReminderPlatform; username: string } => a != null)
    .filter((a) => {
      const key = `${a.platform}:${a.username}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

describe("post-reminder — stale-guard", () => {
  const baseUser = { email: "u@example.com", emailOnPostReminder: true };

  it("sends when SCHEDULED + email present + reminders enabled", () => {
    expect(shouldSendReminder({ status: "SCHEDULED", user: baseUser })).toBe(true);
  });

  it("skips a post that's no longer SCHEDULED (cancelled / published / rescheduled)", () => {
    expect(shouldSendReminder({ status: "PUBLISHED", user: baseUser })).toBe(false);
    expect(shouldSendReminder({ status: "CANCELLED", user: baseUser })).toBe(false);
    expect(shouldSendReminder({ status: "PUBLISHING", user: baseUser })).toBe(false);
  });

  it("skips a deleted post (findUnique returned null)", () => {
    expect(shouldSendReminder(null)).toBe(false);
  });

  it("skips when the user opted out of post reminders (emailOnPostReminder false)", () => {
    expect(
      shouldSendReminder({ status: "SCHEDULED", user: { ...baseUser, emailOnPostReminder: false } }),
    ).toBe(false);
  });

  it("skips when the user has no email address", () => {
    expect(
      shouldSendReminder({ status: "SCHEDULED", user: { email: null, emailOnPostReminder: true } }),
    ).toBe(false);
  });

  it("skips when the user relation is null", () => {
    expect(shouldSendReminder({ status: "SCHEDULED", user: null })).toBe(false);
  });
});

describe("post-reminder — target dedup", () => {
  it("collapses duplicate platform+username targets to a single account", () => {
    const out = dedupeReminderAccounts([
      { platform: "TIKTOK", username: "eason" },
      { platform: "TIKTOK", username: "eason" }, // dup
      { platform: "INSTAGRAM", username: "eason" }, // different platform, kept
    ]);
    expect(out).toEqual([
      { platform: "TIKTOK", username: "eason" },
      { platform: "INSTAGRAM", username: "eason" },
    ]);
  });

  it("same username on two platforms is NOT a duplicate (key includes platform)", () => {
    const out = dedupeReminderAccounts([
      { platform: "TIKTOK", username: "x" },
      { platform: "YOUTUBE", username: "x" },
    ]);
    expect(out).toHaveLength(2);
  });

  it("drops null connectedAccount entries before deduping", () => {
    const out = dedupeReminderAccounts([
      null,
      { platform: "TIKTOK", username: "x" },
      null,
    ]);
    expect(out).toEqual([{ platform: "TIKTOK", username: "x" }]);
  });

  it("an all-null / empty list yields an empty result (caller then no-ops the send)", () => {
    expect(dedupeReminderAccounts([])).toEqual([]);
    expect(dedupeReminderAccounts([null, null])).toEqual([]);
  });
});
