// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pollWhileVisible } from "../poll-while-visible";

let state: DocumentVisibilityState = "visible";
const setVisibility = (next: DocumentVisibilityState) => {
  state = next;
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers();
  state = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("pollWhileVisible", () => {
  it("polls on the interval while visible", () => {
    const fn = vi.fn();
    const stop = pollWhileVisible(fn, 15_000);
    vi.advanceTimersByTime(45_000);
    expect(fn).toHaveBeenCalledTimes(3);
    stop();
  });

  it("stops polling while hidden and refreshes once on return", () => {
    const fn = vi.fn();
    const stop = pollWhileVisible(fn, 15_000);
    setVisibility("hidden");
    vi.advanceTimersByTime(10 * 60_000);
    expect(fn).not.toHaveBeenCalled();
    setVisibility("visible");
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(15_000);
    expect(fn).toHaveBeenCalledTimes(2);
    stop();
  });

  it("with hiddenEveryMs, a hidden tab still polls, just that slowly", () => {
    const fn = vi.fn();
    const stop = pollWhileVisible(fn, 30_000, 120_000);
    setVisibility("hidden");
    vi.advanceTimersByTime(90_000);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30_000); // 120 s since the last run
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(120_000);
    expect(fn).toHaveBeenCalledTimes(2);
    stop();
  });

  it("states other than hidden (prerender) keep polling", () => {
    const fn = vi.fn();
    state = "prerender" as DocumentVisibilityState;
    const stop = pollWhileVisible(fn, 15_000);
    vi.advanceTimersByTime(15_000);
    expect(fn).toHaveBeenCalledTimes(1);
    stop();
  });

  it("cleanup stops the interval and the visibility listener", () => {
    const fn = vi.fn();
    const stop = pollWhileVisible(fn, 15_000);
    stop();
    vi.advanceTimersByTime(60_000);
    setVisibility("visible");
    expect(fn).not.toHaveBeenCalled();
  });
});
