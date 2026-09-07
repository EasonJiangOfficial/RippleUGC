/**
 * The admin plan badge's click-to-cycle order — ONE definition, shared by the
 * handler that performs the change and by the tooltips that describe it.
 *
 * ═══ WHY THIS IS A MODULE AND NOT TWO INLINE TERNARIES ════════════════════
 * It used to be exactly that, and they drifted. `app/admin/page.tsx` cycled
 * FREE → PRO → MAX → ADMIN → FREE while the badge's `title` in
 * AdminManageTab.tsx still promised "FREE → PRO, PRO → ADMIN, anything else →
 * FREE" — the pre-MAX order. The tooltip on a destructive control (dropping a
 * user to FREE cancels their real Stripe subscription) told the admin the wrong
 * next value. Deriving the label from the cycle makes that class of drift
 * impossible rather than merely fixed once.
 *
 * ═══ LITE ════════════════════════════════════════════════════════════════
 * LITE is Ripple V2's entry paid tier. It exists in the `Plan` enum, but no
 * admin control could reach it: it was missing from this cycle, from the PATCH
 * route's zod enum, and from every badge colour map — so a LITE user rendered
 * in the grey "unknown" style and an admin could not put anyone on the tier.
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
 *
 * ═══ ORDER ═══════════════════════════════════════════════════════════════
 * Ascending by entitlement, so a click always moves "up" until it wraps at
 * ADMIN. That makes an accidental click cost an UPGRADE rather than a
 * downgrade — only the deliberate ADMIN → FREE step is destructive.
 *
 * An unknown plan maps to `null` rather than falling back to FREE. A stray
 * click on a legacy row (e.g. a surviving ULTRA, deleted by spec Q17) must
 * never silently downgrade a paying customer and cancel their subscription.
 */
export const ADMIN_PLAN_CYCLE: Readonly<Record<string, string>> = {
  FREE: "LITE",
  LITE: "PRO",
  PRO: "MAX",
  MAX: "ADMIN",
  ADMIN: "FREE",
};

/** The plan one click advances to, or `null` if this plan is not cyclable. */
export function nextAdminPlan(currentPlan: string): string | null {
  return ADMIN_PLAN_CYCLE[currentPlan] ?? null;
}

/**
 * The badge's `title`. Always derived from the cycle above, never restated —
 * that restatement is what went stale.
 */
export function adminPlanCycleTitle(currentPlan: string): string {
  const next = nextAdminPlan(currentPlan);
  return next
    ? `Plan (billing tier). Click to cycle: ${currentPlan} → ${next}`
    : `Plan (billing tier). "${currentPlan}" is not a cyclable plan, so this button will not change it.`;
}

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
