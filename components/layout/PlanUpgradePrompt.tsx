"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/shadcn/button";
import { Modal } from "@/components/ui/Modal";
import { PLAN_UPGRADE_ACTION } from "@/lib/plan/refusal-action";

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
  readonly onClose: () => void;
}

export function PlanUpgradePrompt({
  pageName,
  blurb,
  onboardingReason,
  onClose,
}: PlanUpgradePromptProps) {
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
   * `Modal`'s own bubble-phase listener still fires and still calls `onClose`,
   * so nothing here is load-bearing for closing; it only decides whether the
   * layer BELOW hears the key too.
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

  return (
    <Modal
      isOpen={pageName !== null}
      onClose={onClose}
      title={pageName ? `${pageName} is on Pro and Max` : ""}
    >
      <div className="space-y-4">
        <p className="text-control text-themed-muted">{blurb}</p>
        {onboardingReason ? (
          <p className="text-label text-themed-dim">
            Upgrading is not the only step here. {onboardingReason}.
          </p>
        ) : null}
        <Button asChild>
          <Link
            href={PLAN_UPGRADE_ACTION.href}
            onClick={onClose}
            data-testid="plan-upgrade-prompt-cta"
          >
            {PLAN_UPGRADE_ACTION.label}
          </Link>
        </Button>
      </div>
    </Modal>
  );
}
