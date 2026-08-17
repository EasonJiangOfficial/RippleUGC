"use client";

export interface BoundElsewhereCardProps {
  /** Human-readable platform name, e.g. "Instagram". */
  readonly platformLabel: string;
  /**
   * Already-resolved display name for the campaign involved — callers
   * pre-resolve the `campaignName ?? "another campaign"` fallback before
   * passing this down so the card never has to special-case a null name
   * (see StepAccounts.tsx / campaigns/[id]/page.tsx callers).
   *
   * For `reason: "bound_elsewhere"` (default) this is the OTHER campaign
   * the account is actively bound to. For `reason: "slot_occupied"` this
   * is the REQUESTED campaign (the one the user is currently on) — the
   * account itself isn't bound to it or anywhere, its platform slot is
   * just already taken by a different account.
   */
  readonly campaignName: string;
  /**
   * Which outcome this card explains. Defaults to `"bound_elsewhere"` (the
   * original case (c) semantics from `decideCampaignAttach`) so existing
   * callers that don't pass this prop keep the original copy unchanged.
   *
   * `"slot_occupied"` is the R3 orphan case (pfm-reconcile.ts's
   * RECONNECT-INTO-OCCUPIED-SLOT branch): the account is connected but was
   * reactivated ORPHANED (not attached to anything) because the requested
   * campaign's platform slot was already held by a different account.
   * "already connected to X" would be actively misleading here — the
   * account is NOT connected to X, X's slot is just full.
   */
  readonly reason?: "bound_elsewhere" | "slot_occupied";
}

/**
 * Explanatory connect-card state for an account sync-from-pfm reported as
 * either (a) ACTIVELY bound to another campaign (BoundElsewhereOutcome, case
 * (c) of `decideCampaignAttach` in lib/providers/pfm-reconcile.ts), or (b)
 * connected-but-orphaned because the requested campaign's platform slot is
 * already occupied (the R3 RECONNECT-INTO-OCCUPIED-SLOT case). Renders
 * instead of the default "not connected" prompt so a connect attempt that
 * can't attach never reads as a silent no-op — the exact symptom that
 * stranded users in the wizard/campaign-page connect loop before #838.
 *
 * Shared by components/onboarding/StepAccounts.tsx (wizard) and
 * app/campaigns/[id]/page.tsx (campaign-detail connect card) so the copy and
 * behavior can never drift between the two connect surfaces.
 */
export function BoundElsewhereCard({
  platformLabel,
  campaignName,
  reason = "bound_elsewhere",
}: BoundElsewhereCardProps) {
  if (reason === "slot_occupied") {
    return (
      <div
        role="status"
        className="p-3 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] dark:bg-[var(--color-warning)]/10 text-sm text-[var(--color-warning)] space-y-1"
      >
        <p className="font-medium">
          This {platformLabel} account is connected but not attached to “
          {campaignName}”.
        </p>
        <p className="text-[var(--color-warning)]/80 dark:text-[var(--color-warning)]">
          This campaign already has a {platformLabel} account. Assign the new
          one from the Accounts page, or move the existing one off first.
        </p>
      </div>
    );
  }
  return (
    <div
      role="status"
      className="p-3 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] dark:bg-[var(--color-warning)]/10 text-sm text-[var(--color-warning)] space-y-1"
    >
      <p className="font-medium">
        This {platformLabel} account is already connected to “{campaignName}”.
      </p>
      <p className="text-[var(--color-warning)]/80 dark:text-[var(--color-warning)]">
        An account can post for one campaign at a time. Move it from the
        Accounts page, or connect a different {platformLabel} account.
      </p>
    </div>
  );
}
