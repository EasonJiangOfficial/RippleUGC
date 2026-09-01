"use client";

/**
 * "TikTok and YouTube posts may fail" — an ADVISORY shell notice.
 *
 * ⚠️ NOT the maintenance banner. `PostingPausedBanner` says posting is OFF
 * (backed by the `POSTING_PAUSED` kill switch, which 503s every publish route
 * and stops the worker). This one says posting is ON but two platforms are
 * degraded. The copy deliberately avoids the word "maintenance" so a creator
 * seeing one row can always tell which situation they are in.
 *
 * Shape mirrors PostingPausedBanner: the shared `BannerRow` primitive, IN FLOW
 * so it can never cover the nav or the mobile menu button, mounted ABOVE
 * `TrialGate` / `ReconcileGate` so a lapsed-trial creator still learns why
 * their posts are failing, and driven by a SERVER-read prop threaded from
 * app/layout.tsx (`PLATFORM_DEGRADED`) rather than a client env var.
 *
 * Dismissal is PERMANENT and per user (owner 2026-08-23: "if I exit from an
 * announcment it should not come back"). See lib/hooks/useBannerDismissal.ts.
 *
 * TONE: `accent` (--color-primary, #0a66ed), not `warning`, on the `tint`
 * plate. Owner 2026-09-01: "it should be blue as a background" — and a plain
 * `notice` row has no coloured background at all, only a 2px inset edge, so
 * the tone swap alone would not have been visible. Blue also keeps this row visually
 * distinct from `PostingPausedBanner`, which stays amber because it means
 * posting is actually STOPPED. Icon stays `WifiOff`: it names the situation
 * (the publishing connection to two platforms is down) and is not tied to a
 * warning colour, so the tone alone carries the severity change.
 *
 * The copy states what is true and stops: the limit is at our publishing
 * provider, it is not the creator's account, the other platforms work, and
 * failures retry themselves. Never imply an account restriction.
 */

import { WifiOff } from "lucide-react";
import { BannerRow } from "@/components/layout/BannerRow";
import { useBannerDismissal } from "@/lib/hooks/useBannerDismissal";

export function PlatformDegradedBanner({ degraded }: { degraded: boolean }) {
  const { dismissed, dismiss } = useBannerDismissal(
    "ripple:bannerDismissed:platformDegraded",
    "platformDegradedBannerDismissed",
    degraded,
  );
  if (!degraded || dismissed) return null;

  return (
    <BannerRow
      tone="accent"
      emphasis="tint"
      icon={WifiOff}
      testId="platform-degraded-banner"
      collapsible
      onDismiss={dismiss}
      dismissLabel="Dismiss TikTok and YouTube notice"
    >
      <span className="font-medium text-themed">
        TikTok and YouTube posts may fail right now.
      </span>{" "}
      Our publishing provider has hit a daily limit that TikTok and YouTube set
      on them, shared across all of their customers. Nothing is wrong with your
      account and nothing is restricted. Instagram and Facebook are not
      affected, and any post that fails is retried automatically.
    </BannerRow>
  );
}
