/**
 * The editor i18n plumbing. Phase 1 ships no translated strings, so what is
 * worth testing is the MECHANISM: the fallback chain, the interpolation, the
 * country to language seed, and the one fact that will break a layout if it is
 * ever wrong — Urdu reads right to left.
 */
import { describe, it, expect } from "vitest";
import {
  COUNTRIES,
  COUNTRY_CODES,
  COUNTRY_LIST,
  DEFAULT_LOCALE,
  LOCALES,
  LOCALE_CODES,
  LOCALE_LIST,
  isCountryCode,
  isLocale,
  localeDir,
  localeForCountry,
  toLocale,
  type Locale,
} from "../locales";
import {
  TRANSLATIONS,
  hasTranslations,
  humanizeKey,
  interpolate,
  translate,
  translatorFor,
} from "../catalogue";
import { en, NAMESPACE_NAMES } from "../en";

describe("the five languages the owner asked for", () => {
  it("is exactly English, Hindi, Tagalog, Urdu and Indonesian", () => {
    expect([...LOCALE_CODES]).toEqual(["en", "hi", "tl", "ur", "id"]);
  });

  it("shows every language in its own script, not in English", () => {
    // Somebody who needs the Hindi option cannot necessarily read the word
    // "Hindi", so an endonym that is just the English name is a bug for every
    // language except English itself.
    expect(LOCALES.hi.endonym).toBe("हिन्दी");
    expect(LOCALES.ur.endonym).toBe("اردو");
    expect(LOCALES.id.endonym).toBe("Bahasa Indonesia");
    expect(LOCALE_LIST).toHaveLength(LOCALE_CODES.length);
  });

  it("⚠️ URDU IS RIGHT TO LEFT AND EVERY OTHER LANGUAGE IS NOT", () => {
    expect(localeDir("ur")).toBe("rtl");
    for (const code of LOCALE_CODES) {
      if (code === "ur") continue;
      expect(localeDir(code)).toBe("ltr");
    }
  });

  it("resolves junk, null and a retired code to English rather than throwing", () => {
    expect(toLocale(null)).toBe(DEFAULT_LOCALE);
    expect(toLocale("klingon")).toBe(DEFAULT_LOCALE);
    expect(toLocale(7)).toBe(DEFAULT_LOCALE);
    // And a locale we cannot resolve must still have a direction.
    expect(localeDir(undefined)).toBe("ltr");
    expect(isLocale("hi")).toBe(true);
    expect(isLocale("hi-IN")).toBe(false);
  });
});

describe("country to language, the signup seed", () => {
  it("is exactly the owner's five countries", () => {
    expect([...COUNTRY_CODES]).toEqual(["US", "IN", "PH", "PK", "ID"]);
    expect(COUNTRY_LIST.map((c) => c.name)).toEqual([
      "United States",
      "India",
      "Philippines",
      "Pakistan",
      "Indonesia",
    ]);
  });

  it("maps each country to the language the owner named for it", () => {
    // "pakastani" is URDU. There is no language called Pakistani.
    expect(localeForCountry("US")).toBe("en");
    expect(localeForCountry("IN")).toBe("hi");
    expect(localeForCountry("PH")).toBe("tl");
    expect(localeForCountry("PK")).toBe("ur");
    expect(localeForCountry("ID")).toBe("id");
  });

  it("every country seeds a language that actually exists", () => {
    for (const c of COUNTRY_LIST) {
      expect(LOCALE_CODES).toContain(c.defaultLocale);
    }
    expect(Object.keys(COUNTRIES)).toHaveLength(COUNTRY_CODES.length);
  });

  it("falls back to English for a country we do not offer", () => {
    expect(localeForCountry("FR")).toBe(DEFAULT_LOCALE);
    expect(localeForCountry(null)).toBe(DEFAULT_LOCALE);
    expect(isCountryCode("US")).toBe(true);
    expect(isCountryCode("us")).toBe(false);
  });
});

describe("interpolation", () => {
  it("replaces {token} with the variable of that name", () => {
    expect(interpolate("You have {count} jobs", { count: 3 })).toBe(
      "You have 3 jobs",
    );
    expect(interpolate("Hi {name}, {name}", { name: "Noa" })).toBe(
      "Hi Noa, Noa",
    );
  });

  it("leaves an unsupplied token visible instead of blanking it", () => {
    // "You have  jobs" reads as a rendering bug with no clue in it. A visible
    // {count} names the call site that forgot an argument.
    expect(interpolate("You have {count} jobs", {})).toBe(
      "You have {count} jobs",
    );
    expect(interpolate("No vars here")).toBe("No vars here");
  });
});

describe("⛔ a user can never be shown a raw key", () => {
  it("renders words, not a dotted path, for a key nothing defines", () => {
    // Only reachable through a cast — the type refuses an unknown key — but
    // this is the guarantee, so it is tested at the boundary types cannot see.
    const missing = translate(
      "en",
      "jobs",
      "deliver.cta" as never,
    );
    expect(missing).not.toContain(".");
    expect(missing).toBe("Cta");
  });

  it("humanizes camelCase, kebab and snake key segments", () => {
    expect(humanizeKey("jobs.claimButtonLabel")).toBe("Claim button label");
    expect(humanizeKey("a.b.two_words")).toBe("Two words");
    expect(humanizeKey("a.b.two-words")).toBe("Two words");
    expect(humanizeKey("solo")).toBe("Solo");
  });
});

describe("the fallback chain", () => {
  const NS = "jobs" as const;
  const KEY = "test.only.key" as never;

  it("falls back to English when the locale has no translation", () => {
    // Phase 1 ships an empty English catalogue, so populate BOTH sides here
    // rather than depending on strings phase 2 has not written yet.
    (en[NS] as Record<string, string>)["test.only.key"] = "Deliver by {when}";
    try {
      expect(translate("hi", NS, KEY, { when: "Friday" })).toBe(
        "Deliver by Friday",
      );

      TRANSLATIONS.hi[NS] = { "test.only.key": "{when} तक भेजें" };
      expect(translate("hi", NS, KEY, { when: "Friday" })).toBe(
        "Friday तक भेजें",
      );

      // An EMPTY translation is a missing one, not an intentional blank.
      TRANSLATIONS.hi[NS] = { "test.only.key": "" };
      expect(translate("hi", NS, KEY, { when: "Friday" })).toBe(
        "Deliver by Friday",
      );

      // English never reads its own translation table.
      TRANSLATIONS.hi[NS] = { "test.only.key": "नहीं" };
      expect(translate("en", NS, KEY, { when: "Friday" })).toBe(
        "Deliver by Friday",
      );
    } finally {
      delete TRANSLATIONS.hi[NS];
      delete (en[NS] as Record<string, string>)["test.only.key"];
    }
  });

  it("binds a namespace once, for the call sites", () => {
    (en[NS] as Record<string, string>)["test.only.key"] = "Claim";
    try {
      const t = translatorFor("ur", NS);
      expect(t(KEY)).toBe("Claim");
    } finally {
      delete (en[NS] as Record<string, string>)["test.only.key"];
    }
  });
});

describe("the catalogue skeleton phase 2 fills", () => {
  it("has one namespace per translation group, and five of them", () => {
    // ⚠️ FIVE SINCE 2026-08-31. The first four are the editor surface. The
    // fifth is the LANDING page — the owner asked for a language selector in
    // the marketing nav that actually translates the marketing page, which
    // widened the "ONE confined surface" boundary lib/i18n/locales.ts used to
    // state. It is a namespace, not a second i18n mechanism.
    expect(NAMESPACE_NAMES.sort()).toEqual([
      "earnings",
      "jobs",
      "landing",
      "marketplace",
      "workspace",
    ]);
  });

  it("gives every non-English locale a slot, and English none", () => {
    // English is the fallback, so a table of English translations of English
    // would be a second source of truth for the same strings.
    expect(Object.keys(TRANSLATIONS).sort()).toEqual(["hi", "id", "tl", "ur"]);
    expect(TRANSLATIONS).not.toHaveProperty("en");
  });
});

describe("⛔ a language with no strings must not look like a working choice", () => {
  // Reported 2026-08-28: *"changing languages on the editor side does not
  // work"*. It DID work — the choice reached the database and was read back —
  // but every one of the English keys fell through unchanged, because no
  // catalogue was ever written. `hasTranslations` is what lets the selector
  // tell the truth about that instead of accepting a click that does nothing.
  it("is true for English, which is the fallback and always present", () => {
    expect(hasTranslations("en")).toBe(true);
  });

  it("is false for every locale whose catalogue is still empty", () => {
    // Driven off TRANSLATIONS' own keys, so a locale added later is covered
    // without editing this loop. English is absent from it by design.
    for (const [code, catalogue] of Object.entries(TRANSLATIONS)) {
      const anyStrings = Object.values(catalogue).some(
        (ns) => Object.keys(ns ?? {}).length > 0,
      );
      expect(hasTranslations(code as Locale)).toBe(anyStrings);
    }
  });

  it("follows the CATALOGUE, both ways — it is derived, never a hard-coded list", () => {
    // ⚠️ REWRITTEN 2026-08-28. This used to open with
    // `expect(hasTranslations("hi")).toBe(false)`, which was true only while
    // every catalogue was empty. All four locales now carry the full 402-key
    // surface, so that opening line asserted a fact about the WORLD (Hindi is
    // untranslated) rather than about the MECHANISM (the flag tracks the
    // catalogue). The mechanism is the part worth guarding, and it is what
    // stops someone re-introducing a hard-coded "ready locales" list.
    //
    // So drive it in BOTH directions on a locale whatever its real contents:
    // emptied it must go false, restored it must go true.
    const restore = TRANSLATIONS.hi;
    try {
      TRANSLATIONS.hi = {};
      expect(hasTranslations("hi"), "empty catalogue must read as not ready").toBe(false);

      TRANSLATIONS.hi = { jobs: { "queue.title": "काम" } };
      expect(hasTranslations("hi"), "one string is enough to turn it on").toBe(true);
    } finally {
      TRANSLATIONS.hi = restore;
    }
    // And the real catalogue is genuinely populated, so the selector offers it.
    expect(hasTranslations("hi")).toBe(true);
  });

  it("every shipped locale is now actually translated", () => {
    // The owner asked for all four to be translated, so assert the OUTCOME
    // too — not just the mechanism. If a locale is ever emptied or a catalogue
    // fails to register, this is the line that says so.
    for (const code of Object.keys(TRANSLATIONS)) {
      expect(hasTranslations(code as Locale), `${code} should be translated`).toBe(true);
    }
  });
});

describe("⚠️ RTL substitution is bidi-isolated, LTR is left alone", () => {
  // THE BUG: an Urdu editor saw their balance as `266.50$`. The catalogue was
  // right and the DOM text node was right — the Unicode bidi algorithm moved
  // the `$` at render time, because W2 types digits after Urdu as AN, W5 never
  // fires (it only promotes ET beside EN), and the neutral `$` falls to the
  // paragraph direction. FSI…PDI around the substituted value stops that.
  const FSI = "\u2068";
  const PDI = "\u2069";

  it("wraps a substituted value, AND its currency symbol, for an RTL locale", () => {
    // ⚠️ THE FIXTURE USED TO PASS "$266.50" AND THAT WAS WRONG TWICE OVER.
    // The catalogue string already writes the symbol ("...still ${available}"),
    // and the real call site (components/editor/EditorEarningsView.tsx) passes
    // `summary.availableCredits`, a BARE NUMBER. So the old fixture rendered
    // "$$266.50" and the assertion still passed, because it only looked for
    // the isolated half.
    //
    // Corrected, it now pins the thing that was actually broken: the `$` has
    // to be INSIDE the isolate. With it outside, the symbol is a neutral in an
    // RTL paragraph and bidi rule L1 flushes it to the right, which is how the
    // landing page rendered "2,840$" for an Urdu reader.
    const out = translate("ur", "earnings", "withdraw.open.held" as never, {
      available: "266.50",
      held: "266.50",
    });
    expect(out).toContain(`${FSI}$266.50${PDI}`);
    // And nothing is left stranded outside it.
    expect(out).not.toContain(`$${FSI}`);
  });

  it("⛔ does NOT wrap for any LTR locale — invisible characters would break exact-text assertions", () => {
    // Not a style preference: `getByText("...")` across the existing suite
    // stops matching if these appear, and an LTR paragraph never reorders an
    // LTR value, so there is nothing to buy with the risk.
    for (const locale of ["en", "hi", "tl", "id"] as const) {
      const out = translate(locale, "earnings", "withdraw.open.held" as never, {
        available: "$266.50",
        held: "$266.50",
      });
      expect(out, locale).not.toContain(FSI);
      expect(out, locale).not.toContain(PDI);
    }
  });

  it("isolates the ENGLISH FALLBACK too, when the locale is RTL", () => {
    // A half-translated Urdu page still renders English strings inside an RTL
    // paragraph — which is precisely where the `$` flips. The fallback path
    // must isolate as well, or the bug survives every gap in the catalogue.
    const out = interpolate("Balance {amount}", { amount: "$10.00" }, true);
    expect(out).toBe(`Balance ${FSI}$10.00${PDI}`);
  });

  it("leaves an unmatched token visible, isolated or not", () => {
    // The existing contract: a token with no var stays on screen so the call
    // site that forgot an argument is named. Isolation must not swallow it.
    expect(interpolate("Hi {name}", {}, true)).toBe("Hi {name}");
    expect(interpolate("Hi {name}", {}, false)).toBe("Hi {name}");
  });
});
