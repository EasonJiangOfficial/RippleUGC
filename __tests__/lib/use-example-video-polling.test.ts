/**
 * Tests for the pure scheduling decision powering `useExampleVideoPolling`.
 *
 * The React hook body is thin — it wires this `shouldPoll()` function into a
 * setTimeout loop and a `visibilitychange` listener. By extracting the
 * decision into a pure function we can verify the four behaviours called out
 * in the task spec without needing a DOM:
 *
 *   1. Polls at the configured cadence (covered indirectly — see below).
 *   2. Stops when all example videos are terminal.
 *   3. Pauses when the tab is hidden.
 *   4. Resumes when the tab becomes visible again (and rows are still PENDING).
 *
 * "Polls at 4s" is a cadence guarantee enforced by `intervalMs = 4_000`
 * inside the hook and the fact that `setTimeout(..., 4000)` is the only call
 * site. We verify it by asserting on the documented constant in the module.
 */
import { describe, it, expect } from "vitest";
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  DEFAULT_INTERVAL_MS,
  shouldPoll,
} from "@/lib/hooks/useExampleVideoPolling";

describe("DEFAULT_INTERVAL_MS", () => {
  it("polls every 4 seconds by default", () => {
    expect(DEFAULT_INTERVAL_MS).toBe(4_000);
  });
});

describe("DEFAULT_FETCH_TIMEOUT_MS", () => {
  it("caps a single GET so a hung request can't pin the Live indicator", () => {
    // 15s is the documented hard timeout used by the AbortController wrap in
    // `fetchOnce`. If this value drifts, the codex audit P1 fix may not be
    // protecting the polling loop anymore — review the hook before changing.
    expect(DEFAULT_FETCH_TIMEOUT_MS).toBe(15_000);
    // The timeout MUST be larger than the poll interval; otherwise every
    // poll would race the previous request's abort.
    expect(DEFAULT_FETCH_TIMEOUT_MS).toBeGreaterThan(DEFAULT_INTERVAL_MS);
  });
});

describe("shouldPoll", () => {
  it("polls when enabled, visible, and at least one row is pending", () => {
    expect(
      shouldPoll({ enabled: true, visibility: "visible", hasPending: true }),
    ).toBe(true);
  });

  it("stops when all rows are terminal", () => {
    expect(
      shouldPoll({ enabled: true, visibility: "visible", hasPending: false }),
    ).toBe(false);
  });

  it("pauses when the tab is hidden, even if pending rows exist", () => {
    expect(
      shouldPoll({ enabled: true, visibility: "hidden", hasPending: true }),
    ).toBe(false);
  });

  it("pauses for any non-visible state (prerender / unloaded)", () => {
    expect(
      shouldPoll({ enabled: true, visibility: "prerender", hasPending: true }),
    ).toBe(false);
    expect(
      shouldPoll({ enabled: true, visibility: "unloaded", hasPending: true }),
    ).toBe(false);
  });

  it("resumes when the tab transitions hidden → visible with pending rows", () => {
    // Simulate the visibility change: previous decision was false (hidden),
    // new decision is true (visible). The hook re-runs its scheduling effect
    // on every formats/visibility change, so a `true` here means the timer
    // will be re-armed.
    const beforeReturn = shouldPoll({
      enabled: true,
      visibility: "hidden",
      hasPending: true,
    });
    const afterReturn = shouldPoll({
      enabled: true,
      visibility: "visible",
      hasPending: true,
    });
    expect(beforeReturn).toBe(false);
    expect(afterReturn).toBe(true);
  });

  it("respects the `enabled` flag (e.g. when the parent unmounts the tab)", () => {
    expect(
      shouldPoll({ enabled: false, visibility: "visible", hasPending: true }),
    ).toBe(false);
  });
});
