// @vitest-environment jsdom
/**
 * Tests for lib/planner/placeholder-dismissals.ts — localStorage persistence
 * of dismissed placeholder ids, scoped by today's local date.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  readDismissedPlaceholders,
  writeDismissedPlaceholders,
} from "@/lib/planner/placeholder-dismissals";

// jsdom env (vitest default) gives us window + localStorage, so reset
// between tests for isolation.
beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("write + read round-trip", () => {
  it("persists ids and reads them back as a Set", () => {
    const date = "2026-05-26";
    const input = new Set(["ph:a", "ph:b", "ph:c"]);

    writeDismissedPlaceholders(date, input);
    const out = readDismissedPlaceholders(date);

    expect(out).toBeInstanceOf(Set);
    expect(out.size).toBe(3);
    expect(out.has("ph:a")).toBe(true);
    expect(out.has("ph:b")).toBe(true);
    expect(out.has("ph:c")).toBe(true);
  });

  it("returns an empty set when nothing has been written for the date", () => {
    const out = readDismissedPlaceholders("2026-05-26");
    expect(out.size).toBe(0);
  });

  it("scopes by date — yesterday's set is not visible under today's key", () => {
    writeDismissedPlaceholders("2026-05-25", new Set(["yesterday"]));
    writeDismissedPlaceholders("2026-05-26", new Set(["today"]));

    const today = readDismissedPlaceholders("2026-05-26");
    expect(today.has("today")).toBe(true);
    expect(today.has("yesterday")).toBe(false);
  });

  it("overwrites the previous value for the same date", () => {
    const date = "2026-05-26";
    writeDismissedPlaceholders(date, new Set(["a", "b"]));
    writeDismissedPlaceholders(date, new Set(["c"]));

    const out = readDismissedPlaceholders(date);
    expect(out.size).toBe(1);
    expect(out.has("c")).toBe(true);
    expect(out.has("a")).toBe(false);
  });
});

describe("malformed JSON tolerance", () => {
  it("returns an empty set when the stored value is not valid JSON", () => {
    window.localStorage.setItem(
      "planner:dismissed-placeholders:2026-05-26",
      "{not json",
    );
    const out = readDismissedPlaceholders("2026-05-26");
    expect(out.size).toBe(0);
  });

  it("returns an empty set when the stored JSON is not an array", () => {
    window.localStorage.setItem(
      "planner:dismissed-placeholders:2026-05-26",
      JSON.stringify({ a: 1 }),
    );
    const out = readDismissedPlaceholders("2026-05-26");
    expect(out.size).toBe(0);
  });

  it("filters non-string entries out of an array payload", () => {
    window.localStorage.setItem(
      "planner:dismissed-placeholders:2026-05-26",
      JSON.stringify(["ok", 42, null, { x: 1 }, "ok-2"]),
    );
    const out = readDismissedPlaceholders("2026-05-26");
    expect(out.size).toBe(2);
    expect(out.has("ok")).toBe(true);
    expect(out.has("ok-2")).toBe(true);
  });
});

describe("SSR safety", () => {
  it("returns an empty set when window is undefined", () => {
    const orig = (globalThis as { window?: unknown }).window;
    // Simulating SSR by removing window for this test.
    delete (globalThis as { window?: unknown }).window;
    try {
      const out = readDismissedPlaceholders("2026-05-26");
      expect(out.size).toBe(0);
    } finally {
      (globalThis as { window?: unknown }).window = orig;
    }
  });

  it("write is a no-op when window is undefined (does not throw)", () => {
    const orig = (globalThis as { window?: unknown }).window;
    // Simulating SSR by removing window for this test.
    delete (globalThis as { window?: unknown }).window;
    try {
      expect(() =>
        writeDismissedPlaceholders("2026-05-26", new Set(["x"])),
      ).not.toThrow();
    } finally {
      (globalThis as { window?: unknown }).window = orig;
    }
  });

  it("write swallows localStorage errors (e.g. quota exceeded)", () => {
    const spy = vi
      .spyOn(window.localStorage.__proto__, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });

    expect(() =>
      writeDismissedPlaceholders("2026-05-26", new Set(["x"])),
    ).not.toThrow();
    spy.mockRestore();
  });
});
