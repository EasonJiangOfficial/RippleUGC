/**
 * THE HINDI CATALOGUE, checked against English.
 *
 * `lib/i18n/hi/*` is a translation, not a second source of truth, so the only
 * things worth asserting are the ways a translation can be WRONG in a way no
 * human reviewer of a 400-key file reliably spots:
 *
 *   1. AN INVENTED KEY. `MessageKey<N>` is derived from ENGLISH, so a key that
 *      exists only in Hindi is unreachable dead weight, and usually a typo of a
 *      real key that therefore silently falls back to English forever.
 *   2. A LOST OR MISSPELLED `{token}`. This is the expensive one.
 *      `interpolate()` leaves an unmatched token VISIBLE, so `{coutn}` ships to
 *      a real editor's screen as literal `{coutn}`. Compared as a SET: word
 *      order around a token is exactly what translating is allowed to change,
 *      so only the set of tokens has to match, never their order or count.
 *   3. AN EMPTY VALUE, which `translate` treats as no translation at all.
 *   4. COPIED ENGLISH. A file of English strings passes 1 to 3 perfectly and
 *      translates nothing, so a sample is checked for actual Devanagari.
 *
 * The Hindi files are imported DIRECTLY rather than through `TRANSLATIONS`,
 * because registration in lib/i18n/catalogue.ts is a separate step and this
 * suite must be able to fail on the content before then.
 */
import { describe, it, expect } from "vitest";
import { PENDING_TRANSLATION } from "./pending-translations";
import { en, type NamespaceName } from "../en";
import { workspace as hiWorkspace } from "../hi/workspace";
import { marketplace as hiMarketplace } from "../hi/marketplace";
import { earnings as hiEarnings } from "../hi/earnings";
import { jobs as hiJobs } from "../hi/jobs";
import { landing as hiLanding } from "../hi/landing";
import type { Namespace } from "../catalogue";

const HI: Record<NamespaceName, Namespace> = {
  workspace: hiWorkspace,
  marketplace: hiMarketplace,
  earnings: hiEarnings,
  jobs: hiJobs,
  landing: hiLanding,
};

/** Every distinct `{token}` in a string. A SET: order and repeats do not matter. */
function tokens(value: string): Set<string> {
  return new Set(value.match(/\{(\w+)\}/g) ?? []);
}

const DEVANAGARI = /[ऀ-ॿ]/;

describe.each(Object.keys(HI) as NamespaceName[])("hi/%s", (ns) => {
  const english = en[ns] as Namespace;
  const hindi = HI[ns];

  it("invents no key English does not define", () => {
    const invented = Object.keys(hindi).filter((k) => !(k in english));
    expect(invented).toEqual([]);
  });

  it("⛔ keeps every {token} English has, spelled identically", () => {
    // A set comparison, reported key by key so a failure names the string.
    const mismatched: string[] = [];
    for (const [key, value] of Object.entries(hindi)) {
      const source = english[key];
      if (typeof source !== "string") continue;
      const want = [...tokens(source)].sort();
      const got = [...tokens(value)].sort();
      if (want.join(",") !== got.join(",")) {
        mismatched.push(`${key}: expected ${want.join(" ")}, got ${got.join(" ")}`);
      }
    }
    expect(mismatched).toEqual([]);
  });

  it("has no empty value, which translate() reads as no translation at all", () => {
    const blank = Object.entries(hindi)
      .filter(([, v]) => typeof v !== "string" || v.trim().length === 0)
      .map(([k]) => k);
    expect(blank).toEqual([]);
  });

  it("translates the whole namespace, minus the DECLARED gap", () => {
    // ⚠️ NARROWED 2026-08-28, in one direction only, and not weakened.
    //
    // English GROWS whenever a screenful of hard-coded copy is extracted, and
    // until four translators catch up this locale is legitimately behind. The
    // product is correct throughout that window: `translate()` falls back to
    // the English string. A test that goes red on a correct product is a test
    // somebody deletes, and deleting THIS one is how the catalogue rots.
    //
    // So the outstanding keys are named in `pending-translations.ts` and
    // `translation-gap.test.ts` asserts the REAL gap equals that list EXACTLY,
    // in BOTH directions: an undeclared new key is red, and a declared key
    // that has since been translated is also red. What this assertion still
    // catches, and nothing else does, is the third case: a key that is neither
    // translated NOR declared pending.
    const expected = Object.keys(english)
      .filter((key) => !PENDING_TRANSLATION[ns].includes(key))
      .sort();
    expect(Object.keys(hindi).sort()).toEqual(expected);
  });
});

describe("the Hindi is actually Hindi", () => {
  it("writes a sample of real, load-bearing strings in Devanagari", () => {
    // Hand-picked across all four namespaces, and deliberately strings a user
    // reads rather than aria labels: if a lazy copy of the English file were
    // ever dropped in, these are the first values that would give it away.
    const sample: Array<[NamespaceName, string]> = [
      ["workspace", "shell.nav.earnings"],
      ["workspace", "orgs.title"],
      ["workspace", "onboarding.checklist.title"],
      ["marketplace", "board.title"],
      ["marketplace", "claim.cta"],
      ["marketplace", "deliver.cta"],
      ["earnings", "withdraw.available.title"],
      ["earnings", "payout.title"],
      ["earnings", "staff.title"],
      ["jobs", "view.title"],
      ["jobs", "list.error.retry"],
      ["jobs", "assets.kind.video"],
    ];
    for (const [ns, key] of sample) {
      const value = HI[ns][key];
      expect(value, `${ns}.${key} is missing`).toBeTruthy();
      expect(DEVANAGARI.test(value), `${ns}.${key} is not translated: ${value}`).toBe(true);
      expect(value, `${ns}.${key} is still the English string`).not.toBe(
        (en[ns] as Namespace)[key],
      );
    }
  });

  it("leaves brand and platform names in Latin script", () => {
    // Translating "Ripple" or "Discord" into Devanagari makes them unfindable:
    // the Discord server, the PayPal login and the IRS site are all in English.
    expect(hiWorkspace["become.heading.approved"]).toContain("Ripple");
    expect(hiWorkspace["onboarding.discord.title"]).toContain("Discord");
    expect(hiEarnings["payout.email.label"].replace("{method}", "PayPal")).toContain("PayPal");
    expect(hiEarnings["payout.email.label"].replace("{method}", "Wise")).toContain("Wise");
    expect(hiMarketplace["deliver.formats"]).toContain("MP4");
  });
});
