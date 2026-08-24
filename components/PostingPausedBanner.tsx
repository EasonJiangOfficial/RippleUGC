"use client";

/**
 * Site-wide "posting is paused for maintenance" announcement.
 *
 * Mounted once in the authenticated app shell (components/layout/AppLayout.tsx)
 * beside the other shell banners (AdminImpersonationBanner, PreviewRoleBanner,
 * StudentViewBanner). Three deliberate differences from those three:
 *
 *   - IN FLOW, not `fixed`, so it can never cover the nav or the mobile menu
 *     button. As of the Ripple x Linear redesign EVERY shell banner is in flow
 *     and shares one row primitive (components/layout/BannerRow.tsx); the
 *     impersonation banners used to pin themselves over the header instead.
 *   - Rendered ABOVE `TrialGate` / `ReconcileGate`, so it is never hidden behind
 *     a plan gate. A creator whose trial has lapsed still needs to know why
 *     their posts are not going out.
 *   - `paused` is a SERVER-read prop threaded from app/layout.tsx, not a client
 *     env var. One source of truth (`POSTING_PAUSED`) means the banner cannot
 *     disagree with the API and worker guards that actually refuse publishing.
 *
 * DISMISSAL IS PERMANENT (owner 2026-08-23: "if I exit from an announcment it
 * should not come back"). It used to be component state, so the X hid it only
 * until the next remount — a reload, a route change, a new tab — which is
 * what the owner was seeing. See lib/hooks/useBannerDismissal.ts.
 */

import { Wrench } from "lucide-react";
import { BannerRow } from "@/components/layout/BannerRow";
import { useBannerDismissal } from "@/lib/hooks/useBannerDismissal";

export function PostingPausedBanner({ paused }: { paused: boolean }) {
  const { dismissed, dismiss } = useBannerDismissal(
    "ripple:bannerDismissed:postingPaused",
    "postingPausedBannerDismissed",
    paused,
  );
  if (!paused || dismissed) return null;

  return (
    <BannerRow
      tone="warning"
      icon={Wrench}
      testId="posting-paused-banner"
      collapsible
      onDismiss={dismiss}
      dismissLabel="Dismiss maintenance notice"
    >
      <span className="font-medium text-themed">
        Posting is paused for maintenance.
      </span>{" "}
      You can still write, plan and edit posts as normal. Scheduling and posting
      are switched off for a few hours while we move to a new publishing
      provider. Posts you already scheduled are safe, they stay scheduled and go
      out once posting is back on.
    </BannerRow>
  );
}
