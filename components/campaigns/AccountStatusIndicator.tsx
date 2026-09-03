"use client";

import { ShieldAlert } from "lucide-react";
import { reconnectBadgeLabel } from "@/lib/posts/needs-reauth";
import { BoostedMark } from "@/components/posts/BoostedMark";
import { isPartnerRailAccount } from "@/lib/connected-account/rails";
import { BOOSTED_MANAGED_BY_RIPPLE } from "@/lib/plan/boosted-campaigns";

interface AccountStatusIndicatorProps {
  /** Already platform-aware — see app/api/campaigns/[id]/route.ts's
   *  needsReauthAt/tokenExpiresAt-driven computation. */
  expired: boolean;
  /** ConnectedAccount.provider — drives which label an expired row shows. */
  provider: string;
  /** Pre-formatted username, e.g. `@handle` (Instagram/TikTok) or the raw
   *  channel/page name (YouTube/Facebook) — callers already know which. */
  usernameLabel: string;
}

/**
 * Dot + username + (when expired) reconnect-reason label for one connected
 * account row on the campaign detail page's platform cards.
 *
 * Extracted so the four platform blocks (Instagram/TikTok/YouTube/Facebook —
 * previously each inlined this JSX with a hardcoded "Expired" string) share
 * ONE definition, and so a visual-verification harness can render the exact
 * component the page renders instead of a copy that could drift.
 *
 * The label itself comes from `reconnectBadgeLabel` (lib/posts/needs-reauth.ts)
 * — the SAME helper components/accounts/AccountsContent.tsx uses — so the two surfaces can never
 * disagree about the same account again (the bug this component fixes: PR
 * #1113 taught the accounts page to say "Needs Reconnect" for a flagged
 * POST_FOR_ME account vs "Token Expired" for a real direct-provider expiry,
 * but the campaign page's cards were out of that PR's owned paths and kept
 * showing the generic, occasionally-wrong "Expired" for both).
 */
export function AccountStatusIndicator({
  expired,
  provider,
  usernameLabel,
}: AccountStatusIndicatorProps) {
  // The shared display predicate, not a second literal comparison.
  const partnerManaged = isPartnerRailAccount({ provider });
  return (
    <div className="flex items-center gap-2">
      <div
        className={`w-1.5 h-1.5 rounded-full ${
          !partnerManaged && expired
            ? "bg-[var(--color-danger)]"
            : "bg-[var(--color-success)]"
        }`}
      />
      <span className="text-sm text-themed-muted">{usernameLabel}</span>
      {/* A PARTNER handle is run by the Ripple team, not the creator: there is
          no credential of theirs to expire and no reconnect they could do, so
          `expired` is never surfaced on one. It is a BOOSTED handle, and it
          wears the same mark here as on the Your Accounts card — one visual
          language for "boosted" on both surfaces. The label is not part of a
          sentence (it trails a dot and a handle), so the mark drops straight
          in; who runs it moves to the hover copy. */}
      {partnerManaged ? (
        <BoostedMark className="shrink-0" title={BOOSTED_MANAGED_BY_RIPPLE} />
      ) : (
        expired && (
          <div className="flex items-center gap-1 text-xs text-[var(--color-danger)]">
            <ShieldAlert className="w-3 h-3" />
            {reconnectBadgeLabel(provider)}
          </div>
        )
      )}
    </div>
  );
}
