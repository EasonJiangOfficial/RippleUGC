/**
 * ⚠️ THE TRANSLATION GAP, WRITTEN DOWN.
 *
 * ═══ THE PROBLEM THIS SOLVES ═══════════════════════════════════════════════
 * The four locale suites (`hi-catalogue.test.ts` and its siblings) each assert
 * `Object.keys(locale) === Object.keys(english)` — "translates the whole
 * namespace". That assertion was true and useful on the day all four
 * catalogues landed at 402 keys each.
 *
 * It stops being useful the moment ENGLISH grows, which is the normal way this
 * feature moves: somebody extracts a screenful of hard-coded English into new
 * keys, and for the hours or days until four translators catch up, English is
 * ahead by design. `translate()` falls back to English for a missing key, so
 * the product is CORRECT throughout that window. A test that goes red on a
 * correct product is a test somebody deletes, and deleting it is how the
 * four catalogues quietly rot back to half-complete.
 *
 * ═══ SO THE GAP IS AN ASSERTED FACT, NOT AN ALLOWANCE ══════════════════════
 * `PENDING_TRANSLATION` below is a checked-in list of the English keys the
 * four locales do not have yet. This suite asserts the REAL gap equals that
 * list EXACTLY, in both directions:
 *
 *   • a new English key that nobody listed  → RED. You cannot extract copy and
 *     forget to tell the translators; the gap has to be declared.
 *   • a listed key that IS now translated   → RED. The list cannot rot: the
 *     moment a translator lands a key, this test makes you delete the entry,
 *     so the file shrinks toward empty on its own.
 *
 * That is strictly STRONGER than the assertion it relaxes. The old one could
 * only say "complete or not". This one names every outstanding string, so the
 * work is visible in source rather than living in a report somebody read once.
 *
 * ═══ WHEN YOU ADD ENGLISH KEYS ═════════════════════════════════════════════
 * Run this suite. It fails and PRINTS the exact keys to paste in. Add them.
 *
 * ═══ WHEN YOU LAND A TRANSLATION ═══════════════════════════════════════════
 * Delete its key from the list below. When a namespace's array is empty, leave
 * the empty array: it is the statement "this namespace is fully translated",
 * and it is load-bearing for the direction check above.
 */
import { describe, it, expect } from "vitest";
import { en, NAMESPACE_NAMES, type NamespaceName } from "../en";
import { TRANSLATIONS } from "../catalogue";
import type { Locale } from "../locales";
import { PENDING_TRANSLATION } from "./pending-translations";

/** The four locales that carry a catalogue. English is the source, never a translation. */
const TRANSLATED_LOCALES = Object.keys(TRANSLATIONS) as Exclude<Locale, "en">[];

/** English keys a locale has no value for. */
function gapFor(locale: Exclude<Locale, "en">, ns: NamespaceName): string[] {
  const translated = TRANSLATIONS[locale]?.[ns] ?? {};
  return Object.keys(en[ns])
    .filter((key) => {
      const value = translated[key];
      // An EMPTY string is not a translation: `translate()` skips it and falls
      // through to English, so it belongs in the gap, not out of it.
      return typeof value !== "string" || value.trim().length === 0;
    })
    .sort();
}

describe("the gap between English and the four locales is declared, not discovered", () => {
  it("covers every locale that ships a catalogue", () => {
    // A fifth locale registered in TRANSLATIONS with no entry here would
    // otherwise be checked by nothing at all.
    expect(TRANSLATED_LOCALES.sort()).toEqual(["hi", "id", "tl", "ur"]);
    expect(Object.keys(PENDING_TRANSLATION).sort()).toEqual(
      [...NAMESPACE_NAMES].sort(),
    );
  });

  describe.each(TRANSLATED_LOCALES)("%s", (locale) => {
    it.each(NAMESPACE_NAMES)(
      "%s: the untranslated keys are exactly the declared ones",
      (ns) => {
        // Reported as a plain sorted array so a failure prints the keys
        // themselves, which is the list a translator is briefed from.
        expect(gapFor(locale, ns)).toEqual([...PENDING_TRANSLATION[ns]].sort());
      },
    );
  });
});
