"use client";

import { ShieldAlert } from "lucide-react";
import { reconnectBadgeLabel } from "@/lib/posts/needs-reauth";
import {
  isPartnerRailAccount,
  isTrackingOnlyAccount,
} from "@/lib/connected-account/rails";
import { TrackingOnlyBadge } from "@/components/accounts/TrackingOnly";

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
  // The shared display predicates, not second literal comparisons.
  const partnerManaged = isPartnerRailAccount({ provider });
  // Added by username: Ripple reads it, nobody posts from it until the student
  // logs in. It holds no credential, so it can never read as expired either.
  const trackingOnly = isTrackingOnlyAccount({ provider });
  const showExpired = expired && !partnerManaged && !trackingOnly;
  return (
    // The dot sits on the FIRST line (7px = half of the 20px line minus half
    // the dot). The label group wraps, so on a narrow card the chip drops
    // under the handle instead of cutting the handle to "@maya.cr…".
    <div className="flex min-w-0 items-start gap-2">
      <div
        className={`mt-[7px] w-1.5 h-1.5 shrink-0 rounded-full ${
          showExpired
            ? "bg-[var(--color-danger)]"
            : "bg-[var(--color-success)]"
        }`}
      />
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 max-w-full truncate text-sm text-themed-muted" title={usernameLabel}>
          {usernameLabel}
        </span>
        {trackingOnly && <TrackingOnlyBadge />}
        {/* A PARTNER handle (the retired boosted rail) or a tracking-only
            handle has no credential of the creator's to expire and no
            reconnect they could do, so `expired` is never surfaced on one. */}
        {showExpired && (
          <div className="flex items-center gap-1 text-xs text-[var(--color-danger)]">
            <ShieldAlert className="w-3 h-3" />
            {reconnectBadgeLabel(provider)}
          </div>
        )}
      </div>
    </div>
  );
}
