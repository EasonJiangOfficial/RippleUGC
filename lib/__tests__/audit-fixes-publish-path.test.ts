/**
 * Tests for the publish-path idempotency + partial-publish fixes from the
 * 2026-05-21 audit pass.
 *
 *   - architecture P0-1 / scenarios P0-1: atomic claim semantics — a claim
 *     `updateMany` with count 0 must abort the publish.
 *   - scenarios P1-2: a multi-target publish where some targets succeed and
 *     some fail must resolve to PARTIALLY_PUBLISHED, not FAILED.
 *
 * These mirror the pure decision logic in worker/index.ts so it can be
 * exercised without a BullMQ worker or a database.
 */
import { describe, it, expect } from "vitest";

// ─── Atomic-claim decision (worker/index.ts) ─────────────────────────────────

/** True when the worker should proceed after an atomic claim updateMany. */
function shouldProceedAfterClaim(claimCount: number): boolean {
  return claimCount > 0;
}

/** True when a per-target claim succeeded (FAILED|SCHEDULED → PUBLISHING). */
function shouldPublishTarget(targetClaimCount: number): boolean {
  return targetClaimCount > 0;
}

// ─── Final post-status decision (worker/index.ts) ────────────────────────────

type FinalStatus = "PUBLISHED" | "PARTIALLY_PUBLISHED" | "FAILED";

function computeFinalStatus(
  anyFailed: boolean,
  publishedCount: number,
): FinalStatus {
  if (!anyFailed) return "PUBLISHED";
  return publishedCount > 0 ? "PARTIALLY_PUBLISHED" : "FAILED";
}

describe("publish path — atomic claim (architecture/scenarios P0-1)", () => {
  it("proceeds when the post claim updated exactly one row", () => {
    expect(shouldProceedAfterClaim(1)).toBe(true);
  });

  it("aborts when the post claim updated zero rows (another worker won the race)", () => {
    expect(shouldProceedAfterClaim(0)).toBe(false);
  });

  it("publishes a target only when its claim succeeded", () => {
    expect(shouldPublishTarget(1)).toBe(true);
  });

  it("skips a target whose claim updated zero rows (already in-flight)", () => {
    // A target already PUBLISHING was claimed by a prior attempt that may
    // have posted upstream — re-posting would create a duplicate live video.
    expect(shouldPublishTarget(0)).toBe(false);
  });
});

describe("publish path — partial publish status (scenarios P1-2)", () => {
  it("all targets succeed → PUBLISHED", () => {
    expect(computeFinalStatus(false, 3)).toBe("PUBLISHED");
  });

  it("some succeed, some fail → PARTIALLY_PUBLISHED", () => {
    expect(computeFinalStatus(true, 2)).toBe("PARTIALLY_PUBLISHED");
  });

  it("every target fails → FAILED", () => {
    expect(computeFinalStatus(true, 0)).toBe("FAILED");
  });

  it("a single-target post that fails → FAILED, never PARTIALLY_PUBLISHED", () => {
    expect(computeFinalStatus(true, 0)).toBe("FAILED");
  });

  it("auto-link runs for a partial publish only when 2+ targets went live", () => {
    const shouldAutoLink = (status: FinalStatus, publishedCount: number) =>
      (status === "PUBLISHED" || status === "PARTIALLY_PUBLISHED") &&
      publishedCount >= 2;
    expect(shouldAutoLink("PARTIALLY_PUBLISHED", 2)).toBe(true);
    expect(shouldAutoLink("PARTIALLY_PUBLISHED", 1)).toBe(false);
    expect(shouldAutoLink("FAILED", 0)).toBe(false);
  });
});

describe("publish path — provider eligibility guard (cross-feature P0-3)", () => {
  const DIRECT_PROVIDERS = ["META_DIRECT", "TIKTOK_DIRECT", "YOUTUBE_DIRECT"];

  /** Mirrors the worker guard: refuse a direct provider for a non-reviewer. */
  function isPublishAllowed(provider: string, adminRole: string | null): boolean {
    if (DIRECT_PROVIDERS.includes(provider) && adminRole !== "REVIEWER") {
      return false;
    }
    return true;
  }

  it("blocks a direct provider for a demoted (USER) account", () => {
    expect(isPublishAllowed("META_DIRECT", "USER")).toBe(false);
    expect(isPublishAllowed("TIKTOK_DIRECT", null)).toBe(false);
    expect(isPublishAllowed("YOUTUBE_DIRECT", "ADMIN")).toBe(false);
  });

  it("allows a direct provider for a reviewer", () => {
    expect(isPublishAllowed("META_DIRECT", "REVIEWER")).toBe(true);
  });

  it("always allows POST_FOR_ME regardless of role", () => {
    expect(isPublishAllowed("POST_FOR_ME", "USER")).toBe(true);
    expect(isPublishAllowed("POST_FOR_ME", null)).toBe(true);
  });
});
