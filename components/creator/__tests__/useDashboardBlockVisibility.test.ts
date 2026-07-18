// @vitest-environment jsdom
/**
 * Unit tests for useDashboardBlockVisibility — the mount-once hook that reads
 * the combined (org + self) dashboard-block visibility. It must FAIL OPEN
 * (both `true`) on any non-ok response or thrown fetch, and only ever trust an
 * EXPLICIT boolean field (a non-boolean of any shape can never coerce into a
 * false-positive "hidden").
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
    expect(result.current.visibility).toEqual({ roadmap: true, todos: true });

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.visibility).toEqual({ roadmap: false, todos: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/creator/dashboard-block-visibility",
    );
  });

  it("fails OPEN (both true) on a non-ok response — a hiccup must never hide a block", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ roadmap: false, todos: false }),
    }));
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const { result } = renderHook(() => useDashboardBlockVisibility());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.visibility).toEqual({ roadmap: true, todos: true });
  });

  it("fails OPEN (both true) when fetch itself throws (network reject)", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("network down");
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const { result } = renderHook(() => useDashboardBlockVisibility());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.visibility).toEqual({ roadmap: true, todos: true });
  });

  it("typeof-boolean guard: a non-boolean field coerces to visible (true), never a false-positive hide", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      // A stray/unrelated payload shape: truthy non-booleans, a missing field.
      json: async () => ({ roadmap: "yes", todos: 1 }),
    }));
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const { result } = renderHook(() => useDashboardBlockVisibility());
    await waitFor(() => expect(result.current.loading).toBe(false));
    // Neither field is a real boolean → both stay visible (true).
    expect(result.current.visibility).toEqual({ roadmap: true, todos: true });
  });

  it("typeof-boolean guard: an explicit false on one field hides ONLY that block; a non-boolean sibling stays visible", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ roadmap: false, todos: "nope" }),
    }));
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    const { result } = renderHook(() => useDashboardBlockVisibility());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.visibility).toEqual({ roadmap: false, todos: true });
  });
});
