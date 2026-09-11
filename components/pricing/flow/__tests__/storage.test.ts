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
  answersKeyFor,
  clearAnswers,
  isStale,
  parseAnswers,
  readAnswers,
  writeAnswers,
} from "@/components/pricing/flow/storage";
import { FLOW_DEFAULTS } from "@/lib/landing/earnings-flow";
import { NEED_DEFAULTS, recommendPlan } from "@/components/pricing/flow/recommend";

const put = (value: string) => window.localStorage.setItem(ANSWERS_KEY, value);

/** A completed run's stored payload, as a string, for the corruption cases. */
const V2 = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    v: 2,
    answeredAt: "2026-08-31T00:00:00.000Z",
    answers: FLOW_DEFAULTS,
    needs: NEED_DEFAULTS,
    ...over,
  });

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("a round trip", () => {
  it("writes and reads back BOTH halves of the form", () => {
    writeAnswers(FLOW_DEFAULTS, NEED_DEFAULTS, "2026-08-31T00:00:00.000Z");
    expect(readAnswers()).toEqual({
      v: 2,
      answers: FLOW_DEFAULTS,
      needs: NEED_DEFAULTS,
      answeredAt: "2026-08-31T00:00:00.000Z",
    });
  });

  it("⛳ SURVIVES A RELOAD, AND THE RECOMMENDATION RE-DERIVES IDENTICALLY", () => {
    /*
     * The requirement is not "the numbers come back" — it is that the PLAN
     * the visitor was shown is the plan they are shown again. So this asserts
     * the recommendation computed from the restored answers is byte-identical
     * to the one computed from the answers as given, which is the only thing
     * a returning visitor would notice changing.
     *
     * `window.localStorage` is the same store across a reload in jsdom, so a
     * fresh `readAnswers()` after a write IS the reload: nothing in the module
     * caches, by design.
     */
    const needs = { posted: 210, edited: 90, boosted: 45, deals: 4 };
    writeAnswers(FLOW_DEFAULTS, needs, "2026-08-31T00:00:00.000Z");
    const restored = readAnswers();
    expect(restored?.needs).toEqual(needs);
    expect(recommendPlan(restored!.needs)).toEqual(recommendPlan(needs));
    expect(recommendPlan(restored!.needs).recommended).toBe(
      recommendPlan(needs).recommended,
    );
  });

  it("clears to a genuine 'no answers', not to an empty object", () => {
    writeAnswers(FLOW_DEFAULTS, NEED_DEFAULTS);
    clearAnswers();
    expect(readAnswers()).toBeNull();
    expect(window.localStorage.getItem(ANSWERS_KEY)).toBeNull();
  });
});

describe("⛔ CREATOR B MUST NOT SEE CREATOR A'S PROJECTION", () => {
  /**
   * THE BUG, MEASURED. The key was UNSCOPED — one `ripple.earnings.answers`
   * for the whole browser. `clearAnswers()` had zero production callers and
   * sign-out did not call it. So: creator A answers and signs out; creator B
   * signs in, has NEVER filled the form out, and `readAnswers()` hands back
   * A's numbers — which `/pricing/decide` then renders as B's earnings
   * projection, under a line reading "Based on the numbers you gave us".
   *
   * It is a fact about a BROWSER being used as a fact about a PERSON.
   */
  const A = "user_aaa";
  const B = "user_bbb";

  it("scopes the key to the user, so B cannot read A's answers at all", () => {
    writeAnswers(FLOW_DEFAULTS, NEED_DEFAULTS, "2026-08-31T00:00:00.000Z", A);
    expect(readAnswers(A)).not.toBeNull();

    // ⛳ THE ASSERTION THE OLD CODE COULD NOT PASS. B has answered nothing.
    expect(readAnswers(B)).toBeNull();
    // And A's set really is under A's own key, not the shared one.
    expect(window.localStorage.getItem(answersKeyFor(A))).not.toBeNull();
    expect(window.localStorage.getItem(ANSWERS_KEY)).toBeNull();
  });

  it("adopts a logged-out visitor's answers ONCE, then consumes them", () => {
    // The owner's continuity rule: somebody who answered on the LANDING page
    // (where there is no user id, so the write is anonymous) must not be asked
    // again on /pricing/decide. So the first signed-in read adopts it.
    put(V2());
    const adopted = readAnswers(A);
    expect(adopted?.answers).toEqual(FLOW_DEFAULTS);
    // Moved, not copied: it is under A's key now...
    expect(window.localStorage.getItem(answersKeyFor(A))).not.toBeNull();
    // ...and the original is GONE. This delete is the security half — left in
    // place, that same set would be adopted by every account that ever signs in
    // on this browser, which is the leak merely relocated.
    expect(window.localStorage.getItem(ANSWERS_KEY)).toBeNull();

    // So the next person to sign in adopts nothing.
    expect(readAnswers(B)).toBeNull();
    // A keeps theirs across reloads.
    expect(readAnswers(A)?.answers).toEqual(FLOW_DEFAULTS);
  });

  it("sign-out's clearAnswers() removes the anonymous set and spares the scoped ones", () => {
    writeAnswers(FLOW_DEFAULTS, NEED_DEFAULTS, "2026-08-31T00:00:00.000Z", A);
    put(V2());

    // No argument = the anonymous key. This is what /pricing/decide's sign-out
    // calls, and it is the production caller `clearAnswers()` never had.
    clearAnswers();

    expect(window.localStorage.getItem(ANSWERS_KEY)).toBeNull();
    // ⚠️ A IS NOT PUNISHED FOR SIGNING OUT. Their scoped set is already
    // unreadable by anyone else; wiping it would ask a returning creator on
    // their own laptop to answer six questions again for nothing.
    expect(readAnswers(A)).not.toBeNull();
    // And B, signing in next on this shared browser, still has nothing.
    expect(readAnswers(B)).toBeNull();
  });

  it("with no identity, behaves exactly as it always did", () => {
    // The landing page, and any surface reading before it knows who is signed
    // in. Unchanged behaviour is the point: this is not a new gate.
    put(V2());
    expect(readAnswers()).not.toBeNull();
    expect(readAnswers(undefined)).not.toBeNull();
    expect(readAnswers(null)).not.toBeNull();
  });

  it("a corrupt scoped set does not fall through to somebody else's answers", () => {
    // ⛔ THE FAILURE THAT WOULD UNDO ALL OF THIS. If a scoped read that fails
    // VALIDATION fell back to the anonymous key, hand-editing your own key into
    // garbage would hand you the previous user's set.
    window.localStorage.setItem(answersKeyFor(B), "{not json");
    put(V2());
    // B's own key is unreadable, so B adopts the anonymous set — legitimately,
    // it is unclaimed — and it is consumed, so it cannot be handed out twice.
    expect(readAnswers(B)).not.toBeNull();
    expect(window.localStorage.getItem(ANSWERS_KEY)).toBeNull();
    expect(readAnswers(A)).toBeNull();
  });
});

describe("⚠️ IT IS USER-WRITABLE TEXT — every bad shape resolves to 'run the form'", () => {
  it.each([
    ["nothing stored", null],
    ["not JSON at all", "{not json"],
    ["JSON but not an object", '"hello"'],
    ["a wrong schema version", '{"v":3,"answers":{},"answeredAt":"2026-01-01"}'],
    /*
     * ⛳ A v1 PAYLOAD IS DISCARDED, NOT MIGRATED — and that is the completion
     * contract, not laziness. v1 predates the four plan questions, so it has
     * no answer for them; migrating it with zeroes would invent an answer the
     * visitor never gave and then recommend a plan from it. `null` means "run
     * the form", which is exactly what an incomplete run should do.
     */
    [
      "a v1 payload, which has no plan answers",
      '{"v":1,"answeredAt":"2026-08-31T00:00:00.000Z","answers":{"videosPerDay":5,"basePayPerVideo":25,"minutesPerLeg":{"ideate":1,"film":1,"edit":1,"post":1}}}',
    ],
    ["a v2 payload with NO needs at all", V2({ needs: undefined })],
    ["a v2 payload missing ONE need", V2({ needs: { posted: 10, edited: 0, boosted: 0 } })],
    [
      "a STRING where a need belongs",
      V2({ needs: { posted: "lots", edited: 0, boosted: 0, deals: 1 } }),
    ],
    [
      "a missing timestamp",
      '{"v":2,"needs":{"posted":30,"edited":0,"boosted":0,"deals":1},"answers":{"videosPerDay":5,"basePayPerVideo":25,"minutesPerLeg":{"ideate":1,"film":1,"edit":1,"post":1}}}',
    ],
    [
      "an unparseable timestamp",
      '{"v":2,"needs":{"posted":30,"edited":0,"boosted":0,"deals":1},"answeredAt":"the day before yesterday","answers":{"videosPerDay":5,"basePayPerVideo":25,"minutesPerLeg":{"ideate":1,"film":1,"edit":1,"post":1}}}',
    ],
    [
      "a STRING where a number belongs",
      '{"v":2,"needs":{"posted":30,"edited":0,"boosted":0,"deals":1},"answeredAt":"2026-08-31T00:00:00.000Z","answers":{"videosPerDay":"banana","basePayPerVideo":25,"minutesPerLeg":{"ideate":1,"film":1,"edit":1,"post":1}}}',
    ],
    [
      "a RENAMED leg",
      '{"v":2,"needs":{"posted":30,"edited":0,"boosted":0,"deals":1},"answeredAt":"2026-08-31T00:00:00.000Z","answers":{"videosPerDay":5,"basePayPerVideo":25,"minutesPerLeg":{"ideation":1,"film":1,"edit":1,"post":1}}}',
    ],
    [
      "a missing leg",
      '{"v":2,"needs":{"posted":30,"edited":0,"boosted":0,"deals":1},"answeredAt":"2026-08-31T00:00:00.000Z","answers":{"videosPerDay":5,"basePayPerVideo":25,"minutesPerLeg":{"film":1,"edit":1,"post":1}}}',
    ],
    [
      "NaN smuggled in as null",
      '{"v":2,"needs":{"posted":30,"edited":0,"boosted":0,"deals":1},"answeredAt":"2026-08-31T00:00:00.000Z","answers":{"videosPerDay":null,"basePayPerVideo":25,"minutesPerLeg":{"ideate":1,"film":1,"edit":1,"post":1}}}',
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
    expect(() => writeAnswers(FLOW_DEFAULTS, NEED_DEFAULTS)).not.toThrow();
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
