/**
 * THE URDU CATALOGUE, checked against English.
 *
 * A translation file can only go wrong in a handful of ways, and every one of
 * them is cheap to catch here and expensive to catch on a production screen:
 *
 *   • an INVENTED key, which no call site will ever read;
 *   • a MANGLED `{token}`, which `interpolate()` leaves visible, so a typo
 *     ships as literal `{coutn}` in front of an editor;
 *   • an EMPTY value, which `translate()` skips silently back to English, so a
 *     "translated" screen quietly stays half-English;
 *   • an UNTRANSLATED value copied straight from English;
 *   • a RAW BIDI CONTROL CHARACTER (U+200E, U+200F, U+202A-U+202E). Urdu is
 *     right to left and the tokens and brand names inside it are left to
 *     right, so these are the obvious "fix", and they are the wrong one here:
 *     some of this repo's input sanitising strips control characters, and an
 *     invisible character is invisible in a diff too. The RTL layout owns
 *     rendering; the catalogue stays plain text.
 *
 * A MISSING key is deliberately NOT a failure. `PartialCatalogue` says a
 * half-translated namespace is the ordinary state and every missing key falls
 * through to English.
 */
import { describe, it, expect } from "vitest";
import { PENDING_TRANSLATION } from "./pending-translations";
import { en } from "../en";
import { jobs as urJobs } from "../ur/jobs";
import { marketplace as urMarketplace } from "../ur/marketplace";
import { earnings as urEarnings } from "../ur/earnings";
import { workspace as urWorkspace } from "../ur/workspace";
import { landing as urLanding } from "../ur/landing";
import type { Namespace } from "../catalogue";

const UR: Record<string, Namespace> = {
  jobs: urJobs,
  marketplace: urMarketplace,
  earnings: urEarnings,
  workspace: urWorkspace,
  landing: urLanding,
};

/** Every `{token}` in a string, as a set: order is the translator's choice. */
function tokens(value: string): Set<string> {
  return new Set(value.match(/\{(\w+)\}/g) ?? []);
}

/** U+200E, U+200F and the U+202A-U+202E embedding/override block. */
const BIDI_CONTROLS = /[\u200E\u200F\u202A-\u202E]/;

/** Arabic script, which Urdu is written in. */
const ARABIC_SCRIPT = /[\u0600-\u06FF\u0750-\u077F]/;

describe("the Urdu catalogue", () => {
  for (const [name, translated] of Object.entries(UR)) {
    const english = en[name as keyof typeof en] as Namespace;

    describe(name, () => {
      it("invents no key that English does not define", () => {
        const missing = Object.keys(translated).filter((key) => !(key in english));
        expect(missing).toEqual([]);
      });

      it("⚠️ carries EVERY {token} of the English string it replaces", () => {
        // The expensive mistake. A set comparison, because word order around a
        // token is exactly what translating is allowed to change.
        const broken: string[] = [];
        for (const [key, value] of Object.entries(translated)) {
          const wanted = tokens(english[key] ?? "");
          const got = tokens(value);
          if (wanted.size !== got.size || [...wanted].some((t) => !got.has(t))) {
            broken.push(`${key}: expected ${[...wanted].join(" ")} got ${[...got].join(" ")}`);
          }
        }
        expect(broken).toEqual([]);
      });

      it("has no empty value", () => {
        const empty = Object.entries(translated)
          .filter(([, value]) => value.trim().length === 0)
          .map(([key]) => key);
        expect(empty).toEqual([]);
      });

      it("⛔ contains no raw bidi control character", () => {
        const offenders = Object.entries(translated)
          .filter(([, value]) => BIDI_CONTROLS.test(value))
          .map(([key]) => key);
        expect(offenders).toEqual([]);
      });
    });
  }

  it("is actually written in Urdu, not copied English", () => {
    // Spot-checks rather than a blanket rule: a handful of values are legitimately
    // Latin-only (a URL placeholder, a bare handle example), so the sweep below
    // asks for a MAJORITY in Arabic script and these ask for specific strings.
    expect(urWorkspace["shell.nav.earnings"]).toBe("کمائی");
    expect(urJobs["view.action.pause"]).toBe("روکیں");
    expect(urMarketplace["claim.cta"]).toMatch(ARABIC_SCRIPT);
    expect(urEarnings["payout.title"]).toMatch(ARABIC_SCRIPT);
    expect(urWorkspace["onboarding.checklist.title"]).toMatch(ARABIC_SCRIPT);

    for (const translated of Object.values(UR)) {
      const values = Object.values(translated);
      const arabic = values.filter((value) => ARABIC_SCRIPT.test(value));
      expect(arabic.length).toBeGreaterThan(values.length * 0.9);
    }
  });

  it("translates the whole English surface except the DECLARED gap", () => {
    // ⚠️ NARROWED 2026-08-28, in one direction only, and not weakened. English
    // grows when hard-coded copy is extracted, and until four translators
    // catch up this locale is legitimately behind: `translate()` falls back to
    // English, so the product is correct meanwhile. The outstanding keys are
    // NAMED in `pending-translations.ts`, and `translation-gap.test.ts`
    // asserts the real gap equals that list exactly, in both directions.
    //
    // Counting is kept (rather than swapped for a key diff) because it is what
    // this suite already asserted, and a count that is right for the wrong
    // reason is caught by the sibling "invents no key" test above.
    for (const [name, translated] of Object.entries(UR)) {
      const ns = name as keyof typeof en;
      const english = en[ns] as Namespace;
      const pending = PENDING_TRANSLATION[ns].length;
      expect(Object.keys(translated)).toHaveLength(
        Object.keys(english).length - pending,
      );
    }
  });
});
