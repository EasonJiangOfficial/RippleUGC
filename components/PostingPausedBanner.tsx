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
 * Dismissal is component state only, so it reappears on reload. That is the
 * requested behaviour: the notice must not be permanently silenced while the
 * outage is still on.
 */

import { useState } from "react";
import { Wrench } from "lucide-react";
import { BannerRow } from "@/components/layout/BannerRow";

export function PostingPausedBanner({ paused }: { paused: boolean }) {
  const [dismissed, setDismissed] = useState(false);
  if (!paused || dismissed) return null;

  return (
    <BannerRow
      tone="warning"
      icon={Wrench}
      testId="posting-paused-banner"
      collapsible
      onDismiss={() => setDismissed(true)}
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
