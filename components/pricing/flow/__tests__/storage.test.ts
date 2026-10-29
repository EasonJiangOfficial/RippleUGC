// @vitest-environment jsdom
/**
 * The interval preference is the only thing components/pricing/flow/storage.ts
 * keeps now that the typeform is gone. A bad value is MONTHLY, and a throwing
 * `localStorage` (private window, blocked site data) is not a crash.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  INTERVAL_KEY,
  readInterval,
  writeInterval,
} from "@/components/pricing/flow/storage";

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

// SPEC CHANGE 2026-10-23: the typeform is deleted; only readInterval/writeInterval stay.
describe("the remembered billing interval", () => {
  it("is monthly on a first visit", () => {
    expect(readInterval()).toBe("monthly");
  });

  it("round-trips yearly and monthly", () => {
    writeInterval("yearly");
    expect(window.localStorage.getItem(INTERVAL_KEY)).toBe("yearly");
    expect(readInterval()).toBe("yearly");
    writeInterval("monthly");
    expect(readInterval()).toBe("monthly");
  });

  it("treats any other stored text as monthly", () => {
    window.localStorage.setItem(INTERVAL_KEY, "annual");
    expect(readInterval()).toBe("monthly");
  });

  it("does not throw when localStorage does", () => {
    const boom = {
      get localStorage(): Storage {
        throw new Error("blocked");
      },
    };
    vi.stubGlobal("window", boom);
    expect(readInterval()).toBe("monthly");
    expect(() => writeInterval("yearly")).not.toThrow();
  });
});
