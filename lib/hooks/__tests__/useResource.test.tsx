// @vitest-environment jsdom
/**
 * useResource — the three-state contract that audit cause #3 exists to enforce:
 * a failed read must NEVER be renderable as an empty one.
 */

import { describe, it, expect, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useCallback } from "react";
import { RESOURCE_ERROR, useResource } from "@/lib/hooks/useResource";

/** Stable loader identity, so the hook does not re-read on every render. */
function useStable<T>(load: () => Promise<T>) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useResource(useCallback(load, []));
}

describe("useResource", () => {
  it("starts in loading and reaches ready with the loaded value", async () => {
    const { result } = renderHook(() =>
      useStable(async () => ({ rows: [1, 2, 3] })),
    );

    expect(result.current.status).toBe("loading");
    expect(result.current.data).toBeNull();

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.data).toEqual({ rows: [1, 2, 3] });
    expect(result.current.error).toBeNull();
  });

  it("a rejected first read is `error`, never an empty `ready`", async () => {
    const { result } = renderHook(() =>
      useStable(async () => {
        throw new Error("Request failed (500)");
      }),
    );

    await waitFor(() => expect(result.current.status).toBe("error"));
    // The distinction the whole hook exists for: no data is offered up as if
    // it were the truth about the resource.
    expect(result.current.data).toBeNull();
    expect(result.current.error).toBe("Request failed (500)");
  });

  it("falls back to a generic sentence for a bare network failure", async () => {
    const { result } = renderHook(() =>
      useStable(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );

    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.error).toBe(RESOURCE_ERROR);
  });

  it("keeps the last good data when a REFRESH fails", async () => {
    let ok = true;
    const { result } = renderHook(() =>
      useStable(async () => {
        if (!ok) throw new Error("Request failed (503)");
        return ["a"];
      }),
    );

    await waitFor(() => expect(result.current.status).toBe("ready"));

    ok = false;
    await act(async () => {
      await result.current.reload();
    });

    // A failed poll tick must not blank a screen that already has content.
    expect(result.current.status).toBe("ready");
    expect(result.current.data).toEqual(["a"]);
  });

  it("retry recovers from the error state", async () => {
    let ok = false;
    const { result } = renderHook(() =>
      useStable(async () => {
        if (!ok) throw new Error("nope");
        return ["recovered"];
      }),
    );

    await waitFor(() => expect(result.current.status).toBe("error"));

    ok = true;
    await act(async () => {
      await result.current.reload();
    });

    expect(result.current.status).toBe("ready");
    expect(result.current.data).toEqual(["recovered"]);
    expect(result.current.error).toBeNull();
  });

  it("ignores a slow response that a newer read has overtaken", async () => {
    const deferreds: Array<(v: string[]) => void> = [];
    const { result } = renderHook(() =>
      useStable(
        () =>
          new Promise<string[]>((resolve) => {
            deferreds.push(resolve);
          }),
      ),
    );

    await waitFor(() => expect(deferreds.length).toBe(1));

    let second: Promise<void>;
    act(() => {
      second = result.current.reload();
    });
    await waitFor(() => expect(deferreds.length).toBe(2));

    // Second read answers first, then the stale first read lands.
    await act(async () => {
      deferreds[1](["new"]);
      await second;
      deferreds[0](["stale"]);
      await Promise.resolve();
    });

    expect(result.current.data).toEqual(["new"]);
  });

  it("does not set state after unmount", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    let resolve!: (v: string[]) => void;
    const { unmount } = renderHook(() =>
      useStable(
        () =>
          new Promise<string[]>((r) => {
            resolve = r;
          }),
      ),
    );

    unmount();
    await act(async () => {
      resolve(["late"]);
      await Promise.resolve();
    });

    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
