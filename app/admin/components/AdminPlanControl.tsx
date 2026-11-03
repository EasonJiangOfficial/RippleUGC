"use client";

import { SelectField } from "@/components/ui/SelectField";
import { PLAN_TIERS, type PlanTier } from "@/lib/plan-tiers";
import { adminPlanBadgeClass } from "@/app/admin/plan-cycle";

/**
 * ═══ THE ADMIN PLAN CONTROL — ONE SELECTOR, ONE BADGE, EVERY TAB ══════════
 *
 * ═══ WHY A SELECTOR AND NOT THE CYCLE ═════════════════════════════════════
 * The plan badge used to be a BUTTON that advanced through a cycle. That is
 * the wrong control for five values, and it failed in three separate ways at
 * once:
 *
 *  1. MAX → LITE was FOUR CLICKS, and every click is a `PATCH /api/admin`
 *     that writes a billing tier and stamps the `admin-override` sentinel over
 *     `stripeSubscriptionId`. An operator aiming at one tier had to transit
 *     three others, live, on a real customer.
 *  2. `handleTogglePlan` (app/admin/page.tsx) had NO confirm() at all, while
 *     every sibling handler in the same file confirms — self-demote, delete
 *     brand, restore trial, verify email. The most expensive control on the
 *     screen was the only unguarded one.
 *  3. The cycle was written down FOUR TIMES and every copy disagreed. The
 *     handler cycled FREE→PRO→MAX→ADMIN (no LITE, so no admin control could
 *     reach the entry paid tier at all); AdminManageTab's tooltip promised the
 *     even older FREE→PRO→ADMIN; AdminStatsTab's tooltip called
 *     `adminPlanCycleTitle` and therefore said "FREE → LITE" while its click
 *     did FREE → PRO. `app/admin/plan-cycle.ts` was written specifically to
 *     make that drift impossible and the drift happened anyway, in the
 *     OPPOSITE direction — the label was right and the teeth were wrong —
 *     because only one of the four call sites imported it.
 *
 * A selector removes the class of bug rather than resyncing the copies: there
 * is no "next plan", so there is no order to state, so there is no order to
 * drift. `plan-cycle.ts` keeps its badge COLOURS (which are still one shared
 * definition) and loses its cycle, which nothing renders any more.
 *
 * ═══ ⚠️ THE ALPHA IS 14%, DELIBERATELY (2026-09-10) ═══════════════════════
 * The three inline badge ternaries this component replaces used a 12%
 * color-mix; `adminPlanBadgeClass` uses 14%. Routing everything through the
 * helper therefore CHANGES every plan badge by two percentage points of tint.
 * That is intentional and 14% is the one kept, because there was no single
 * "live" value to preserve in the first place — the three copies did not agree
 * with each other on anything else either (AdminManageTab drew MAX as
 * `bg-[var(--surface-secondary)] text-themed`, AdminStatsTab drew it as
 * `--color-primary` at 12%, and AdminDebugTab drew MAX, LITE and ADMIN all as
 * the same grey "unknown" pill). Two points of alpha is the cost of the badge
 * meaning ONE thing; the alternative was keeping three badges that disagree.
 *
 * ═══ ⚠️ WHY THIS FILE IS UNDER app/ AND NOT lib/ ═════════════════════════
 * Same trap plan-cycle.ts records at its lines 23-31: `tailwind.config.ts`
 * scans only `./app/**` and `./components/**`, so Tailwind class LITERALS in
 * `lib/` are purged and the badge renders unstyled. Every class string in this
 * file must stay in a scanned directory.
 *
 * ⚠️ SEMANTIC TOKENS ONLY. `__tests__/design/no-hardcoded-palette.test.ts`
 * records `app/admin/plan-cycle.ts` coming OFF its allowlist, and that ratchet
 * only turns one way — a raw `bg-red-500/20` here would fail it. Every colour
 * below is a `var(--…)` token or a `color-mix` of one.
 */

/** Plans this control offers. The canonical union, so a new tier appears here
 *  automatically rather than being forgotten in a fourth hand-written list. */
const SELECTABLE_PLANS: readonly PlanTier[] = PLAN_TIERS;

/**
 * The badge colours again, under `disabled:`. The shared trigger greys a
 * disabled control (`disabled:bg-[var(--field-disabled-bg)]`), which would
 * turn the pill grey while a write is in flight; these win via cn()/twMerge so
 * busy only dims it. Literals because Tailwind cannot see a prefixed string
 * built at runtime. `admin-plan-control.test.tsx` pins them to
 * `adminPlanBadgeClass`, so the two cannot drift.
 */
export const DISABLED_BADGE_CLASS: Record<string, string> = {
  ADMIN: "disabled:bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] disabled:text-[var(--color-danger)]",
  MAX: "disabled:bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] disabled:text-[var(--color-primary)]",
  PRO: "disabled:bg-[color-mix(in_srgb,var(--color-warning)_14%,transparent)] disabled:text-[var(--color-warning)]",
  LITE: "disabled:bg-[color-mix(in_srgb,var(--color-success)_14%,transparent)] disabled:text-[var(--color-success)]",
  FREE: "disabled:bg-[var(--surface-secondary)] disabled:text-themed-muted",
};

const BADGE_BASE =
  "px-2 py-0.5 rounded-full text-xs font-medium leading-5 whitespace-nowrap";

/**
 * A READ-ONLY plan pill, for surfaces that display a tier but cannot change it
 * (the Debug report header and the Debug archive). They each grew their own
 * pill: AdminDebugTab coloured only PRO, so LITE, MAX and ADMIN every one of
 * them rendered as the same grey "unknown" chip, and an operator triaging a
 * MAX customer's crash could not tell them from a lapsed free account.
 */
export function AdminPlanBadge({
  plan,
  className = "",
}: {
  plan: string;
  className?: string;
}) {
  return (
    <span
      data-testid="admin-plan-badge"
      data-plan={plan}
      className={`${BADGE_BASE} ${adminPlanBadgeClass(plan)} ${className}`}
    >
      {plan}
    </span>
  );
}

export interface AdminPlanControlProps {
  /** The tier stored on the row today. */
  plan: string;
  /** Read-only account state shown for the selected stored tier. */
  displayPlan?: string;
  /** Row identity — only used to build stable test ids and labels. */
  userId: string;
  /** Who this is, for the accessible name. Email is fine. */
  userLabel: string;
  /** A write for this row is in flight. */
  busy?: boolean;
  /**
   * Does this row hold a REAL Stripe `sub_` id (never the `admin-override` /
   * `dual-account-max` sentinels)? The server refuses any non-FREE plan write
   * on such a row with a 409 (`app/api/admin/route.ts`), and the panel
   * surfaced that as an `alert()`. Offering those options as clickable was
   * offering four buttons that can only ever fail, so they are DISABLED here
   * with the reason attached instead.
   */
  hasRealSubscription?: boolean;
  /** Called with the chosen tier. Never called with the current tier. */
  onSelect: (plan: string) => void;
}

/**
 * The reason a tier is not offered on this row, or null when it is offered.
 * Exported so the tests assert the RULE rather than the rendered string.
 */
export function planOptionDisabledReason(
  option: string,
  current: string,
  hasRealSubscription: boolean,
): string | null {
  if (option === current) return null;
  // FREE is the one write the server still accepts on a real payer: it is the
  // branch that CANCELS the subscription rather than clobbering its id.
  if (!hasRealSubscription || option === "FREE") return null;
  return "This account has a real Stripe subscription. Cancel it in Stripe first: setting a paid tier here would leave Stripe billing them and destroy the id needed to cancel or refund.";
}

export function AdminPlanControl({
  plan,
  displayPlan,
  userId,
  userLabel,
  busy = false,
  hasRealSubscription = false,
  onSelect,
}: AdminPlanControlProps) {
  // A legacy/unknown value (a plan byte no longer in the union) is offered as
  // its own disabled option rather than silently rendering as blank or
  // snapping the select to the first tier — which would show an operator
  // "FREE" for a row that is not FREE. Same instinct as plan-cycle.ts's
  // `nextAdminPlan` returning null for an unknown plan.
  const options: readonly string[] = SELECTABLE_PLANS.includes(plan as PlanTier)
    ? SELECTABLE_PLANS
    : [plan, ...SELECTABLE_PLANS];

  const lockedReason = planOptionDisabledReason(
    // Any non-current paid tier carries the same reason; ask about one.
    plan === "MAX" ? "PRO" : "MAX",
    plan,
    hasRealSubscription,
  );

  return (
    /**
     * ⚠️ THE CARET IS NOT DECORATION. The pill keeps the look of the badge it
     * replaces, so the caret is the only thing telling an operator a tier can
     * be chosen at all. Since the owner's 2026-10-29 ruling ("the ui need to
     * match") this is the app's SelectField: its own trigger chevron is that
     * caret (shrunk to the pill), and there is exactly one.
     */
    <SelectField
      data-testid={`admin-plan-select-${userId}`}
      aria-label={`Plan (billing tier) for ${userLabel}`}
      disabled={busy}
      value={plan}
      onValueChange={(next) => {
        if (next === plan) return;
        onSelect(next);
      }}
      title={
        lockedReason
          ? `Plan (billing tier). ${lockedReason}`
          : "Plan (billing tier). Choose the tier to move this account to."
      }
      className={`${BADGE_BASE} ${adminPlanBadgeClass(plan)} ${DISABLED_BADGE_CLASS[plan] ?? DISABLED_BADGE_CLASS.FREE} disabled:opacity-50 h-auto w-auto shrink-0 gap-1 cursor-pointer border-transparent hover:border-themed [&>svg]:h-3 [&>svg]:w-3 [&>svg]:opacity-60`}
      contentClassName="min-w-[10rem]"
      options={options.map((p) => {
        const reason = planOptionDisabledReason(p, plan, hasRealSubscription);
        const unknown = !SELECTABLE_PLANS.includes(p as PlanTier);
        return {
          value: p,
          disabled: unknown ? p !== plan : reason !== null,
          label:
            busy && p === plan
              ? `${p} …`
              : p === plan && displayPlan
                ? displayPlan
                : unknown
                  ? `${p} (legacy tier)`
                  : reason
                    ? `${p} (cancel in Stripe first)`
                    : p,
        };
      })}
    />
  );
}
