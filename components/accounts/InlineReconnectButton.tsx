"use client";

/**
 * InlineReconnectButton — the reconnect control that goes RIGHT NEXT to the
 * message telling a creator an account needs reconnecting.
 *
 * WHY THIS EXISTS
 * ───────────────
 * Several surfaces already say "reconnect this account" and then offer no way
 * to do it — the creator has to leave the composer / the post they were
 * working on, find the accounts page, reconnect there, and navigate back,
 * losing whatever they had in progress. This is that missing button, in one
 * place so every surface behaves identically.
 *
 * IT IS NOT A SECOND CONNECT ENTRY POINT
 * ──────────────────────────────────────
 * It launches the SAME `/api/oauth/<platform>` start route every other
 * Connect / Reconnect button uses, through the SAME launcher
 * (`launchOAuthWithPopupFallback`), so it inherits both transports for free —
 * a desktop popup with the postMessage bridge, and the full-page redirect used
 * on mobile / when a popup is blocked. Neither transport is re-implemented
 * here, and the creator lands back where the callback already sends them.
 *
 * It also keeps the warmed-up-account warning invariant
 * (lib/hooks/useConnectWithWarning.ts: "there is no path to OAuth that skips
 * the warning") by owning its own modal instance rather than asking every host
 * to wire one up.
 *
 * CARRYING THE CAMPAIGN
 * ─────────────────────
 * `campaignId` rides in the query so the reconnected row is re-attached to the
 * campaign the old one belonged to instead of landing orphaned. The start
 * route re-validates ownership server-side and drops a foreign id, but we do
 * not OFFER one either: callers pass the campaign the account is already bound
 * to, which the server told them. An account with no campaign emits no
 * `campaignId` param at all — never the string "undefined".
 */

import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ConnectWarmupWarningModal } from "@/components/accounts/ConnectWarmupWarningModal";
import {
  useConnectWithWarning,
  type GatedConnectPlatform,
} from "@/lib/hooks/useConnectWithWarning";
import { launchOAuthWithPopupFallback } from "@/lib/oauth-popup";

const CONNECTABLE: readonly string[] = [
  "instagram",
  "tiktok",
  "youtube",
  "facebook",
];

/**
 * Narrow an arbitrary platform string (a `Platform` enum value, a lowercase
 * slug, whatever a log line yielded) to a platform we can actually start a
 * connect for. Anything else returns null, and the button renders nothing —
 * an unusable button is worse than no button.
 */
export function toReconnectPlatform(
  value: string | null | undefined,
): GatedConnectPlatform | null {
  const slug = (value ?? "").toLowerCase();
  return CONNECTABLE.includes(slug) ? (slug as GatedConnectPlatform) : null;
}

/**
 * The OAuth-start URL this control launches. Exported because it is the part
 * worth asserting: that the account's campaign is carried, and that an account
 * without one produces a clean URL rather than `?campaignId=undefined`.
 */
export function reconnectStartUrl(
  platform: GatedConnectPlatform,
  campaignId?: string | null,
): string {
  return campaignId
    ? `/api/oauth/${platform}?campaignId=${encodeURIComponent(campaignId)}`
    : `/api/oauth/${platform}`;
}

export interface InlineReconnectButtonProps {
  /** Platform of the account that needs reconnecting. */
  readonly platform: string | null | undefined;
  /** Campaign the account belongs to, so the fresh row lands back on it. */
  readonly campaignId?: string | null;
  readonly label?: string;
  readonly className?: string;
  readonly size?: "sm" | "md";
  /** `secondary` for a host that already carries an accent (a tinted banner
   * row), so the control does not become a second filled accent. */
  readonly variant?: "primary" | "secondary";
}

export function InlineReconnectButton({
  platform,
  campaignId,
  label = "Reconnect",
  className,
  size = "sm",
  variant = "primary",
}: InlineReconnectButtonProps) {
  const target = toReconnectPlatform(platform);
  const href = target ? reconnectStartUrl(target, campaignId) : null;

  const { requestConnect, modalProps } = useConnectWithWarning(() => {
    if (href) launchOAuthWithPopupFallback(href);
  });

  if (!target || !href) return null;

  return (
    <>
      <Button
        type="button"
        size={size}
        variant={variant}
        /* 44px minimum on mobile, the house touch-target floor (BannerRow's
           own dismiss control is h-11 below sm, h-6 above it). It used to be a
           flat h-8 = 32px, under the floor on exactly the phones that hit this
           control most. */
        className={className ?? "min-h-11 px-3 shrink-0 sm:min-h-8"}
        data-testid="inline-reconnect-button"
        /* The resolved target, readable from the DOM. The click opens a real
           OAuth popup, so this is what a test can assert without launching
           one. */
        data-reconnect-href={href}
        onClick={() => requestConnect(target)}
      >
        <RefreshCw className="w-4 h-4 mr-1.5" aria-hidden="true" />
        {label}
      </Button>
      <ConnectWarmupWarningModal {...modalProps} />
    </>
  );
}
