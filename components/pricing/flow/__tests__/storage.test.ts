// @vitest-environment jsdom
/**
 * THE ONE KEY. `localStorage` is the store for the earnings typeform (owner
 * ruling — see the module docblock), which means two things are true at once:
 * it is the only copy of the visitor's answers, and it is USER-WRITABLE TEXT.
 *
 * Both of the tests that matter here come from that second fact. A hand-edited
 * or half-written value must resolve to "no answers" and re-run the form, not
 * to `$NaN` on a card beside a real price. And `localStorage` does not merely
 * return null when unavailable — it THROWS, on property access, in a private
 * window and with site data blocked.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import {
  ANSWERS_KEY,
  STALE_AFTER_DAYS,
  clearAnswers,
  isStale,
  parseAnswers,
  readAnswers,
  writeAnswers,
} from "@/components/pricing/flow/storage";
import { FLOW_DEFAULTS } from "@/lib/landing/earnings-flow";

const put = (value: string) => window.localStorage.setItem(ANSWERS_KEY, value);

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("a round trip", () => {
  it("writes and reads back the same six numbers", () => {
    writeAnswers(FLOW_DEFAULTS, "2026-08-31T00:00:00.000Z");
    expect(readAnswers()).toEqual({
      v: 1,
      answers: FLOW_DEFAULTS,
      answeredAt: "2026-08-31T00:00:00.000Z",
    });
  });

  it("clears to a genuine 'no answers', not to an empty object", () => {
    writeAnswers(FLOW_DEFAULTS);
    clearAnswers();
    expect(readAnswers()).toBeNull();
    expect(window.localStorage.getItem(ANSWERS_KEY)).toBeNull();
  });
});

describe("⚠️ IT IS USER-WRITABLE TEXT — every bad shape resolves to 'run the form'", () => {
  it.each([
    ["nothing stored", null],
    ["not JSON at all", "{not json"],
    ["JSON but not an object", '"hello"'],
    ["a wrong schema version", '{"v":2,"answers":{},"answeredAt":"2026-01-01"}'],
    [
      "a missing timestamp",
      '{"v":1,"answers":{"videosPerDay":5,"basePayPerVideo":25,"minutesPerLeg":{"ideate":1,"film":1,"edit":1,"post":1}}}',
    ],
    [
      "an unparseable timestamp",
      '{"v":1,"answeredAt":"the day before yesterday","answers":{"videosPerDay":5,"basePayPerVideo":25,"minutesPerLeg":{"ideate":1,"film":1,"edit":1,"post":1}}}',
    ],
    [
      "a STRING where a number belongs",
      '{"v":1,"answeredAt":"2026-08-31T00:00:00.000Z","answers":{"videosPerDay":"banana","basePayPerVideo":25,"minutesPerLeg":{"ideate":1,"film":1,"edit":1,"post":1}}}',
    ],
    [
      "a RENAMED leg",
      '{"v":1,"answeredAt":"2026-08-31T00:00:00.000Z","answers":{"videosPerDay":5,"basePayPerVideo":25,"minutesPerLeg":{"ideation":1,"film":1,"edit":1,"post":1}}}',
    ],
    [
      "a missing leg",
      '{"v":1,"answeredAt":"2026-08-31T00:00:00.000Z","answers":{"videosPerDay":5,"basePayPerVideo":25,"minutesPerLeg":{"film":1,"edit":1,"post":1}}}',
    ],
    [
      "NaN smuggled in as null",
      '{"v":1,"answeredAt":"2026-08-31T00:00:00.000Z","answers":{"videosPerDay":null,"basePayPerVideo":25,"minutesPerLeg":{"ideate":1,"film":1,"edit":1,"post":1}}}',
    ],
  ])("%s → null", (_label, raw) => {
    if (raw !== null) put(raw);
    expect(readAnswers()).toBeNull();
  });

  it("⛔ DISCARDS a bad value, it does not CLAMP it", () => {
    // `INPUT_LIMITS` clamping is arithmetic protection, not schema validation.
    // Using it as such turns `{videosPerDay: "banana"}` into a confident `1`.
    expect(parseAnswers({ videosPerDay: "banana" })).toBeNull();
    expect(parseAnswers(null)).toBeNull();
  });

  it("keeps ONLY the validated fields, so nothing extra reaches the arithmetic", () => {
    const parsed = parseAnswers({
      ...FLOW_DEFAULTS,
      somethingElse: "ignore me",
    });
    expect(parsed).toEqual(FLOW_DEFAULTS);
    expect(Object.keys(parsed!)).toEqual([
      "videosPerDay",
      "basePayPerVideo",
      "minutesPerLeg",
    ]);
  });
});

describe("⚠️ localStorage THROWS in some contexts, and that is not a crash here", () => {
  it("a throwing store reads as 'no answers' rather than propagating", () => {
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new DOMException("The operation is insecure.");
      },
    });
    expect(() => readAnswers()).not.toThrow();
    expect(readAnswers()).toBeNull();
  });

  it("a throwing store swallows the write — the flow still works, it just won't resume", () => {
    vi.stubGlobal("localStorage", {
      setItem() {
        throw new DOMException("QuotaExceededError");
      },
      removeItem() {
        throw new DOMException("QuotaExceededError");
      },
    });
    expect(() => writeAnswers(FLOW_DEFAULTS)).not.toThrow();
    expect(() => clearAnswers()).not.toThrow();
  });
});

describe("stale answers get a redo, never a silent re-presentation", () => {
  const now = Date.parse("2026-08-31T00:00:00.000Z");
  const daysAgo = (n: number) =>
    new Date(now - n * 24 * 60 * 60 * 1000).toISOString();

  it("is fresh inside the window and stale outside it", () => {
    expect(STALE_AFTER_DAYS).toBe(90);
    expect(isStale(daysAgo(1), now)).toBe(false);
    expect(isStale(daysAgo(STALE_AFTER_DAYS - 1), now)).toBe(false);
    expect(isStale(daysAgo(STALE_AFTER_DAYS + 1), now)).toBe(true);
    expect(isStale(daysAgo(200), now)).toBe(true);
  });

  it("treats a date it cannot read as STALE, not as fresh", () => {
    // It cannot be printed as "from 12 Mar" beside real money, so asking again
    // is the only honest branch.
    expect(isStale("not a date", now)).toBe(true);
  });
});
