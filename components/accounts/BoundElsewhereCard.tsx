"use client";

export interface BoundElsewhereCardProps {
  /** Human-readable platform name, e.g. "Instagram". */
  readonly platformLabel: string;
  /**
   * Already-resolved display name for the campaign the account is bound to
   * — callers pre-resolve the `campaignName ?? "another campaign"` fallback
   * before passing this down so the card never has to special-case a null
   * name (see StepAccounts.tsx / campaigns/[id]/page.tsx callers).
   */
  readonly campaignName: string;
}

/**
 * Explanatory connect-card state for an account sync-from-pfm reported as
 * ACTIVELY bound to another campaign (BoundElsewhereOutcome, case (c) of
 * `decideCampaignAttach` in lib/providers/pfm-reconcile.ts). Renders instead
 * of the default "not connected" prompt so a connect attempt on an in-use
 * account never reads as a silent no-op — the exact symptom that stranded
 * users in the wizard/campaign-page connect loop before #838.
 *
 * Shared by components/onboarding/StepAccounts.tsx (wizard) and
 * app/campaigns/[id]/page.tsx (campaign-detail connect card) so the copy and
 * behavior can never drift between the two connect surfaces.
 */
export function BoundElsewhereCard({
  platformLabel,
  campaignName,
}: BoundElsewhereCardProps) {
  return (
    <div
      role="status"
      className="p-3 rounded-xl border border-amber-400/40 bg-amber-50 dark:bg-amber-500/10 text-sm text-amber-700 dark:text-amber-300 space-y-1"
    >
      <p className="font-medium">
        This {platformLabel} account is already connected to “{campaignName}”.
      </p>
      <p className="text-amber-700/80 dark:text-amber-300/80">
        An account can post for one campaign at a time. Move it from the
        Accounts page, or connect a different {platformLabel} account.
      </p>
    </div>
  );
}
