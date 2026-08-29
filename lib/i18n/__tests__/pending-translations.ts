/**
 * ⚠️ THE OUTSTANDING TRANSLATION WORK, ENUMERATED. Currently 164 keys.
 *
 * These are ENGLISH keys that hi, tl, ur and id have no value for yet.
 * Every one of them RENDERS CORRECTLY today: `translate()` falls back to the
 * English string, which always exists. So this is not a bug list, it is a
 * WORK list, and it is checked in so the work is visible in source instead of
 * living in a report somebody read once.
 *
 * ═══ A SNAPSHOT, AND `translation-gap.test.ts` PINS IT ═════════════════
 * That suite asserts the REAL gap equals this list EXACTLY, in both
 * directions, so the list can neither miss a newly extracted key nor keep a
 * key somebody has since translated. See its docblock for the argument.
 *
 * ═══ HOW TO SHRINK IT ═════════════════════════════════════════
 * Translate a key into all four locales, then DELETE it from here. When a
 * namespace empties, leave the `[]`: the empty array is the statement "this
 * namespace is fully translated", and the parity test in each locale's own
 * suite reads it.
 *
 * ⛔ DO NOT add a key here to silence a red test. A key belongs here only
 * because four translations are genuinely outstanding. Adding one to dodge a
 * failure converts a translation gap into a permanent English string.
 */
import type { NamespaceName } from "../en";

export const PENDING_TRANSLATION: Record<NamespaceName, readonly string[]> = {
  // ⚠️ EMPTY, 2026-08-28, AND THAT IS THE POINT.
  //
  // All 164 keys extracted by the editor-surface widening are now translated in
  // hi, tl, ur and id, and so are the 95 the SECOND pass added on 2026-08-28
  // (found by rendering every editor page in Tagalog and diffing it against the
  // same page in English, not by scanning source). English is 668 keys across
  // the four namespaces and every locale matches it exactly: verified independently of the four translator
  // agents' own reports — 0 missing, 0 invented, 0 `{token}` mismatches, 0 empty
  // values, 0 em dashes, 0 bidi control characters, across all 2,264 strings.
  //
  // An empty array per namespace is a STATEMENT: "this namespace is fully
  // translated." Each locale's own catalogue test reads these arrays, so leaving
  // them empty is what makes those suites demand full parity again.
  //
  // ⛔ THE RULE THAT KEEPS THIS FILE HONEST: a key belongs here ONLY because
  // four translations are genuinely outstanding. Never add one to silence a red
  // test — that converts a translation gap into a permanent English string, and
  // the whole point of this file is that the gap stays VISIBLE in source
  // instead of living in a report somebody read once.
  marketplace: [],
  jobs: [],
  earnings: [],
  // ⚠️ NOT EMPTY AGAIN AS OF 2026-08-29, and that is a WORK item, not a dodge.
  // The editor onboarding "put the page away / bring it back" control (owner:
  // *"After the editor completes the onboarding they should be able to dismiss
  // the page and it should disappear"*, *"it should be in the nav bar"*) needed
  // five new English strings. The four translations are genuinely outstanding —
  // the branch that added them was explicitly barred from editing
  // lib/i18n/{hi,tl,ur,id}/**, so they are listed here rather than silently
  // rendering English from a "complete" catalogue, which is the exact failure
  // shape this file exists to prevent. DELETE these five once translated.
  workspace: [
    "onboarding.title",
    "onboarding.putAway.body",
    "onboarding.putAway.action",
    "onboarding.bringBack.body",
    "onboarding.bringBack.action",
  ],
};
