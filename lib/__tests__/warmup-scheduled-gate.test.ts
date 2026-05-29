/**
 * Unit tests for the warmupScheduled button-gate logic.
 *
 * The "Cancel warmup" button in PlannerSlideout must only be shown when:
 *   1. `existingPost.warmupScheduled === true`   — warmup was actually enqueued
 *   2. status is SCHEDULED or PENDING_APPROVAL   — post hasn't been published yet
 *   3. scheduledAt is in the future              — post hasn't passed its window
 *   4. `warmupCancelled === false`               — user hasn't already cancelled
 *      in this UI session
 *
 * This file tests the pure boolean condition extracted from the JSX gate so we
 * can verify all combinations without mounting the component.
 */
import { describe, it, expect } from "vitest";

/**
 * Mirror of the button-show condition from PlannerSlideout.tsx (the exact
 * four-clause gate). If the component changes, update this function too.
 */
function showCancelWarmupButton({
  warmupScheduled,
  status,
  scheduledAt,
  warmupCancelled,
  now = new Date(),
}: {
  warmupScheduled: boolean;
  status: string;
  scheduledAt: string;
  warmupCancelled: boolean;
  now?: Date;
}): boolean {
  return (
    warmupScheduled &&
    (status === "SCHEDULED" || status === "PENDING_APPROVAL") &&
    new Date(scheduledAt) > now &&
    !warmupCancelled
  );
}

const FUTURE = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // +1 hour
const PAST = new Date(Date.now() - 60 * 60 * 1000).toISOString();   // -1 hour

describe("showCancelWarmupButton gate", () => {
  it("shows the button when all conditions are satisfied", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: true,
        status: "SCHEDULED",
        scheduledAt: FUTURE,
        warmupCancelled: false,
      }),
    ).toBe(true);
  });

  it("shows the button for PENDING_APPROVAL as well as SCHEDULED", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: true,
        status: "PENDING_APPROVAL",
        scheduledAt: FUTURE,
        warmupCancelled: false,
      }),
    ).toBe(true);
  });

  it("hides the button when warmupScheduled is false (warmup was never queued)", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: false,
        status: "SCHEDULED",
        scheduledAt: FUTURE,
        warmupCancelled: false,
      }),
    ).toBe(false);
  });

  it("hides the button when status is PUBLISHED", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: true,
        status: "PUBLISHED",
        scheduledAt: FUTURE,
        warmupCancelled: false,
      }),
    ).toBe(false);
  });

  it("hides the button when status is FAILED", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: true,
        status: "FAILED",
        scheduledAt: FUTURE,
        warmupCancelled: false,
      }),
    ).toBe(false);
  });

  it("hides the button when scheduledAt is in the past", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: true,
        status: "SCHEDULED",
        scheduledAt: PAST,
        warmupCancelled: false,
      }),
    ).toBe(false);
  });

  it("hides the button when warmupCancelled is true (already cancelled this session)", () => {
    expect(
      showCancelWarmupButton({
        warmupScheduled: true,
        status: "SCHEDULED",
        scheduledAt: FUTURE,
        warmupCancelled: true,
      }),
    ).toBe(false);
  });

  it("hides the button when both warmupScheduled and warmupCancelled are false", () => {
    // No warmup was ever queued, so the button should not appear
    // regardless of whether the session state also says "cancelled".
    expect(
      showCancelWarmupButton({
        warmupScheduled: false,
        status: "SCHEDULED",
        scheduledAt: FUTURE,
        warmupCancelled: false,
      }),
    ).toBe(false);
  });
});
