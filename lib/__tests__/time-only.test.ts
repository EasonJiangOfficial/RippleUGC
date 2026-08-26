/**
 * The time-only bridge. Pure string work, so it is tested without the picker.
 *
 * The point of the round-trip assertions: the date half of the bridged value
 * is a private anchor, and the ONLY guarantee callers get is that the `HH:MM`
 * they put in is the `HH:MM` they get back. Nothing may leak the anchor day.
 */
import { describe, it, expect } from "vitest";
import {
  TIME_ONLY_ANCHOR_DAY,
  toDateTimeValue,
  toTimeInputValue,
} from "@/lib/time-only";

describe("time-only bridge", () => {
  it("HH:MM ⇄ anchored datetime round-trips to the same time", () => {
    for (const v of ["00:00", "09:00", "12:30", "17:45", "23:59"]) {
      expect(toDateTimeValue(v)).toBe(`${TIME_ONLY_ANCHOR_DAY}T${v}`);
      expect(toTimeInputValue(toDateTimeValue(v))).toBe(v);
    }
  });

  it("preserves empty in both directions", () => {
    expect(toDateTimeValue("")).toBe("");
    expect(toTimeInputValue("")).toBe("");
    expect(toTimeInputValue(null)).toBe("");
    expect(toTimeInputValue(undefined)).toBe("");
  });

  it("reads the time off ANY day, not just the anchor", () => {
    // The picker emits whatever day it was handed; a caller that stored a real
    // date once must still read back a clean HH:MM.
    expect(toTimeInputValue("2026-08-24T07:05")).toBe("07:05");
  });

  it("drops seconds instead of returning a trailing colon", () => {
    // Slicing from a fixed index 11..16 would return "09:00" here too, but
    // "09:00:" for any day string of a different length. Anchored on the `T`.
    expect(toTimeInputValue("2026-08-24T09:00:00")).toBe("09:00");
  });

  it("accepts a bare HH:MM that never went through the picker", () => {
    expect(toTimeInputValue("09:00")).toBe("09:00");
  });
});
