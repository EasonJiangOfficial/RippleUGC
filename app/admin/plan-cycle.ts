/**
 * The admin plan BADGE COLOURS — one definition, shared by every surface that
 * paints a tier.
 *
 * ═══ ⚠️ THE CYCLE THAT USED TO LIVE HERE IS GONE (2026-09-10) ═════════════
 * This module also exported `ADMIN_PLAN_CYCLE`, `nextAdminPlan` and
 * `adminPlanCycleTitle` — the click-to-advance order behind the plan badge —
 * and its docblock explained that deriving the tooltip from the cycle made
 * label/teeth drift impossible. It did not: only ONE of the four call sites
 * ever imported it. `app/admin/page.tsx` kept an inline
 * `{FREE:"PRO",PRO:"MAX",MAX:"ADMIN",ADMIN:"FREE"}` with no LITE in it, so no
 * admin control could reach the entry paid tier; AdminManageTab kept the even
 * older FREE→PRO→ADMIN tooltip; and AdminStatsTab imported
 * `adminPlanCycleTitle` (so its tooltip said "FREE → LITE") while its click
 * still ran the handler's FREE → PRO. The label drifted in the OPPOSITE
 * direction from the drift this module was written to prevent, which is worse
 * than the original bug: the tooltip on a destructive control was confidently
 * wrong.
 *
 * The fix was not a fifth copy. `app/admin/components/AdminPlanControl.tsx`
 * replaced the cycle with an EXPLICIT SELECTOR, so there is no "next plan",
 * no order to state, and no order to drift. The three cycle exports had zero
 * remaining callers and were deleted with it. What survives here is the part
 * that was always genuinely shared and is still needed by the selector, by the
 * read-only Debug pills, and by anything else that paints a tier: the colours.
 *
 * ═══ LITE ════════════════════════════════════════════════════════════════
 * LITE is Ripple V2's entry paid tier. It exists in the `Plan` enum, but no
 * admin control could reach it: it was missing from the old cycle and from
 * every badge colour map — so a LITE user rendered in the grey "unknown" style
 * and an admin could not put anyone on the tier.
 *
 * ⚠️ LITE IS A PAID TIER BUT IS **NOT** CREDIT-METERED (owner spec Q8). It
 * keeps the legacy plan-quota path. Do not infer metering from "paid".
 *
 * ═══ WHY THIS FILE IS UNDER app/ AND NOT lib/ ════════════════════════════
 * `adminPlanBadgeClass` returns Tailwind CLASS LITERALS, and tailwind.config.ts
 * scans only `./app/**` and `./components/**`. In lib/ the scanner never sees
 * these strings, so the utilities are purged and the badge renders unstyled —
 * which is exactly what happened: LITE came out as plain black text with no
 * pill while every other tier kept its background, because the other tiers'
 * class strings happen to appear in scanned files elsewhere. That coincidence
 * is not a guarantee. The config's own `safelist` comment records the same trap
 * from a previous incident. Caught by visual verification, not by tsc or tests.
 */
/**
 * Badge colours per plan. Shared so the Manage and Stats tabs cannot disagree
 * about what a tier looks like — they already had two different MAX styles.
 *
 * The four tiers were raw Tailwind palette (`bg-red-500/20 text-red-300` and
 * friends), which by construction cannot flip with the theme: a 300-step ink
 * is picked to sit on a dark page, so in Day every one of these badges was a
 * pale label on a pale tint. They are the semantic tokens now, in the tinted
 * form this repo already uses everywhere (Tailwind 3.4 cannot put a
 * slash-alpha on a `var()`, so the alpha is spelled with color-mix — see
 * __tests__/design/opacity-modifier-on-var-is-dead-css.test.ts). Four
 * distinguishable tones, and each one is the SAME hue the rest of the product
 * spends on that meaning.
 */
export function adminPlanBadgeClass(plan: string): string {
  switch (plan) {
    case "ADMIN":
      return "bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] text-[var(--color-danger)]";
    case "MAX":
      return "bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] text-[var(--color-primary)]";
    case "PRO":
      return "bg-[color-mix(in_srgb,var(--color-warning)_14%,transparent)] text-[var(--color-warning)]";
    case "LITE":
      return "bg-[color-mix(in_srgb,var(--color-success)_14%,transparent)] text-[var(--color-success)]";
    default:
      // FREE, and any legacy value — deliberately the same muted style, because
      // an unrecognised plan is not something to dress up.
      return "bg-[var(--surface-secondary)] text-themed-muted";
  }
}
