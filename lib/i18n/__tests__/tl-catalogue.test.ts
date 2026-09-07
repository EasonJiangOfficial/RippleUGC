/**
 * THE TAGALOG / FILIPINO CATALOGUE.
 *
 * What is worth testing about a translation is not the prose, which no test
 * can judge, but the three things that ship a visible defect:
 *
 *   1. AN INVENTED KEY. `MessageKey<N>` is derived from ENGLISH, so a key the
 *      English catalogue does not define can never be looked up. It is dead
 *      weight that reads as a shipped translation.
 *   2. A MANGLED `{token}`. `interpolate()` leaves an unmatched token IN PLACE
 *      on purpose, so one typo ships a literal `{coutn}` to a real editor.
 *      Compared as a SET: word order around a token is exactly what a
 *      translation is allowed to change, the token spelling is not.
 *   3. AN EMPTY VALUE. `translate()` treats "" as a missing translation and
 *      silently falls back to English, so a blank is not a blank, it is a
 *      lie about coverage.
 *
 * ⚠️ WHY THERE IS NO "IS IT NON-LATIN?" CHECK HERE, UNLIKE HINDI OR URDU.
 * Filipino is written in the LATIN alphabet, and the correct register for a
 * Manila video editor keeps English loanwords on purpose ("job", "claim",
 * "deliver", "upload", "marketplace"). A script check would pass on copied
 * English and fail on a correct translation, so it is worse than nothing.
 * The substitute is a DIFFERS-FROM-ENGLISH check on a sample of whole
 * sentences: short labels may legitimately match English word for word, a
 * paragraph never does.
 */
import { describe, it, expect } from "vitest";
import { PENDING_TRANSLATION } from "./pending-translations";
import { en, NAMESPACE_NAMES, type NamespaceName } from "../en";
import { workspace } from "../tl/workspace";
import { marketplace } from "../tl/marketplace";
import { earnings } from "../tl/earnings";
import { jobs } from "../tl/jobs";
import { landing } from "../tl/landing";

const tl: Record<NamespaceName, Record<string, string>> = {
  workspace,
  marketplace,
  earnings,
  jobs,
  landing,
};

/** Every `{token}` in a string, as a set, order and repetition discarded. */
function tokens(value: string): Set<string> {
  return new Set(value.match(/\{(\w+)\}/g) ?? []);
}

describe.each(NAMESPACE_NAMES)("tl/%s", (ns) => {
  const filipino = tl[ns];
  const english = en[ns] as Record<string, string>;

  it("invents no key the English catalogue does not define", () => {
    const invented = Object.keys(filipino).filter((k) => !(k in english));
    expect(invented).toEqual([]);
  });

  it("translates every English key except the DECLARED gap", () => {
    // ⚠️ NARROWED 2026-08-28, in one direction only, and not weakened. English
    // grows when hard-coded copy is extracted, and until four translators
    // catch up this locale is legitimately behind: `translate()` falls back to
    // English, so the product is correct meanwhile. The outstanding keys are
    // NAMED in `pending-translations.ts`, and `translation-gap.test.ts`
    // asserts the real gap equals that list exactly, in both directions. What
    // stays caught here is a key that is neither translated NOR declared.
    const missing = Object.keys(english).filter(
      (k) => !(k in filipino) && !PENDING_TRANSLATION[ns].includes(k),
    );
    expect(missing).toEqual([]);
  });

  it("⛔ carries exactly the same {tokens} as the English string", () => {
    // A SET comparison: the translator may move a token, never rename or drop
    // one. This is the guard that catches the expensive mistake.
    for (const [key, value] of Object.entries(filipino)) {
      expect([key, [...tokens(value)].sort()]).toEqual([
        key,
        [...tokens(english[key])].sort(),
      ]);
    }
  });

  it("has no empty value, which translate() would read as untranslated", () => {
    for (const [key, value] of Object.entries(filipino)) {
      expect([key, value.trim().length > 0]).toEqual([key, true]);
    }
  });
});

describe("the strings are actually in Filipino, not copied English", () => {
  // Whole sentences, one per namespace group. A short chip label ("Portfolio",
  // "Timezone", "Performance") is legitimately identical in both languages, so
  // only full sentences can carry this assertion.
  const SENTENCES: Array<[NamespaceName, string]> = [
    ["workspace", "application.country.help"],
    ["workspace", "become.pending.body"],
    ["workspace", "orgs.error.codeExpired"],
    ["workspace", "onboarding.checklist.incomplete"],
    ["marketplace", "board.description"],
    ["marketplace", "capacity.atLimit"],
    ["marketplace", "deliver.done"],
    ["marketplace", "lapse.claimTimeout.note"],
    ["earnings", "withdraw.notInstant"],
    ["earnings", "payout.maskNote"],
    ["earnings", "tax.why"],
    ["jobs", "list.error.title"],
    ["jobs", "view.empty.body"],
    ["jobs", "alert.detail.race"],
  ];

  it.each(SENTENCES)("%s / %s reads differently from the English", (ns, key) => {
    const english = (en[ns] as Record<string, string>)[key];
    expect(english).toBeTruthy();
    expect(tl[ns][key]).not.toBe(english);
  });

  it("leaves no whole sentence identical to its English source", () => {
    // Cheap sweep behind the named sample. A sentence is four or more words
    // ENDING in terminal punctuation; that last clause is what keeps the unit
    // line "{credits} credits · 1 credit = $1.00" out of it, whose only full
    // stop is inside a number and which is a formatted figure, not prose.
    const copied: string[] = [];
    for (const ns of NAMESPACE_NAMES) {
      const english = en[ns] as Record<string, string>;
      for (const [key, value] of Object.entries(tl[ns])) {
        const isSentence =
          value.trim().split(/\s+/).length >= 4 && /[.:?]$/.test(value.trim());
        if (isSentence && value === english[key]) copied.push(`${ns}.${key}`);
      }
    }
    expect(copied).toEqual([]);
  });
});
