// @vitest-environment jsdom
/**
 * useAdminImpersonationStatus — UNKNOWN-vs-definitive semantics.
 *
 * Bugbot (PR #302): a failed status fetch must NOT conclude "not
 * impersonating" — a live act-as cookie may still validate server-side, and
 * failing open immediately lets layout redirects run as the real admin while
 * APIs act as the target (split-brain). The hook retries with backoff while
 * holding `loading: true` (the layouts' wait posture) and only fails open
 * after the retries are exhausted.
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

describe("useAdminImpersonationStatus — retry on unknown", () => {
  it("holds loading=true through transient failures, then resolves the live session", async () => {
    fetchMock
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValue({
        ok: true,
        json: async () => ({ impersonating: true, target: TARGET }),
      });

    const { result } = renderHook(() => useAdminImpersonationStatus());

    // First failure: still loading (NOT failed open).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.loading).toBe(true);
    expect(result.current.impersonating).toBe(false);

    // Walk through both backoff retries (500ms, then 1000ms).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(result.current.loading).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.impersonating).toBe(true);
    expect(result.current.target?.id).toBe("u-1");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("fails open only after every retry is exhausted", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503 });

    const { result } = renderHook(() => useAdminImpersonationStatus());
    // 4 attempts: initial + retries at 500/1000/2000ms.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(500);
      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(2000);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.impersonating).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("a definitive not-impersonating answer resolves immediately (no retries)", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ impersonating: false }),
    });

    const { result } = renderHook(() => useAdminImpersonationStatus());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.impersonating).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
