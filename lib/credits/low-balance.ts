/**
 * The "you are nearly out" threshold for the credits UI.
 *
 * ═══ WHY THIS IS NOT IN THE ROUTE THAT USES IT ════════════════════════════
 * It used to be `export const LOW_BALANCE_THRESHOLD_CREDITS` inside
 * `app/api/credits/balance/route.ts`. A Next App Router route module may
 * export ONLY the HTTP verb handlers plus a fixed segment-config set; any
 * extra named export fails TS2344 in the generated `.next/dev/types/**`.
 *
 * That failure is nastier than it sounds, which is why the constant moved
 * rather than being suppressed: those generated types exist ONLY after
 * `next dev` has run, and `tsconfig.json` deliberately includes them. So the
 * violation is invisible on a clean checkout and appears the moment someone
 * has had the dev server up — a type gate that is red or green depending on
 * whether you happened to run the app. `app/__tests__/page-module-export-
 * surface.test.ts` exists to catch this class in source, where it is
 * deterministic.
 *
 * ⚠️ Being a plain module, this is also now importable by the WORKER, which a
 * route module never was. Nothing needs that today; it is simply no longer
 * blocked by an accident of where the number lived.
 */

/**
 * At or below this many credits the client shows the top-up nudge.
 *
 * A FIXED FLOOR rather than a percentage of the allotment: 5 credits means
 * roughly the same thing to a PRO creator (of 90) and a MAX creator (of 190)
 * — a handful of posts left — whereas 5% would nag the MAX creator at 9.5
 * credits and the PRO creator at 4.5, i.e. it would say least when the
 * runway is shortest.
 *
 * ⚠️ The original of this note travelled with the constant and had gone
 * stale: it argued the point using "PRO (of 100)" and "MAX (of 500)", which
 * were the allotments before the 2026-08-08 pricing ladder set them to 90
 * and 190. The reasoning survived the move; the numbers did not. Corrected
 * here. See lib/credits/plans.ts for the live allotments — do not restate
 * them, or this comment will rot the same way twice.
 *
 * Deliberately a DISPLAY threshold, not an enforcement one — nothing refuses
 * a spend at this number. The refusal lives in the debit path, which prices
 * the real action. Conflating the two would either block a user who can
 * afford what they are doing, or promise headroom they do not have.
 */
export const LOW_BALANCE_THRESHOLD_CREDITS = 5;
