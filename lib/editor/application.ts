/**
 * lib/editor/application.ts — THE EDITOR APPLICATION QUESTIONS, AND THE ONE
 * SCHEMA THAT VALIDATES THEM.
 *
 * A stranger applies at /become-editor. These are the questions they answer and
 * this is the only place their shape is decided; the answers land verbatim in
 * `EditorProfile.answers` (a Json column, deliberately — the question SET is
 * product copy that will change, and a migration per wording change is a tax
 * with no payer).
 *
 * ⚠️ NO EMAIL FIELD, DELIBERATELY. Applying requires a session, so Ripple
 * already holds the address on `User.email`. A second "contact email" would be a
 * field that can DISAGREE with the account, and the first time it did, the
 * approval mail would go to the address nobody reads. The form SHOWS the account
 * address instead and says that is where the reply comes from.
 *
 * ⛔ NO PAYOUT DETAILS, NO TAX FORM, NO PAY RATE. Ripple's editor onboarding on
 * this branch has no money step at all — there is no payout account, no tax
 * form and no marketplace rate to collect. Asking a stranger for payment details
 * before anyone has agreed to work with them would also store personal data for
 * applications that get declined.
 *
 * ═══ PURE. NO PRISMA, NO next/*. ═══════════════════════════════════════════
 * The option lists are rendered by a CLIENT component and the schema runs in the
 * route, so this module imports nothing but `zod` and `lib/i18n/locales`, which
 * is itself dependency-free.
 */
import { z } from "zod";
import { COUNTRY_CODES } from "@/lib/i18n/locales";

/** Every answer is length-capped; a free-text box is an upload channel. */
const MAX_PORTFOLIO_LINKS = 5;
const MAX_URL_LENGTH = 500;
const MAX_WEEKLY_CAPACITY = 20;

/**
 * ⛔ THE SCHEME CHECK, WHICH `z.string().url()` DOES NOT DO.
 * `new URL("javascript:alert(1)")` parses perfectly, so zod's `.url()` accepts
 * it — and this string is rendered back to an ADMIN as an anchor they are meant
 * to click. `data:` and `vbscript:` are the same class. The allowlist is on the
 * SCHEME only: editors publish work on Drive, Dropbox, YouTube, Vimeo, Behance,
 * personal domains and half a dozen places nobody has thought of yet, so a HOST
 * allowlist would reject real portfolios.
 */
export function isHttpUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return parsed.protocol === "http:" || parsed.protocol === "https:";
}

/**
 * ═══ EVERY OPTION CARRIES ITS CATALOGUE KEY ════════════════════════════════
 * `label` is the ENGLISH string and stays: the ADMIN review screen and
 * `EditorApplicationSummary` under it read these arrays outside any locale
 * provider, and a reviewer reads English. `key` is what the APPLICANT's form
 * renders through `useEditorT("workspace")`.
 *
 * ⚠️ THE KEY LIVES HERE, NEXT TO THE VALUE IT NAMES, and not in a lookup table
 * inside the form. A `t(\`application.years.${o.value}\`)` template would be
 * typed `\`application.years.${string}\``, which is not assignable to
 * `MessageKey<"workspace">` — so it would need a cast, and a cast is exactly
 * how a typo reaches an editor's screen as a humanised key fragment. As a
 * literal on the option, `t(o.key)` type-checks: delete the English key and
 * this file stops compiling.
 *
 * ⛔ THE SOFTWARE NAMES ARE PRODUCTS, AND THEY STAY LATIN IN ALL FIVE
 * LANGUAGES. CapCut is CapCut in Urdu. They are keyed anyway so that "Other",
 * which is NOT a product name, is not the one odd option reaching through a
 * different mechanism than its five neighbours.
 */
export const EDITOR_YEARS_OPTIONS = [
  { value: "UNDER_1", label: "Less than a year", key: "application.years.UNDER_1" },
  { value: "ONE_TO_TWO", label: "1 to 2 years", key: "application.years.ONE_TO_TWO" },
  { value: "THREE_TO_FIVE", label: "3 to 5 years", key: "application.years.THREE_TO_FIVE" },
  { value: "FIVE_PLUS", label: "5 years or more", key: "application.years.FIVE_PLUS" },
] as const;

export const EDITOR_SOFTWARE_OPTIONS = [
  { value: "CAPCUT", label: "CapCut", key: "application.software.CAPCUT" },
  { value: "PREMIERE_PRO", label: "Premiere Pro", key: "application.software.PREMIERE_PRO" },
  { value: "AFTER_EFFECTS", label: "After Effects", key: "application.software.AFTER_EFFECTS" },
  { value: "DAVINCI_RESOLVE", label: "DaVinci Resolve", key: "application.software.DAVINCI_RESOLVE" },
  { value: "FINAL_CUT", label: "Final Cut Pro", key: "application.software.FINAL_CUT" },
  { value: "OTHER", label: "Other", key: "application.software.OTHER" },
] as const;

export const EDITOR_TURNAROUND_OPTIONS = [
  { value: "UNDER_24H", label: "Under 24 hours", key: "application.turnaround.UNDER_24H" },
  { value: "ONE_TO_TWO_DAYS", label: "1 to 2 days", key: "application.turnaround.ONE_TO_TWO_DAYS" },
  { value: "TWO_TO_THREE_DAYS", label: "2 to 3 days", key: "application.turnaround.TWO_TO_THREE_DAYS" },
  { value: "MORE_THAN_THREE_DAYS", label: "More than 3 days", key: "application.turnaround.MORE_THAN_THREE_DAYS" },
] as const;

/**
 * The five countries, keyed the same way. `COUNTRIES[].name` in
 * lib/i18n/locales.ts stays ENGLISH — it is read by admin screens and logs —
 * and this is the applicant-facing rendering of the same five codes.
 */
export const EDITOR_COUNTRY_KEYS = {
  US: "application.country.US",
  IN: "application.country.IN",
  PH: "application.country.PH",
  PK: "application.country.PK",
  ID: "application.country.ID",
} as const;

/**
 * WEEKLY THROUGHPUT. Self-reported, and it grants nothing — an editor's real
 * workload on this branch comes from `EditorAssignment`, which a head editor
 * sets by hand. This answer is here so a reviewer can tell a full-time editor
 * from someone with a spare evening before they approve.
 */
export const EDITOR_WEEKLY_CAPACITY_OPTIONS = [1, 2, 3, 5, 8, 12, 20] as const;

export type EditorYearsBand = (typeof EDITOR_YEARS_OPTIONS)[number]["value"];
export type EditorSoftware = (typeof EDITOR_SOFTWARE_OPTIONS)[number]["value"];
export type EditorTurnaround =
  (typeof EDITOR_TURNAROUND_OPTIONS)[number]["value"];

const optionValues = <T extends readonly { value: string }[]>(options: T) =>
  options.map((o) => o.value) as unknown as [string, ...string[]];

/**
 * ⚠️ `.strict()` IS THE ANTI-MASS-ASSIGNMENT GUARD. The parsed object is written
 * STRAIGHT into a `Json` column, so anything zod lets through is persisted. A
 * `.passthrough()` would let a caller post `{ status: "APPROVED" }` into the
 * blob the admin screen reads back. Unknown keys are REFUSED, not silently
 * dropped: a client sending a field we do not understand is a client we should
 * not be guessing for.
 */
export const editorApplicationSchema = z
  .object({
    portfolioUrls: z
      .array(
        z
          .string()
          .trim()
          .min(1, "Add a link or remove the row.")
          .max(MAX_URL_LENGTH)
          .refine(isHttpUrl, "Links must start with http:// or https://"),
      )
      .min(1, "Add at least one link to your work.")
      .max(MAX_PORTFOLIO_LINKS),
    yearsEditing: z.enum(optionValues(EDITOR_YEARS_OPTIONS)),
    software: z
      .array(z.enum(optionValues(EDITOR_SOFTWARE_OPTIONS)))
      .min(1, "Pick at least one.")
      .max(EDITOR_SOFTWARE_OPTIONS.length),
    softwareOther: z.string().trim().max(60).optional(),
    weeklyVideoCapacity: z.number().int().min(1).max(MAX_WEEKLY_CAPACITY),
    turnaround: z.enum(optionValues(EDITOR_TURNAROUND_OPTIONS)),
    /**
     * ─── WHERE THEY ARE FROM (owner, 2026-08-27) ────────────────────────────
     * Verbatim: *"when theyre creating their eidtor account they should choose
     * where theyre from, u.s, india, philipines, pakistan, indonesia, and the
     * languaeg switcher shoudl set the default language to whatever chioce they
     * select"*.
     *
     * ⚠️ REQUIRED, not optional. It is the only input to the editor's starting
     * language, and an applicant with no country gets no seeded language at
     * all — which is the one outcome the owner's sentence rules out. The five
     * codes are ISO 3166-1 alpha-2 and live in lib/i18n/locales.ts beside the
     * country to language map, so the vocabulary cannot drift from the
     * selector that renders it.
     *
     * ⚠️ It rides the APPLICATION payload but is NOT stored in the answers
     * blob's own column set for its own sake: `applyToBecomeEditor` copies it
     * onto `User.editorCountry` and seeds `User.editorLocale` from it. See
     * lib/editor/provisioning.ts.
     */
    country: z.enum(COUNTRY_CODES, { message: "Pick where you are based." }),
    /** Optional: how a human finds them outside email. Not an identity. */
    discordHandle: z.string().trim().max(64).optional(),
    niches: z.string().trim().max(200).optional(),
    timezone: z.string().trim().max(64).optional(),
    notes: z.string().trim().max(1000).optional(),
  })
  .strict()
  // An "Other" tick with nothing typed after it tells the reviewer nothing, and
  // free text attached to a box nobody ticked is a field that will be shown out
  // of context. Both directions are refused.
  .refine((v) => !v.software.includes("OTHER") || Boolean(v.softwareOther), {
    path: ["softwareOther"],
    message: "Tell us which software.",
  })
  .refine((v) => v.software.includes("OTHER") || !v.softwareOther, {
    path: ["softwareOther"],
    message: 'Tick "Other" to use this box.',
  });

export type EditorApplicationAnswers = z.infer<typeof editorApplicationSchema>;

/** Human labels for the admin review payload, so it never renders raw enums. */
export function labelFor(
  options: readonly { value: string; label: string }[],
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  return options.find((o) => o.value === value)?.label ?? value;
}

/**
 * The catalogue KEY for a stored value, so a rendered option can be
 * translated. Returns `null` for a value no option carries — the caller falls
 * back to `labelFor`, which returns the raw value, because a retired option
 * still sitting in somebody's saved answers must render as SOMETHING.
 */
export function messageKeyFor<K extends string>(
  options: readonly { value: string; key: K }[],
  value: string | null | undefined,
): K | null {
  if (!value) return null;
  return options.find((o) => o.value === value)?.key ?? null;
}
