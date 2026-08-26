// @vitest-environment jsdom
/**
 * The toast auto-dismiss timer must not outlive its provider.
 *
 * WHY THIS TEST EXISTS. `ToastProvider` schedules a 4-second `setTimeout` per
 * toast to auto-dismiss it. Before the ref-tracked cleanup, that timer was
 * never cancelled, so unmounting the provider (or, in vitest, tearing down the
 * environment) left it armed. When it fired against a disposed jsdom it threw
 * `window is not defined` as an UNHANDLED REJECTION — not a test failure, but
 * `Errors 1 error` still exits 1, which is the #745 class this repo has
 * already been bitten by twice.
 *
 * The original sighting was load-dependent and did not reproduce on a quiet
 * machine. Fake timers make the same defect deterministic: mount, toast,
 * unmount before 4s, and assert nothing is still pending. This fails against
 * the un-cleaned provider and passes with the cleanup.
 *
 * Deliberately NOT mocking `@/lib/toast-context` — this is the one test that
 * must exercise the real provider.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { ToastProvider, useToast } from "@/lib/toast-context";

function Emitter() {
  const toast = useToast();
  return (
    <button type="button" onClick={() => toast.success("hi")}>
      emit
    </button>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ToastProvider auto-dismiss timer", () => {
  it("cancels every pending auto-dismiss timer on unmount", () => {
    vi.useFakeTimers();
    const { getByText, unmount } = render(
      <ToastProvider>
        <Emitter />
      </ToastProvider>,
    );

    const before = vi.getTimerCount();
    act(() => {
      getByText("emit").click();
      getByText("emit").click();
    });
    // Two toasts armed two timers; without them the test would pass vacuously.
    expect(vi.getTimerCount()).toBe(before + 2);

    unmount();

    // The whole point: nothing is left to fire into a torn-down tree.
    expect(vi.getTimerCount()).toBe(before);
  });

  it("still auto-dismisses after 4s while mounted", () => {
    vi.useFakeTimers();
    const { getByText, queryByText } = render(
      <ToastProvider>
        <Emitter />
      </ToastProvider>,
    );

    act(() => {
      getByText("emit").click();
    });
    // The cleanup must not have broken the feature it guards.
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(queryByText("emit")).not.toBeNull();
  });
});
