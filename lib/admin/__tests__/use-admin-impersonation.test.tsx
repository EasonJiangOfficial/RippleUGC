// @vitest-environment jsdom
/**
 * useAdminImpersonationStatus — THREE-VALUED resolution semantics.
 *
 * The status check is (a) CONFIRMED impersonating, (b) CONFIRMED
 * not-impersonating, or (c) UNKNOWN. The security invariant: an UNKNOWN result
 * (network error / non-2xx / parse failure) NEVER coerces to a definitive
 * not-impersonating — a live act-as cookie may still validate server-side, and
 * failing open would let the layout redirects run as the real admin (and blank
 * the workspace) while every API call still acts as the target (split-brain).
 *
 * UNKNOWN is retried with capped exponential backoff for a ~30s budget (well
 * past cold-serverless-start territory) while holding `loading: true`; only
 * once the budget is spent does it surface a terminal `status: "error"` — still
 * NOT a definitive false. The old hook failed open after ~7.5s (4 retries),
 * which blanked the brand surface on cold starts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));

import { useAdminImpersonationStatus } from "@/lib/admin/use-admin-impersonation";

const TARGET = {
  id: "u-1",
  name: "Creator",
  email: "c@x.com",
  image: null,
  role: "CREATOR",
  orgType: "BRAND",
  brandName: null,
  isCoachingAccount: false,
  teamMemberships: [],
};

const okTrue = () => ({
  ok: true,
  status: 200,
  json: async () => ({ impersonating: true, target: TARGET }),
});
const okFalse = () => ({
  ok: true,
  status: 200,
  json: async () => ({ impersonating: false }),
});

const fetchMock = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useAdminImpersonationStatus — three-valued resolution", () => {
  // (1) HAPPY PATH: a confirmed live act-as session.
  it("200 { impersonating: true } → confirmed 'impersonating'", async () => {
    fetchMock.mockResolvedValue(okTrue());
    const { result } = renderHook(() => useAdminImpersonationStatus());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.status).toBe("impersonating");
    expect(result.current.impersonating).toBe(true);
    expect(result.current.target?.id).toBe("u-1");
    expect(result.current.loading).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // (2) A definitive not-impersonating answer resolves immediately, no retries.
  it("200 { impersonating: false } → confirmed 'not-impersonating' (no retries)", async () => {
    fetchMock.mockResolvedValue(okFalse());
    const { result } = renderHook(() => useAdminImpersonationStatus());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.status).toBe("not-impersonating");
    expect(result.current.impersonating).toBe(false);
    expect(result.current.loading).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // No backoff scheduled after a definitive answer.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // A definitive 403 (non-admin) is the server's confirmed "not acting as
  // anyone" — a not-impersonating, NOT an UNKNOWN/error (fail closed for UX).
  it("403 → confirmed 'not-impersonating' (definitive, no retries)", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 403 });
    const { result } = renderHook(() => useAdminImpersonationStatus());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.status).toBe("not-impersonating");
    expect(result.current.impersonating).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // (3) NEGATIVE: a run of consecutive network errors NEVER coerces to a
  // definitive false; growing backoff is observed; a terminal "error" only
  // arrives after the ~30s budget. (The brief's "5 consecutive errors" —
  // asserted mid-flight below — never flips to not-impersonating; the terminal
  // "error" lands at the full budget: 8 attempts with a snappy 500ms base.)
  it("consecutive network errors: growing backoff, never a false, terminal 'error' after ~30s", async () => {
    fetchMock.mockRejectedValue(new Error("network"));
    const { result } = renderHook(() => useAdminImpersonationStatus());

    // Attempt 1 (initial) fails — still loading, NOT failed open.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe("loading");
    expect(result.current.impersonating).toBe(false);

    // Growing backoff: retry 2 only fires at 500ms, not 499ms.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(499);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2); // +500ms

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3); // +1000ms
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4); // +2000ms
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(5); // +4000ms — FIVE errors

    // SECURITY: five consecutive network errors and STILL not a definitive
    // false — UNKNOWN never coerces to not-impersonating.
    expect(result.current.status).toBe("loading");
    expect(result.current.impersonating).toBe(false);

    // Spend the rest of the budget — backoff is capped at 8s.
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

    // The 8th failure crosses the ~30s budget → terminal error, still false.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.status).toBe("error");
    expect(result.current.loading).toBe(false);
    expect(result.current.impersonating).toBe(false);

    // No further retries after the terminal state.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });

  // (4) REGRESSION PROOF: a late success — beyond the OLD ~7.5s / 4-retry
  // budget — still resolves to confirmed impersonating. MUST FAIL against the
  // old hook (which failed open to impersonating:false by ~3.5–7.5s).
  it("a late 200 true (~15.5s, past the OLD ~7.5s budget) → confirmed 'impersonating'", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("network")) // t=0
      .mockRejectedValueOnce(new Error("network")) // t=500
      .mockRejectedValueOnce(new Error("network")) // t=1500
      .mockRejectedValueOnce(new Error("network")) // t=3500 (OLD hook terminal ~here)
      .mockRejectedValueOnce(new Error("network")) // t=7500 (OLD budget edge)
      .mockResolvedValue(okTrue()); // t=15500 — beyond the OLD budget
    const { result } = renderHook(() => useAdminImpersonationStatus());

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    }); // attempt 1
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    }); // attempt 2
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    }); // attempt 3
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    }); // attempt 4 (~3.5s)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    }); // attempt 5 (~7.5s)

    // At ~7.5s the OLD 4-retry hook has already failed open to
    // impersonating:false. The new hook is still checking.
    expect(result.current.status).toBe("loading");
    expect(result.current.impersonating).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    }); // attempt 6 (~15.5s) — success

    expect(result.current.status).toBe("impersonating");
    expect(result.current.impersonating).toBe(true);
    expect(result.current.target?.id).toBe("u-1");
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  // (5) retry() after a terminal error re-fetches and can reach confirmed true.
  it("retry() after a terminal error re-checks and reaches confirmed 'impersonating'", async () => {
    fetchMock.mockRejectedValue(new Error("network"));
    const { result } = renderHook(() => useAdminImpersonationStatus());

    // Burn the whole budget → terminal error.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_500);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.status).toBe("error");

    // Server recovers; user hits Retry.
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(okTrue());
    act(() => {
      result.current.retry();
    });
    // retry() shows loading again while the re-check runs.
    expect(result.current.status).toBe("loading");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.status).toBe("impersonating");
    expect(result.current.impersonating).toBe(true);
    expect(result.current.target?.id).toBe("u-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
