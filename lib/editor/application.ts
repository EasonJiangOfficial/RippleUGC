/**
 * lib/editor/application.ts — THE EDITOR APPLICATION QUESTIONS, AND THE ONE
 * SCHEMA THAT VALIDATES THEM.
 *
 * ═══ WHY THIS EXISTS (owner, 2026-08-15) ═══════════════════════════════════
 * Verbatim: *"for the application there should be questions right now I just
 * click the button and it just sends it, it also doesnt collect my email or
 * anything"*. That reverses the deferral recorded in
 * `app/api/become-editor/route.ts` ("⛔ NOT BUILT … example-video submission and
 * portfolio review"). The button now carries a form.
 *
 * ⚠️ NO EMAIL FIELD, DELIBERATELY. Applying requires a session, so Ripple
 * already holds the address on `User.email` — the same column every editor email
 * is already sent to. A second "contact email" would be a field that can
 * DISAGREE with the account, and the first time it did, an approval mail would
 * go to the address nobody reads. The form SHOWS the account address instead and
 * says that is where the answer comes.
 *
 * ⚠️ NO PAYPAL, NO TAX DETAILS. Those are collected at `/editor/onboarding`
 * AFTER approval (`EditorPayoutAccount`, `EditorTaxForm`). Asking a stranger for
 * payment details before anyone has agreed to work with them is a trust smell
 * and stores personal data for applications that get declined.
 *
 * ═══ PURE. NO PRISMA, NO next/*. ═══════════════════════════════════════════
 * The option lists are rendered by a CLIENT component and the schema runs in the
 * route, so this module imports nothing but `zod`. In particular it does NOT
 * import `lib/editor/capacity.ts` — that module pulls in Prisma, and its
 * docblock is explicit that the number 6 lives there and nowhere else. The
 * concurrency cap reaches the form over the wire instead (see
 * `GET /api/become-editor`), so there is still exactly one definition of it.
 */
import { z } from "zod";

/** Every answer is length-capped; a free-text box is an upload channel. */
const MAX_PORTFOLIO_LINKS = 5;
const MAX_URL_LENGTH = 500;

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

export const EDITOR_YEARS_OPTIONS = [
  { value: "UNDER_1", label: "Less than a year" },
  { value: "ONE_TO_TWO", label: "1–2 years" },
  { value: "THREE_TO_FIVE", label: "3–5 years" },
  { value: "FIVE_PLUS", label: "5+ years" },
] as const;

export const EDITOR_SOFTWARE_OPTIONS = [
  { value: "CAPCUT", label: "CapCut" },
  { value: "PREMIERE_PRO", label: "Premiere Pro" },
  { value: "AFTER_EFFECTS", label: "After Effects" },
  { value: "DAVINCI_RESOLVE", label: "DaVinci Resolve" },
  { value: "FINAL_CUT", label: "Final Cut Pro" },
  { value: "OTHER", label: "Other" },
] as const;

/**
 * ⚠️ THREE OF THESE FOUR BANDS ARE NOW SLOWER THAN THE DEADLINE, ON PURPOSE.
 *
 * `EDIT_REQUEST_DELIVERY_WINDOW_HOURS` is 24h from the claim (owner,
 * 2026-08-15 — it was 72h until then, which is why this note used to say only
 * the LAST band overshot). `UNDER_24H` is now the only answer that clears the
 * bar; the other three are admissions.
 *
 * ⚠️ THE SLOW BANDS STAY, AND THE NARROWED DEADLINE MAKES THEM MORE USEFUL, NOT
 * LESS. Deleting them would not make slow editors fast — it would make them
 * pick the fastest option left, and the owner would find out after the first
 * missed deadline instead of before approving. With exactly one qualifying
 * band the form is now a much sharper filter: anything but `UNDER_24H` is a
 * self-reported miss, declared before a creator has paid for one.
 *
 * The form labels which band is the deadline, DERIVED from the constant rather
 * than restated (components/editor/EditorApplicationForm.tsx), so this list and
 * the enforcement cannot drift apart the way the old 72h prose did.
 */
export const EDITOR_TURNAROUND_OPTIONS = [
  { value: "UNDER_24H", label: "Under 24 hours" },
  { value: "ONE_TO_TWO_DAYS", label: "1–2 days" },
  { value: "TWO_TO_THREE_DAYS", label: "2–3 days" },
  { value: "MORE_THAN_THREE_DAYS", label: "More than 3 days" },
] as const;

/**
 * WEEKLY THROUGHPUT, WHICH IS NOT THE CONCURRENCY CAP.
 * `EDITOR_MAX_ACTIVE_CLAIMS` bounds how many jobs an editor HOLDS AT ONCE (6).
 * It does not bound how many they finish in a week — six jobs turned around in a
 * day each is twelve a week without ever breaking the cap. So the ladder goes
 * past 6, and the form states the concurrency rule next to it rather than
 * pretending the two numbers are the same one.
 */
export const EDITOR_WEEKLY_CAPACITY_OPTIONS = [1, 2, 3, 5, 8, 12, 20] as const;
const MAX_WEEKLY_CAPACITY = 20;

export type EditorYearsBand = (typeof EDITOR_YEARS_OPTIONS)[number]["value"];
export type EditorSoftware = (typeof EDITOR_SOFTWARE_OPTIONS)[number]["value"];
export type EditorTurnaround = (typeof EDITOR_TURNAROUND_OPTIONS)[number]["value"];

const optionValues = <T extends readonly { value: string }[]>(options: T) =>
  options.map((o) => o.value) as unknown as [string, ...string[]];

/**
 * ⚠️ `.strict()` IS THE ANTI-MASS-ASSIGNMENT GUARD. The parsed object is written
 * STRAIGHT into a `Json` column, so anything zod lets through is persisted. A
 * `.passthrough()` (or a plain object schema in a `Prisma.JsonValue` position)
 * would let a caller post `{ approvedAt: "..." }` into the blob the admin screen
 * reads back. Unknown keys are REFUSED, not silently dropped: a client sending
 * a field we do not understand is a client we should not be guessing for.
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
    // Discord is MANDATORY for an approved editor (`/editor/onboarding` locks on
    // it), so it is collected here to save a round trip. Free text, not a
    // snowflake: `User.discordUserId` is minted by the OAuth link flow later,
    // and a handle is what a human uses to find someone in the server.
    discordHandle: z.string().trim().min(2).max(64),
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
    message: "Tick “Other” to use this box.",
  });

export type EditorApplicationAnswers = z.infer<typeof editorApplicationSchema>;

/** Human labels for the admin review panel, so it never renders raw enums. */
export function labelFor(
  options: readonly { value: string; label: string }[],
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  return options.find((o) => o.value === value)?.label ?? value;
}
