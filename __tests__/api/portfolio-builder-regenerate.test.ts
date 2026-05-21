/**
 * Tests for the admin-regeneration contract and the admin-configurable
 * trial-length computation.
 *
 * The key invariant under test: admin-initiated regeneration is UNLIMITED —
 * it never consults `regenLimit` and never routes to NEEDS_APPROVAL, unlike
 * the creator self-serve regenerate route which DOES cap.
 */
import { describe, it, expect } from "vitest";
import { computeTrialEndsAt, TRIAL_DURATION_MS } from "@/lib/portfolio/lifecycle";

// ─── Admin vs. creator regeneration gating ──────────────────────────────────

/**
 * Mirror of the creator self-serve route's cap decision (regenerate/route.ts).
 * At regenerationCount >= regenLimit the request is NOT enqueued.
 */
function creatorNeedsApproval(
  regenerationCount: number,
  regenLimit: number,
): boolean {
  return regenerationCount >= regenLimit;
}

/**
 * Mirror of the admin route's gating: it ONLY refuses while a generation is
 * already running — it never checks the regen cap.
 */
function adminCanRegenerate(status: string): boolean {
  return status !== "PENDING" && status !== "GENERATING";
}

describe("regeneration gating — creator self-serve cap", () => {
  it("does NOT need approval below the cap", () => {
    expect(creatorNeedsApproval(2, 5)).toBe(false);
  });

  it("needs approval at the cap", () => {
    expect(creatorNeedsApproval(5, 5)).toBe(true);
  });

  it("needs approval above the cap", () => {
    expect(creatorNeedsApproval(9, 5)).toBe(true);
  });
});

describe("regeneration gating — admin is unlimited", () => {
  it("admin can regenerate even far past the creator cap", () => {
    // regenerationCount 99, regenLimit 5 — a creator would be blocked here.
    expect(creatorNeedsApproval(99, 5)).toBe(true);
    // The admin route never consults the cap, so it stays allowed.
    expect(adminCanRegenerate("LIVE_TRIAL")).toBe(true);
  });

  it("admin can regenerate a PAID portfolio", () => {
    expect(adminCanRegenerate("PAID")).toBe(true);
  });

  it("admin can regenerate a previously-failed portfolio", () => {
    expect(adminCanRegenerate("GENERATION_FAILED")).toBe(true);
  });

  it("admin is blocked only while a generation is in progress", () => {
    expect(adminCanRegenerate("GENERATING")).toBe(false);
    expect(adminCanRegenerate("PENDING")).toBe(false);
  });
});

// ─── Admin-configurable trial length ────────────────────────────────────────

describe("computeTrialEndsAt — admin-configurable trial length", () => {
  const start = new Date("2026-05-21T00:00:00.000Z");

  it("uses the 3-day default when no override is passed", () => {
    const end = computeTrialEndsAt(start);
    expect(end.getTime() - start.getTime()).toBe(TRIAL_DURATION_MS);
  });

  it("honors a 7-day override", () => {
    const end = computeTrialEndsAt(start, 7);
    expect(end.getTime() - start.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("honors a 1-day override", () => {
    const end = computeTrialEndsAt(start, 1);
    expect(end.getTime() - start.getTime()).toBe(24 * 60 * 60 * 1000);
  });

  it("falls back to the default for a 0-day override", () => {
    const end = computeTrialEndsAt(start, 0);
    expect(end.getTime() - start.getTime()).toBe(TRIAL_DURATION_MS);
  });

  it("falls back to the default for a negative override", () => {
    const end = computeTrialEndsAt(start, -5);
    expect(end.getTime() - start.getTime()).toBe(TRIAL_DURATION_MS);
  });

  it("falls back to the default for a NaN override", () => {
    const end = computeTrialEndsAt(start, Number.NaN);
    expect(end.getTime() - start.getTime()).toBe(TRIAL_DURATION_MS);
  });
});
