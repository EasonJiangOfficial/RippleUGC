/**
 * lib/i18n/locales.ts — WHO THE EDITOR IS AND WHAT THEY READ.
 *
 * Owner, 2026-08-27, verbatim: *"also add a language selector in settings,
 * hindi, tagalog, indonesian, and pakastani that trnaslates everythign to their
 * lagnguage on editing side"* and *"when theyre creating their eidtor account
 * they should choose where theyre from, u.s, india, philipines, pakistan,
 * indonesia, and the languaeg switcher shoudl set the default language to
 * whatever chioce they select"*.
 *
 * "pakastani" is URDU. There is no language called Pakistani; Urdu is the
 * national language of Pakistan, so that is what the option says.
 *
 * ═══ NO i18n LIBRARY, AND THAT IS A DECISION ═══════════════════════════════
 * next-intl / i18next would be a FRAMEWORK-WIDE commitment (a middleware
 * locale segment, a routing change, a build-time message pipeline) bought for
 * ONE confined surface. This file plus lib/i18n/catalogue.ts is the whole
 * mechanism and imports nothing.
 *
 * ═══ PURE. NO PRISMA, NO react, NO next/*. ═════════════════════════════════
 * Read by a client component, an API route and a Zod schema alike.
 */

/** Every language the editor surface can render. */
export const LOCALE_CODES = ["en", "hi", "tl", "ur", "id"] as const;
export type Locale = (typeof LOCALE_CODES)[number];

/** The one locale every missing string falls back to. Never translated away. */
export const DEFAULT_LOCALE: Locale = "en";

export interface LocaleRecord {
  code: Locale;
  /** The language's name in English, for admin screens and logs. */
  englishName: string;
  /**
   * The name IN ITS OWN SCRIPT. This is what the selector shows, because
   * somebody who needs the Hindi option cannot necessarily read the word
   * "Hindi".
   */
  endonym: string;
  /**
   * ⚠️ THE LOCALE CARRIES ITS OWN DIRECTION so that nothing downstream has to
   * remember that Urdu is right-to-left. Every consumer reads `dir` off the
   * record; none of them hard-codes a locale code.
   */
  dir: "ltr" | "rtl";
}

export const LOCALES: Record<Locale, LocaleRecord> = {
  en: { code: "en", englishName: "English", endonym: "English", dir: "ltr" },
  hi: { code: "hi", englishName: "Hindi", endonym: "हिन्दी", dir: "ltr" },
  tl: { code: "tl", englishName: "Tagalog", endonym: "Tagalog", dir: "ltr" },
  // Urdu is written in the Nastaliq form of the Perso-Arabic script, right to
  // left. This one `rtl` is the entire RTL configuration surface.
  ur: { code: "ur", englishName: "Urdu", endonym: "اردو", dir: "rtl" },
  id: {
    code: "id",
    englishName: "Indonesian",
    endonym: "Bahasa Indonesia",
    dir: "ltr",
  },
};

/** The ordered list a `<select>` renders. English first, then the rest as asked. */
export const LOCALE_LIST: readonly LocaleRecord[] = LOCALE_CODES.map(
  (c) => LOCALES[c],
);

export function isLocale(value: unknown): value is Locale {
  return (
    typeof value === "string" && (LOCALE_CODES as readonly string[]).includes(value)
  );
}

/** NULL, junk or a retired code all resolve to English rather than throwing. */
export function toLocale(value: unknown): Locale {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

/** Reading direction for a locale. The one place `dir` is derived. */
export function localeDir(value: unknown): "ltr" | "rtl" {
  return LOCALES[toLocale(value)].dir;
}

// ─── COUNTRIES ────────────────────────────────────────────────────────────────

/**
 * The five the owner listed, in the order he listed them. ISO 3166-1 alpha-2,
 * so this is a real vocabulary rather than five strings we invented.
 */
export const COUNTRY_CODES = ["US", "IN", "PH", "PK", "ID"] as const;
export type CountryCode = (typeof COUNTRY_CODES)[number];

export interface CountryRecord {
  code: CountryCode;
  name: string;
  /**
   * The language this country SEEDS. The editor may change it in settings the
   * moment they arrive, and nothing ever re-derives the locale from the
   * country afterwards.
   */
  defaultLocale: Locale;
}

export const COUNTRIES: Record<CountryCode, CountryRecord> = {
  US: { code: "US", name: "United States", defaultLocale: "en" },
  IN: { code: "IN", name: "India", defaultLocale: "hi" },
  PH: { code: "PH", name: "Philippines", defaultLocale: "tl" },
  PK: { code: "PK", name: "Pakistan", defaultLocale: "ur" },
  ID: { code: "ID", name: "Indonesia", defaultLocale: "id" },
};

export const COUNTRY_LIST: readonly CountryRecord[] = COUNTRY_CODES.map(
  (c) => COUNTRIES[c],
);

export function isCountryCode(value: unknown): value is CountryCode {
  return (
    typeof value === "string" &&
    (COUNTRY_CODES as readonly string[]).includes(value)
  );
}

/** The country to language default map, as one lookup. Unknown ⇒ English. */
export function localeForCountry(value: unknown): Locale {
  return isCountryCode(value) ? COUNTRIES[value].defaultLocale : DEFAULT_LOCALE;
}
