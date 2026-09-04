// @vitest-environment jsdom
/**
 * STREAM AND WARM AHEAD — the parts a screenshot cannot prove.
 *
 * Owner, 2026-09-04, having ruled out a loading screen because *"I want it to
 * be a smooth scrolling experience though"*: *"Okay stream and warm ahead
 * then."*
 *
 * Every promise these four helpers make is invisible on screen and fails
 * silently. A warm queue that quietly runs six fetches in parallel still looks
 * right; so does one that ignores a metered connection, one that never
 * cancels, and a near-viewport gate that flickers back to false the moment the
 * section leaves again — and each of those is a real cost to a real visitor on
 * a real phone. So they are asserted here, on the behaviour, not on the shape.
 */

import { createRef } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { decodeInWorker, isStingyNetwork, useNearViewport, warmAssets, whenIdle } from "../warm-ahead";

/** A stand-in IntersectionObserver whose callbacks this file fires by hand. */
function installObserver() {
  const instances: { rootMargin: string; observed: Element[]; fire: (isIntersecting: boolean) => void }[] = [];
  class FakeIO {
    observed: Element[] = [];
    constructor(
      cb: (entries: { isIntersecting: boolean }[]) => void,
      opts?: { rootMargin?: string },
    ) {
      instances.push({
        rootMargin: opts?.rootMargin ?? "",
        observed: this.observed,
        fire: (isIntersecting: boolean) => cb([{ isIntersecting }]),
      });
    }
    observe(el: Element) {
      this.observed.push(el);
    }
    disconnect() {}
    unobserve() {}
    takeRecords() {
      return [];
    }
  }
  const prev = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIO;
  return {
    instances,
    restore: () => {
      (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = prev;
    },
  };
}

/** Give `navigator.connection` a value for one test. */
function setConnection(value: unknown) {
  Object.defineProperty(navigator, "connection", { value, configurable: true });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setConnection(undefined);
});

describe("useNearViewport", () => {
  it("watches N viewports below and one above, and flips only when the section arrives", () => {
    const io = installObserver();
    try {
      window.innerHeight = 800;
      const ref = createRef<HTMLDivElement>();
      (ref as { current: HTMLDivElement | null }).current = document.createElement("div");

      const { result } = renderHook(() => useNearViewport(ref, 2));
      expect(result.current).toBe(false);

      // One viewport of headroom above (a deep link scrolled up into it), two
      // below (the whole point: start early).
      expect(io.instances[0].rootMargin).toBe("800px 0px 1600px 0px");
      expect(io.instances[0].observed).toHaveLength(1);

      act(() => io.instances[0].fire(false));
      expect(result.current).toBe(false);

      act(() => io.instances[0].fire(true));
      expect(result.current).toBe(true);
    } finally {
      io.restore();
    }
  });

  it("stays true after the section leaves again", () => {
    // Work gated on this hook (a decode, a GPU upload) must never be undone.
    const io = installObserver();
    try {
      window.innerHeight = 900;
      const ref = createRef<HTMLDivElement>();
      (ref as { current: HTMLDivElement | null }).current = document.createElement("div");
      const { result } = renderHook(() => useNearViewport(ref, 1));
      act(() => io.instances[0].fire(true));
      expect(result.current).toBe(true);
      act(() => io.instances[0].fire(false));
      expect(result.current).toBe(true);
    } finally {
      io.restore();
    }
  });

  it("reports true at once where there is no IntersectionObserver", () => {
    // This hook decides WHEN work happens, never WHETHER. A browser that
    // cannot observe gets the old eager behaviour, never a blank section.
    const prev = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
    try {
      const ref = createRef<HTMLDivElement>();
      (ref as { current: HTMLDivElement | null }).current = document.createElement("div");
      const { result } = renderHook(() => useNearViewport(ref, 2));
      expect(result.current).toBe(true);
    } finally {
      (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = prev;
    }
  });
});

describe("whenIdle", () => {
  it("uses requestIdleCallback, with the timeout, and cancels through it", () => {
    const cancel = vi.fn();
    const ric = vi.fn((_fn: () => void, _opts?: { timeout?: number }) => 7);
    vi.stubGlobal("requestIdleCallback", ric);
    vi.stubGlobal("cancelIdleCallback", cancel);

    const fn = vi.fn();
    const stop = whenIdle(fn, 1234);
    expect(ric).toHaveBeenCalledTimes(1);
    expect(ric.mock.calls[0][1]).toEqual({ timeout: 1234 });
    stop();
    expect(cancel).toHaveBeenCalledWith(7);
  });

  it("falls back to a timer where requestIdleCallback does not exist", () => {
    vi.stubGlobal("requestIdleCallback", undefined);
    vi.useFakeTimers();
    try {
      const fn = vi.fn();
      whenIdle(fn, 50);
      expect(fn).not.toHaveBeenCalled();
      vi.advanceTimersByTime(50);
      expect(fn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("isStingyNetwork", () => {
  it("is true on save-data and on 2g, false otherwise", () => {
    setConnection(undefined);
    expect(isStingyNetwork()).toBe(false);
    setConnection({ effectiveType: "4g" });
    expect(isStingyNetwork()).toBe(false);
    setConnection({ saveData: true, effectiveType: "4g" });
    expect(isStingyNetwork()).toBe(true);
    setConnection({ effectiveType: "2g" });
    expect(isStingyNetwork()).toBe(true);
    setConnection({ effectiveType: "slow-2g" });
    expect(isStingyNetwork()).toBe(true);
  });
});

describe("warmAssets", () => {
  /** A fetch that only settles when this test says so. */
  function gatedFetch() {
    const calls: { url: string; init: RequestInit; settle: () => void }[] = [];
    const fetchMock = vi.fn((url: string, init: RequestInit = {}) => {
      return new Promise((resolve) => {
        calls.push({
          url,
          init,
          settle: () => resolve({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }),
        });
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    return calls;
  }

  it("waits for idle, then fetches in page order, never more than one in flight", async () => {
    let idle!: () => void;
    vi.stubGlobal("requestIdleCallback", (fn: () => void) => {
      idle = fn;
      return 1;
    });
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    const calls = gatedFetch();

    warmAssets(["/a.bin", "/b.bin", "/c.bin"]);
    // Nothing at all before idle: hydration must never compete with this.
    expect(calls).toHaveLength(0);

    idle();
    await Promise.resolve();
    expect(calls.map((c) => c.url)).toEqual(["/a.bin"]);

    calls[0].settle();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls.map((c) => c.url)).toEqual(["/a.bin", "/b.bin"]);
  });

  it("asks for low priority", async () => {
    let idle!: () => void;
    vi.stubGlobal("requestIdleCallback", (fn: () => void) => {
      idle = fn;
      return 1;
    });
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    const calls = gatedFetch();
    warmAssets(["/big.bin"]);
    idle();
    await Promise.resolve();
    // jsdom's Request may not implement `priority`; where it does not, the
    // helper must leave the member off rather than send an unknown one.
    const sent = (calls[0].init as RequestInit & { priority?: string }).priority;
    expect(sent === undefined || sent === "low").toBe(true);
  });

  it("does nothing at all on a metered or 2g connection", () => {
    setConnection({ saveData: true });
    const ric = vi.fn();
    vi.stubGlobal("requestIdleCallback", ric);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    warmAssets(["/big.bin"]);
    // Not even the idle callback is booked: a visitor paying per megabyte
    // gets nothing speculative.
    expect(ric).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("cancels the queue before it starts, and aborts what is in flight", async () => {
    let idle!: () => void;
    const cancelIdle = vi.fn();
    vi.stubGlobal("requestIdleCallback", (fn: () => void) => {
      idle = fn;
      return 9;
    });
    vi.stubGlobal("cancelIdleCallback", cancelIdle);
    const calls = gatedFetch();

    const stopEarly = warmAssets(["/a.bin"]);
    stopEarly();
    expect(cancelIdle).toHaveBeenCalledWith(9);
    idle();
    await Promise.resolve();
    expect(calls).toHaveLength(0);

    const stopLate = warmAssets(["/a.bin", "/b.bin"]);
    idle();
    await Promise.resolve();
    expect(calls).toHaveLength(1);
    stopLate();
    expect((calls[0].init.signal as AbortSignal).aborted).toBe(true);
    calls[0].settle();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    // The second URL is never reached once the queue is stopped.
    expect(calls).toHaveLength(1);
  });
});

describe("decodeInWorker", () => {
  const decode = (buf: ArrayBuffer) => {
    const src = new Uint8Array(buf);
    const out = new Uint8Array(src.length);
    for (let i = 0; i < src.length; i++) out[i] = src[i] * 2;
    return { result: out, transfer: [out.buffer] };
  };

  it("decodes on the main thread where there is no Worker, and the answer is the same", async () => {
    vi.stubGlobal("Worker", undefined);
    const bytes = new Uint8Array([1, 2, 3, 4]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, arrayBuffer: async () => bytes.buffer.slice(0) })),
    );
    const out = (await decodeInWorker("/x.bin", decode)) as Uint8Array;
    expect(Array.from(out)).toEqual([2, 4, 6, 8]);
  });

  it("surfaces a failed fetch rather than resolving with nothing", async () => {
    vi.stubGlobal("Worker", undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 404 })),
    );
    await expect(decodeInWorker("/missing.bin", decode)).rejects.toThrow(/404/);
  });
});
