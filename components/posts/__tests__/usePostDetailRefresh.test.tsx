// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePostDetailRefresh } from "../usePostDetailRefresh";
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function installEventSource() {
  const streams: Array<{ onerror: (() => void) | null; close: ReturnType<typeof vi.fn> }> = [];
  vi.stubGlobal("EventSource", class {
    onerror: (() => void) | null = null;
    close = vi.fn();
    constructor() { streams.push(this); }
  });
  return streams;
}

it("refreshes from the actual SSE error fallback and closes the failed stream", async () => {
  vi.useFakeTimers();
  const streams = installEventSource();
  const request = vi.fn(async () => new Response(JSON.stringify({ id: "a", providerStatus: "assigned" })));
  vi.stubGlobal("fetch", request);
  const apply = vi.fn();
  const view = renderHook(() => usePostDetailRefresh({ open: true, postId: "a", enabled: true, onData: apply }));
  expect(streams).toHaveLength(1);
  expect(request).not.toHaveBeenCalled();
  await act(async () => { streams[0].onerror?.(); });
  expect(streams[0].close).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith("/api/posts/a", expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(apply).toHaveBeenCalledWith({ id: "a", providerStatus: "assigned" });
  view.unmount();
});

it("clears the refresh interval, aborts its pending read, and ignores late SSE work after unmount", async () => {
  vi.useFakeTimers();
  const streams = installEventSource();
  const intervals = vi.spyOn(globalThis, "setInterval");
  const clear = vi.spyOn(globalThis, "clearInterval");
  let finish!: (response: Response) => void;
  let signal: AbortSignal | undefined;
  const request = vi.fn((_url: string, init?: RequestInit) => {
    signal = init?.signal as AbortSignal;
    return new Promise<Response>(resolve => { finish = resolve; });
  });
  vi.stubGlobal("fetch", request);
  const apply = vi.fn();
  const view = renderHook(() => usePostDetailRefresh({ open: true, postId: "a", enabled: true, onData: apply }));
  const timer = intervals.mock.results[0].value;
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(request).toHaveBeenCalledTimes(1);
  expect(signal?.aborted).toBe(false);
  view.unmount();
  expect(clear).toHaveBeenCalledWith(timer);
  expect(signal?.aborted).toBe(true);
  expect(streams[0].close).toHaveBeenCalledTimes(1);
  await act(async () => {
    streams[0].onerror?.();
    finish(new Response(JSON.stringify({ id: "late" })));
    await vi.advanceTimersByTimeAsync(30000);
  });
  expect(request).toHaveBeenCalledTimes(1);
  expect(apply).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
it("polls while open and visible without overlapping, catches up on visibility, and cleans up", async () => {
  vi.useFakeTimers();
  let visible = true;
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visible ? "visible" : "hidden");
  const request = vi.fn(async () => new Response(JSON.stringify({ id: "a" })));
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("EventSource", class { close() {} });
  const apply = vi.fn();
  const view = renderHook(({ open }) => usePostDetailRefresh({ open, postId: "a", enabled: true, onData: apply }), { initialProps: { open: true } });
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(apply).toHaveBeenCalledWith({ id: "a" });
  const count = request.mock.calls.length;
  visible = false;
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(request).toHaveBeenCalledTimes(count);
  visible = true;
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(request).toHaveBeenCalledTimes(count + 1);
  view.rerender({ open: false });
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(request).toHaveBeenCalledTimes(count + 1);
  view.unmount();
  vi.restoreAllMocks();
});
it("ignores an older response after a newer read and after switching posts", async () => {
  vi.useFakeTimers();
  const pending: ((response: Response) => void)[] = [];
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => pending.push(resolve))));
  vi.stubGlobal("EventSource", class { close() {} });
  const view = renderHook(({ postId }) => usePostDetailRefresh<{ id: string }>({ open: true, postId, enabled: false, onData: vi.fn() }), { initialProps: { postId: "a" } });
  const first = view.result.current.readPost("a");
  const second = view.result.current.readPost("a");
  pending[1](new Response(JSON.stringify({ id: "new" })));
  expect(await second).toEqual({ id: "new" });
  pending[0](new Response(JSON.stringify({ id: "old" })));
  expect(await first).toBeNull();
  const stale = view.result.current.readPost("a");
  view.rerender({ postId: "b" });
  pending[2](new Response(JSON.stringify({ id: "a" })));
  expect(await stale).toBeNull();
});
it("does not overlap automatic reads or apply a late read after close", async () => {
  vi.useFakeTimers();
  let finish: (response: Response) => void = () => {};
  const request = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("EventSource", class { close() {} });
  const apply = vi.fn();
  const view = renderHook(({ open }) => usePostDetailRefresh({ open, postId: "a", enabled: true, onData: apply }), { initialProps: { open: true } });
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(request).toHaveBeenCalledTimes(1);
  view.rerender({ open: false });
  await act(async () => finish(new Response(JSON.stringify({ id: "a" }))));
  expect(apply).not.toHaveBeenCalled();
});
