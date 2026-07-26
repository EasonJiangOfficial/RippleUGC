/**
 * The view-counting freeze window's platform default, in its own PURE module.
 *
 * Why this file exists: `lib/view-freeze.ts` imports `@/lib/prisma` (it owns
 * the per-account resolver, which hits the DB). `components/campaigns/
 * PayStructureForm.tsx` is a "use client" component and needs this constant to
 * prefill its "Freeze after (days)" field, so importing it from `view-freeze.ts`
 * would drag PrismaClient into the browser bundle. Splitting the constant out
 * keeps ONE source of truth without that edge.
 *
 * `lib/view-freeze.ts` re-exports this, so every existing importer is unchanged.
 *
 * DO NOT confuse this with `DEFAULT_MATURITY_WINDOW_DAYS` in
 * lib/pay-cycle-maturity.ts. Both are 14 today, and that is deliberate (the
 * counting window was bumped 30 -> 14 to line up with the maturity window), but
 * they govern DIFFERENT things and are independently settable by an admin:
 *   - viewFreezeDays     — how long after POSTING a video's views keep counting.
 *   - maturityWindowDays — how long after a cycle CLOSES a post keeps earning
 *                          top-ups.
 * The "Freeze after (days)" field is the FORMER. Coupling it to the latter
 * would silently retarget the field the first time an admin moved either value.
 */

/** Mirror of the SiteSettings.viewFreezeDays schema default. Owner ruling
 * (pay stack 3): bumped 30 -> 14 so the counting window matches the new
 * default cycle-payout maturity window out of the box. */
export const DEFAULT_VIEW_FREEZE_DAYS = 14;
