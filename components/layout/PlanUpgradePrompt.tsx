"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/shadcn/button";
import { Modal } from "@/components/ui/Modal";
import { PLAN_UPGRADE_ACTION } from "@/lib/plan/refusal-action";
import { planUpgradeOffer } from "@/lib/plan/upgrade-offer";
import type { PlanTier } from "@/lib/plan-tiers";

/**
 * The prompt a PLAN-LOCKED nav row opens on click.
 *
 * Owner, 2026-09-04: *"pages not accessible to lite plan should still showed
 * up but greyed out in nav bar and when you click or hover it tells you to
 * upgrade"*. Hover (and keyboard focus) gets the tooltip on the row itself;
 * the CLICK gets this, because a tap on a phone has no hover to fall back on.
 *
 * ⚠️ IT SELLS NOTHING ITSELF. The button is a plain `Link` to
 * {@link PLAN_UPGRADE_ACTION}, the ONE upgrade destination the rest of the
 * product already exits to (`/pricing`, lib/plan/refusal-action.ts). No
 * checkout call, no Stripe session, no plan write: this is presentation, and
 * the pages behind the locked rows re-decide access server-side regardless.
 *
 * ⚠️ IT REUSES `components/ui/Modal`, WHICH IS WHY IT IS THIS SHORT. That
 * component already owns the focus trap, the Escape key, the close control and
 * the body-scroll lock, and `__tests__/design/overlay-focus-containment.test.tsx`
 * holds it to them. A second hand-rolled dialog would have to earn all four
 * again.
 */
export interface PlanUpgradePromptProps {
  /** The nav row's own label, e.g. "Editing". Null closes the prompt. */
  readonly pageName: string | null;
  /** One short line on what the page gives them. */
  readonly blurb: string;
  /**
   * The ONBOARDING reason this row also carries, if it carries one, already
   * stripped of its "Locked: " prefix.
   *
   * A row can be locked twice over, and the plan lock wins the row's wording.
   * Without this the prompt sold an upgrade that would leave the page greyed:
   * a LITE creator who has not connected an account buys Pro and Inspiration
   * is still shut. One extra line is the difference between a sell and a
   * mis-sell.
   */
  readonly onboardingReason?: string;
  /**
   * The plan the creator is ON, when the caller knows it.
   *
   * ⛔ THIS IS WHAT DECIDES WHICH TIER IS SOLD. Owner, 2026-09-06: *"make sure
   * theres things telling people to upgrade from lite to pro or pro to max
   * depending on what new plan theyre on"*. LITE gets a PRO sell, PRO gets a
   * MAX sell, and **MAX gets nothing rendered at all** — the component returns
   * `null`, because showing a MAX creator an upgrade is the one outcome worth
   * a dead render.
   *
   * OPTIONAL, AND THE UNSET CASE IS DELIBERATE. `components/layout/Sidebar.tsx`
   * — the only production caller today — already holds the plan (its own
   * `/api/user/plan` fetch, `planData.plan`) but does not yet pass it, and that
   * file is owned by another lane. Omitting it keeps the pre-existing generic
   * copy verbatim rather than guessing a tier, which is correct-but-vague
   * instead of confidently wrong. Wire it up with one prop and the tier-correct
   * copy appears; nothing else has to change.
   */
  readonly plan?: PlanTier;
  readonly onClose: () => void;
}

export function PlanUpgradePrompt({
  pageName,
  blurb,
  onboardingReason,
  plan,
  onClose,
}: PlanUpgradePromptProps) {
  /**
   * `undefined` = the caller did not say (keep the generic copy). `null` = the
   * caller DID say, and this creator has nothing above them to buy.
   */
  const offer = plan ? planUpgradeOffer(plan) : undefined;
  /**
   * The nested overlay eats its own Escape.
   *
   * On a phone this prompt opens INSIDE the nav drawer, which is a Radix
   * Sheet, and one Escape used to close both: the top layer should consume the
   * key and leave the drawer standing. Radix listens on `document` in the
   * CAPTURE phase and bails when the event is already defaultPrevented, so the
   * only place that can get in front of it is `window` capture, one node
   * earlier in the capture path. Registration order on `document` cannot win:
   * the Sheet mounted first.
   *
   * ⚠️ The `onClose()` below IS load-bearing: `Modal`'s own bubble-phase
   * listener skips an Escape that is already defaultPrevented (so an open
   * select menu can consume it), and this handler prevents it. Drop the call
   * and Escape closes neither this prompt nor the drawer behind it.
   */
  useEffect(() => {
    if (pageName === null) return;
    const consume = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", consume, true);
    return () => window.removeEventListener("keydown", consume, true);
  }, [pageName, onClose]);

  // ⛔ AFTER every hook, never before — an early return above `useEffect` is a
  // Rules-of-Hooks violation the moment `plan` changes between renders.
  // A creator with nothing above them gets NOTHING: no modal, no disabled
  // button, no "see the plans". That is the MAX case.
  if (offer === null) return null;

  return (
    <Modal
      isOpen={pageName !== null}
      onClose={onClose}
      title={
        pageName
          ? // ⛳ The label comes from the OFFER, never from a plan literal here.
            // `plan-pro-max-feature-parity` refuses a MAX literal in a
            // component: one gated on MAX while its server allows PRO is how
            // PRO loses a feature it pays for. This ternary only chose copy,
            // but the guard cannot tell that from outside and should not have
            // to. See `availableOnLabel` in lib/plan/upgrade-offer.ts.
            `${pageName} is on ${offer?.availableOnLabel ?? "Pro and Max"}`
          : ""
      }
    >
      <div className="space-y-4">
        <p className="text-control text-themed-muted">{blurb}</p>
        {offer ? (
          <ul
            data-testid="plan-upgrade-prompt-reasons"
            className="space-y-1.5 text-label text-themed-muted"
          >
            {offer.reasons.map((reason) => (
              <li key={reason} className="flex gap-2">
                <span aria-hidden className="text-themed-dim">
                  &middot;
                </span>
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {onboardingReason ? (
          <p className="text-label text-themed-dim">
            Upgrading is not the only step here. {onboardingReason}.
          </p>
        ) : null}
        <Button asChild>
          <Link
            href={offer?.action.href ?? PLAN_UPGRADE_ACTION.href}
            onClick={onClose}
            data-testid="plan-upgrade-prompt-cta"
          >
            {offer?.cta ?? PLAN_UPGRADE_ACTION.label}
          </Link>
        </Button>
      </div>
    </Modal>
  );
}
