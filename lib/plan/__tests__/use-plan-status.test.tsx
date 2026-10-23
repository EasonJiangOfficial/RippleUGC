// @vitest-environment jsdom
/**
 * usePlanStatusFetch — capped exponential-backoff retry for the shared
 * GET /api/user/plan fetch behind TrialGate and ReconcileGate.
 *
 * Mirrors lib/admin/__tests__/use-admin-impersonation.test.tsx's shape: same
 * 500ms -> 8s capped backoff, ~30s total budget. The paywall stays fail
 * CLOSED — a transient failure must never resolve to a definitive payload,
 * and a definitive answer (2xx or a non-retryable 4xx) must never be held up
 * behind a retry loop.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

let pathname = "/dashboard";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));

import { usePlanStatusFetch } from "@/lib/plan/use-plan-status";

const ok = (body: Record<string, unknown>) => ({
  ok: true,
  status: 200,
  json: async () => body,
});
const status = (code: number) => ({ ok: false, status: code });

const fetchMock = vi.fn();

beforeEach(() => {
  pathname = "/dashboard";
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("usePlanStatusFetch", () => {
  it("200 resolves immediately with the parsed payload, single fetch, no retries", async () => {
    fetchMock.mockResolvedValue(ok({ needsDecision: false }));
    const { result } = renderHook(() => usePlanStatusFetch(true));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.phase).toBe("resolved");
    expect(result.current.data).toEqual({ needsDecision: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // No backoff scheduled after a definitive answer.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a single 500 then 200 retries once and resolves (renders children in a consuming gate)", async () => {
    fetchMock
      .mockResolvedValueOnce(status(500))
      .mockResolvedValueOnce(ok({ needsDecision: false }));
    const { result } = renderHook(() => usePlanStatusFetch(true));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.phase).toBe("loading");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500); // base delay
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.phase).toBe("resolved");
    expect(result.current.data).toEqual({ needsDecision: false });
  });

  it("repeated 500s exhaust the ~30s budget and land on a terminal error (fail closed)", async () => {
    fetchMock.mockResolvedValue(status(500));
    const { result } = renderHook(() => usePlanStatusFetch(true));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.phase).toBe("loading");

    // Growing backoff: 500, 1000, 2000, 4000, 8000, 8000, 8000 (capped) ...
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    // Still loading -- NEVER coerced to a definitive resolved/error mid-budget.
    expect(result.current.phase).toBe("loading");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(6);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(7);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(8);

    // The 8th failure crosses the ~30s budget -> terminal error.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.phase).toBe("error");
    expect(result.current.data).toBeNull();

    // No further retries after the terminal state.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });

  it("429 is retried the same as a 5xx", async () => {
    fetchMock
      .mockResolvedValueOnce(status(429))
      .mockResolvedValueOnce(ok({ needsReconcile: false }));
    const { result } = renderHook(() => usePlanStatusFetch(true));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.phase).toBe("loading");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.phase).toBe("resolved");
  });

  it("thrown fetch (network error) is retried the same as a 5xx", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(ok({ needsDecision: false }));
    const { result } = renderHook(() => usePlanStatusFetch(true));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.phase).toBe("loading");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.phase).toBe("resolved");
  });

  it("401 is DEFINITIVE — fails immediately with NO retry", async () => {
    fetchMock.mockResolvedValue(status(401));
    const { result } = renderHook(() => usePlanStatusFetch(true));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.phase).toBe("error");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // No retry scheduled for a definitive 401 -- confirm no further fetch
    // even if we wait out what would have been the retry budget.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("403 is DEFINITIVE — fails immediately with NO retry", async () => {
    fetchMock.mockResolvedValue(status(403));
    const { result } = renderHook(() => usePlanStatusFetch(true));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.phase).toBe("error");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("404 is DEFINITIVE — fails immediately with NO retry", async () => {
    fetchMock.mockResolvedValue(status(404));
    const { result } = renderHook(() => usePlanStatusFetch(true));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.phase).toBe("error");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("unmount mid-backoff cancels cleanly -- no state update after unmount", async () => {
    fetchMock.mockResolvedValue(status(500));
    const { result, unmount } = renderHook(() => usePlanStatusFetch(true));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.phase).toBe("loading");

    unmount();

    // Advancing timers after unmount must not throw an act() warning or
    // trigger any further fetch -- the pending retryTimer was cleared.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("pathname change mid-backoff cancels the stale cycle and restarts fresh", async () => {
    fetchMock.mockResolvedValue(status(500));
    const { result, rerender } = renderHook(() => usePlanStatusFetch(true));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Navigate before the 500ms retry fires.
    pathname = "/other-page";
    rerender();
    expect(result.current.phase).toBe("loading");

    // The stale retry timer must NOT fire (it was cancelled) -- only the
    // fresh cycle's immediate attempt should fire, at t=0 of the new effect.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2); // one fresh attempt, not two

    // Confirm the old 500ms retry never separately fires on top.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3); // the NEW cycle's own retry
  });

  it("retry() after a terminal error restarts with a fresh backoff budget", async () => {
    fetchMock.mockResolvedValue(status(500));
    const { result } = renderHook(() => usePlanStatusFetch(true));

    // Burn the whole budget -> terminal error.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_500);
    });
    expect(result.current.phase).toBe("error");
    const callsAtError = fetchMock.mock.calls.length;

    // Server recovers; user hits "Try again".
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(ok({ needsDecision: false }));
    act(() => {
      result.current.retry();
    });
    expect(result.current.phase).toBe("loading");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.phase).toBe("resolved");
    expect(fetchMock).toHaveBeenCalledTimes(1); // fresh cycle, not resumed
    expect(callsAtError).toBeGreaterThan(1);
  });

  it("enabled=false never fetches (e.g. BRAND accounts skip the plan check)", async () => {
    const { result } = renderHook(() => usePlanStatusFetch(false));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.phase).toBe("loading");
  });
});


describe("foreground plan revalidation", () => {
  it.each(["focus", "visibilitychange"])("rechecks a Lite downgrade on %s and ignores an older MAX response", async (event) => {
    let resolveOld!: (value: ReturnType<typeof ok>) => void;
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    fetchMock.mockResolvedValue(ok({ plan: "LITE", needsDecision: false }));
    const { result } = renderHook(() => usePlanStatusFetch(true));
    await act(async () => {
      (event === "focus" ? window : document).dispatchEvent(new Event(event));
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.data?.plan).toBe("LITE");
    await act(async () => { resolveOld(ok({ plan: "MAX" })); });
    expect(result.current.data?.plan).toBe("LITE");
  });

  it("ignores hidden-tab notifications and removes listeners on unmount", async () => {
    fetchMock.mockResolvedValue(ok({ plan: "MAX" }));
    const { unmount } = renderHook(() => usePlanStatusFetch(true));
    await act(async () => {});
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => { document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("focus")); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    visible.mockRestore();
    unmount();
    act(() => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not fetch a disabled account on focus", async () => {
    renderHook(() => usePlanStatusFetch(false));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a file-picker focus after resolve does not drop the last good plan", async () => {
    // Opening an OS file picker blurs the window, then fires `focus` when it
    // closes. TrialGate unmounts the posting flow whenever phase leaves
    // "resolved" — so a hard reset here wipes the composer the moment a
    // creator picks a video.
    fetchMock.mockResolvedValue(ok({ needsDecision: false, plan: "MAX" }));
    const { result } = renderHook(() => usePlanStatusFetch(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.phase).toBe("resolved");
    expect(result.current.data?.plan).toBe("MAX");

    let resolveFresh!: (value: ReturnType<typeof ok>) => void;
    fetchMock.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveFresh = resolve;
      }),
    );

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current.phase).toBe("resolved");
    expect(result.current.data?.plan).toBe("MAX");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveFresh(ok({ needsDecision: false, plan: "MAX" }));
    });
    expect(result.current.phase).toBe("resolved");
    expect(result.current.data?.plan).toBe("MAX");
  });

  it("a focus recheck can still raise needsDecision once the new payload lands", async () => {
    fetchMock.mockResolvedValueOnce(ok({ needsDecision: false, plan: "MAX" }));
    const { result } = renderHook(() => usePlanStatusFetch(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    let resolveFresh!: (value: ReturnType<typeof ok>) => void;
    fetchMock.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveFresh = resolve;
      }),
    );
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current.phase).toBe("resolved");
    expect(result.current.data?.needsDecision).toBe(false);

    await act(async () => {
      resolveFresh(ok({ needsDecision: true, plan: "LITE" }));
    });
    expect(result.current.phase).toBe("resolved");
    expect(result.current.data).toEqual({ needsDecision: true, plan: "LITE" });
  });

  it("a failed focus recheck keeps the last good plan instead of walling the app", async () => {
    fetchMock.mockResolvedValueOnce(ok({ needsDecision: false }));
    const { result } = renderHook(() => usePlanStatusFetch(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    fetchMock.mockResolvedValue(status(500));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_500);
    });

    expect(result.current.phase).toBe("resolved");
    expect(result.current.data).toEqual({ needsDecision: false });
  });

  it("a definitive focus-recheck failure keeps the mounted app for a previously verified session", async () => {
    fetchMock.mockResolvedValueOnce(ok({ needsDecision: false, plan: "LITE" }));
    const { result } = renderHook(() => usePlanStatusFetch(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.phase).toBe("resolved");

    fetchMock.mockResolvedValueOnce(status(401));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.phase).toBe("resolved");
    expect(result.current.data).toEqual({ needsDecision: false, plan: "LITE" });
  });
});
