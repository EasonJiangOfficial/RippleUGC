/**
 * lib/i18n/catalogue.ts — THE LOOKUP. Sixty lines, no dependency.
 *
 * ═══ A NAMESPACE IS A FLAT Record<string, string> ══════════════════════════
 * Dots inside a key ("deliver.cta") are part of the KEY, not a nesting level.
 * Nested catalogues need a walker, a "is this a leaf" check and a story for
 * what a partial branch means; a flat map needs `obj[key]`. Nothing about the
 * product needs the tree.
 *
 * ═══ A USER CAN NEVER SEE A RAW KEY, AND THAT IS ENFORCED BY THE TYPE ══════
 * `MessageKey<N>` is `keyof (typeof en)[N]`, so a key that is not in the
 * ENGLISH catalogue does not compile. A miss at RUNTIME can therefore only
 * mean a missing TRANSLATION, and that falls back to the English string, which
 * always exists. `humanizeKey` below is the last resort for the paths types
 * cannot reach (a cast, an `as any`, a key built at runtime): it renders the
 * last key segment as words, never `jobs.deliver.cta`.
 *
 * ═══ INTERPOLATION IS DUMB, ON PURPOSE ════════════════════════════════════
 * `{token}` is replaced by `vars.token`. That is the whole feature.
 *
 * ⛔ NO PLURAL ENGINE. Not one string on the editor surface needs one today:
 * the counted phrases in scope read "3 jobs" / "1 job" style and each side is
 * its own key ("jobs.count.one" / "jobs.count.many") chosen by the CALL SITE,
 * which costs one ternary and zero machinery. Hindi, Tagalog, Indonesian and
 * Urdu all have simple plural rules that a two-key split covers. If a string
 * ever genuinely needs three or more forms, add Intl.PluralRules HERE (it is
 * in every runtime we target, so it is still not a dependency) rather than
 * teaching every call site a new trick.
 *
 * ═══ PURE. NO react, NO next/*, NO prisma. ════════════════════════════════
 * The same function serves a client hook and, if a server component ever needs
 * it, a server render. Nothing about it is client-only.
 */
import { DEFAULT_LOCALE, localeDir, type Locale } from "./locales";
import { en, type NamespaceName } from "./en";

/** One namespace: a flat map of key to the string a user reads. */
export type Namespace = Record<string, string>;

/** Every key the ENGLISH catalogue defines for a namespace. */
export type MessageKey<N extends NamespaceName> = keyof (typeof en)[N] & string;

/** Values a `{token}` may be replaced with. Numbers are formatted by the caller. */
export type Vars = Record<string, string | number>;

/**
 * The non-English catalogues. Each is a PARTIAL of its English namespace: a
 * half-translated namespace is the ordinary state, and every key it is missing
 * falls through to English rather than to nothing.
 *
 * Empty today. Phase 3 adds `lib/i18n/<locale>/<namespace>.ts` and one import
 * per file; nothing else in this module changes.
 */
export type PartialCatalogue = Partial<Record<NamespaceName, Namespace>>;

/**
 * ⚠️ POPULATED 2026-08-28. This map was four empty objects, which is why the
 * language selector appeared to do nothing: every key fell through to English,
 * so the page was byte-identical in all five languages. Owner: *"the language
 * options says not translated yet, you should translate everything"*.
 *
 * All four locales now carry the FULL 668-key editor surface. They stay typed
 * as `PartialCatalogue` on purpose — a namespace may legitimately fall behind
 * English when a new key lands, and falling through to English is the correct
 * behaviour for a missing key. Full today is not a promise of full forever.
 *
 * `hasTranslations()` below reads this map directly, so registering a locale
 * here is the ONE step that turns it on in the selector. There is no second
 * switch to remember.
 */
import { workspace as hiWorkspace } from "./hi/workspace";
import { marketplace as hiMarketplace } from "./hi/marketplace";
import { earnings as hiEarnings } from "./hi/earnings";
import { jobs as hiJobs } from "./hi/jobs";
import { workspace as tlWorkspace } from "./tl/workspace";
import { marketplace as tlMarketplace } from "./tl/marketplace";
import { earnings as tlEarnings } from "./tl/earnings";
import { jobs as tlJobs } from "./tl/jobs";
import { workspace as urWorkspace } from "./ur/workspace";
import { marketplace as urMarketplace } from "./ur/marketplace";
import { earnings as urEarnings } from "./ur/earnings";
import { jobs as urJobs } from "./ur/jobs";
import { workspace as idWorkspace } from "./id/workspace";
import { marketplace as idMarketplace } from "./id/marketplace";
import { earnings as idEarnings } from "./id/earnings";
import { jobs as idJobs } from "./id/jobs";
/**
 * ⚠️ THE LANDING NAMESPACE, 2026-08-31. One file per locale rather than four,
 * because the English side is split by COMPONENT (three fragments, so three
 * extractions could run at once) while translation parallelises by LANGUAGE.
 */
import { landing as hiLanding } from "./hi/landing";
import { landing as tlLanding } from "./tl/landing";
import { landing as urLanding } from "./ur/landing";
import { landing as idLanding } from "./id/landing";

export const TRANSLATIONS: Record<Exclude<Locale, "en">, PartialCatalogue> = {
  hi: {
    workspace: hiWorkspace,
    marketplace: hiMarketplace,
    earnings: hiEarnings,
    jobs: hiJobs,
    landing: hiLanding,
  },
  tl: {
    workspace: tlWorkspace,
    marketplace: tlMarketplace,
    earnings: tlEarnings,
    jobs: tlJobs,
    landing: tlLanding,
  },
  ur: {
    workspace: urWorkspace,
    marketplace: urMarketplace,
    earnings: urEarnings,
    jobs: urJobs,
    landing: urLanding,
  },
  id: {
    workspace: idWorkspace,
    marketplace: idMarketplace,
    earnings: idEarnings,
    jobs: idJobs,
    landing: idLanding,
  },
};

/**
 * ⚠️ THE `$` LANDS ON THE WRONG SIDE IN URDU WITHOUT THESE.
 *
 * `$266.50` renders as `266.50$` for an Urdu editor. It is not a font bug and
 * not a typo in the catalogue — the text node is correct and the RENDERING is
 * not. The Unicode bidi algorithm does it:
 *
 *   · W2 types the digits as AN (Arabic Number), because the nearest strong
 *     character before them is Urdu.
 *   · W5 would have absorbed the `$` into the number — but it only promotes a
 *     European Terminator next to EN, and these are AN.
 *   · W6 therefore leaves `$` a neutral, and it falls to the paragraph
 *     direction, which is RTL. So it goes to the right of the figure.
 *
 * FIRST STRONG ISOLATE (U+2068) … POP DIRECTIONAL ISOLATE (U+2069) around the
 * substituted value makes it its own bidi run, so the paragraph cannot reach
 * inside and reorder it. One change here fixes every money figure, every `·`
 * separator, every URL and every Latin brand name that arrives as a `{token}`,
 * with no component edits and nothing added to any catalogue file.
 *
 * ⛔ RTL LOCALES ONLY. These are invisible characters, and adding them to every
 * interpolated string in every language would break exact-text assertions
 * across the existing suite (`getByText("Send clips to Dana")` stops matching)
 * for no benefit — an LTR paragraph never reorders an LTR value. Gated in
 * `translate()` on `localeDir(locale) === "rtl"`, so today only Urdu pays.
 *
 * ⚠️ This is also why the catalogues themselves hold NO bidi control
 * characters: this repo strips control/bidi characters from input, so an
 * isolate written into a catalogue file would be silent sabotage in a diff.
 * `lib/i18n/__tests__/ur-catalogue.test.ts` pins their absence. The isolation
 * belongs HERE, at substitution time, and nowhere else.
 */
const FSI = "\u2068";
const PDI = "\u2069";

/**
 * `{token}` to `vars.token`. A token with no matching var is LEFT IN PLACE
 * deliberately: blanking it silently produces "You have  jobs waiting", which
 * reads as a rendering bug with no clue in it, while a visible `{count}` names
 * the call site that forgot an argument.
 */
export function interpolate(
  template: string,
  vars?: Vars,
  /**
   * Wrap each substituted value in FSI…PDI so the surrounding paragraph's
   * direction cannot reorder it. ONLY passed for an RTL locale — see below.
   */
  isolate = false,
): string {
  if (!vars) return template;
  // ⚠️ A CURRENCY SYMBOL IMMEDIATELY BEFORE THE TOKEN IS PART OF THE VALUE.
  //
  // Isolating only the substituted digits was not enough, and the landing page
  // proved it: `"${amount}"` rendered as `2,840$` for an Urdu reader. The
  // isolate stops the paragraph reordering the INSIDE of the number, but the
  // `$` sits OUTSIDE it, still a neutral character in an RTL paragraph, so
  // bidi rule L1 still flushes it to the right. The symbol has to be inside
  // the same isolated run as the figure it belongs to.
  //
  // Captured from the TEMPLATE rather than sniffed from the value, so a
  // catalogue that writes `"${price}/mo"` needs no change and no call site has
  // to pre-format money. LTR is byte-identical either way: `isolate` is false
  // and the symbol is simply concatenated back where it already was.
  return template.replace(/([$€£¥₹₨])?\{(\w+)\}/g, (whole, currency: string | undefined, token: string) => {
    if (!(token in vars)) return whole;
    const body = `${currency ?? ""}${String(vars[token])}`;
    return isolate ? `${FSI}${body}${PDI}` : body;
  });
}

/**
 * LAST RESORT for a key types could not check. "jobs.deliver.cta" becomes
 * "Cta", not "jobs.deliver.cta".
 *
 * ponytail: last-segment humanising is a crude English guess, and it is only
 * ever reached through a cast. If a real surface starts hitting it, the fix is
 * the missing English string, not a smarter guesser.
 */
export function humanizeKey(key: string): string {
  const last = key.split(".").pop() ?? key;
  const words = last
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim();
  if (!words) return "";
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

/**
 * Resolve ONE string. The whole mechanism.
 *
 * Order: the active locale's translation, then English, then the humanised
 * key. Every step interpolates, so a translated string keeps its `{name}`.
 */
export function translate<N extends NamespaceName>(
  locale: Locale,
  namespace: N,
  key: MessageKey<N>,
  vars?: Vars,
): string {
  // Narrowed rather than cast: `TRANSLATIONS` has no "en" entry BY DESIGN,
  // because English is the fallback and can never be a translation of itself.
  // An RTL paragraph reorders a Latin value dropped into it, so every
  // substitution in an RTL locale is isolated. Applies to the ENGLISH fallback
  // too: a half-translated Urdu page still renders English inside an RTL
  // paragraph, and that is exactly where the `$` flips.
  const isolate = localeDir(locale) === "rtl";
  if (locale !== DEFAULT_LOCALE) {
    const translated = TRANSLATIONS[locale as Exclude<Locale, "en">]?.[namespace]?.[key];
    if (typeof translated === "string" && translated.length > 0) {
      return interpolate(translated, vars, isolate);
    }
  }
  const english = (en[namespace] as Namespace)[key];
  if (typeof english === "string" && english.length > 0) {
    return interpolate(english, vars, isolate);
  }
  return humanizeKey(key);
}

/** A namespace-bound `t`, which is what every call site actually holds. */
export type Translator<N extends NamespaceName> = (
  key: MessageKey<N>,
  vars?: Vars,
) => string;

/**
 * Bind a locale and a namespace. Used directly by anything OUTSIDE React (a
 * server component, an API route, a test); the client hook wraps this.
 */
export function translatorFor<N extends NamespaceName>(
  locale: Locale,
  namespace: N,
): Translator<N> {
  return (key, vars) => translate(locale, namespace, key, vars);
}

/**
 * DOES THIS LANGUAGE ACTUALLY SHIP ANY STRINGS YET?
 *
 * Every catalogue in `TRANSLATIONS` is empty: the plumbing landed, the
 * translation CONTENT never did. Without this the selector is a lie — you pick
 * हिन्दी, the choice is saved to the database, read back and applied, and then
 * all 469 keys fall through to English, so the page does not change by one
 * word and the feature reads as broken. It is not broken. It is unbuilt, and
 * the UI has to say so instead of pretending.
 *
 * Derived FROM `TRANSLATIONS` rather than from a hand-kept list of "ready"
 * locales, so the moment a real catalogue is dropped in the option turns
 * itself on and there is no second place to remember to edit.
 */
export function hasTranslations(locale: Locale): boolean {
  if (locale === DEFAULT_LOCALE) return true;
  const catalogue = TRANSLATIONS[locale as Exclude<Locale, "en">];
  return Object.values(catalogue ?? {}).some(
    (namespace) => Object.keys(namespace).length > 0,
  );
}
