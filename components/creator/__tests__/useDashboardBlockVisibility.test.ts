// @vitest-environment jsdom
/**
 * Unit tests for useDashboardBlockVisibility — the mount-once hook that reads
 * the combined (org + self) dashboard-block visibility. It only ever trusts an
 * EXPLICIT boolean field; anything else falls back to that field's default.
 *
 * ⛳ THE TWO FIELDS NO LONGER SHARE A DEFAULT (owner, 2026-08-31: the to-dos /
 * weekly-goals panel is *"hidden by default"* … *"Unless they're in an org"*
 * … *"once they join turn it on"*).
 *   roadmap → FAILS OPEN (`true`). Unchanged: a network hiccup must never hide
 *             a block that should be visible.
 *   todos   → FAILS CLOSED (`false`). Hidden is now both the correct default
 *             AND the common case (every creator with no org), so failing open
 *             would flash the panel onto a solo creator's planner for one
 *             frame before taking it away.
 * These tests were updated for that rule, not weakened: every one of them
 * still pins an exact resolved pair.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useDashboardBlockVisibility } from "../useDashboardBlockVisibility";

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useDashboardBlockVisibility", () => {
  it("parses an ok response and exposes the resolved booleans (loading → false)", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ roadmap: false, todos: true }),
    }));
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const { result } = renderHook(() => useDashboardBlockVisibility());
    // Starts loading with the fail-open default.
    expect(result.current.loading).toBe(true);
    expect(result.current.visibility).toEqual({ roadmap: true, todos: false });

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.visibility).toEqual({ roadmap: false, todos: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/creator/dashboard-block-visibility",
    );
  });

  it("on a non-ok response: roadmap fails OPEN, todos fails CLOSED", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ roadmap: false, todos: false }),
    }));
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const { result } = renderHook(() => useDashboardBlockVisibility());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.visibility).toEqual({ roadmap: true, todos: false });
  });

  it("when fetch itself throws (network reject): roadmap OPEN, todos CLOSED", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("network down");
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const { result } = renderHook(() => useDashboardBlockVisibility());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.visibility).toEqual({ roadmap: true, todos: false });
  });

  it("typeof-boolean guard: a non-boolean field falls back to its own default, never a coerced answer", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      // A stray/unrelated payload shape: truthy non-booleans, a missing field.
      json: async () => ({ roadmap: "yes", todos: 1 }),
    }));
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const { result } = renderHook(() => useDashboardBlockVisibility());
    await waitFor(() => expect(result.current.loading).toBe(false));
    // Neither field is a real boolean → each takes its own default.
    expect(result.current.visibility).toEqual({ roadmap: true, todos: false });
  });

  it("typeof-boolean guard: an explicit false on one field never leaks into its sibling", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ roadmap: false, todos: "nope" }),
    }));
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const { result } = renderHook(() => useDashboardBlockVisibility());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.visibility).toEqual({ roadmap: false, todos: false });
  });
});
