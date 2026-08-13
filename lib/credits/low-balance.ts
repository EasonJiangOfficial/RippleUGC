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
 * At or below this many credits, the balance UI switches to its "Low" state.
 *
 * Deliberately a DISPLAY threshold, not an enforcement one — nothing refuses
 * a spend at this number. The refusal lives in the debit path, which checks
 * the real cost of the real action. Conflating the two would either block
 * a user who can afford what they are doing, or promise headroom they do
 * not have.
 */
export const LOW_BALANCE_THRESHOLD_CREDITS = 5;
