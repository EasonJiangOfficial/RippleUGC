"use client";

/**
 * Site-wide "posting is paused for maintenance" announcement.
 *
 * Mounted once in the authenticated app shell (components/layout/AppLayout.tsx)
 * beside the other shell banners (AdminImpersonationBanner, PreviewRoleBanner,
 * StudentViewBanner). Three deliberate differences from those three:
 *
 *   - IN FLOW, not `fixed`. The impersonation banners pin themselves to the top
 *     of the viewport and sit over the header; this one is a normal block at the
 *     top of the shell so it can never cover the nav or the mobile menu button.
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
import { Wrench, X } from "lucide-react";

export function PostingPausedBanner({ paused }: { paused: boolean }) {
  const [dismissed, setDismissed] = useState(false);
  if (!paused || dismissed) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="posting-paused-banner"
      /* pr-16: GlobalNotificationBell is `fixed top-2.5 right-3 z-40`, so it
         floats over this in-flow banner's top-right corner. Reserving the
         width of the bell keeps the dismiss button from landing underneath
         it. If the bell's position changes, change this padding with it. */
      className="shrink-0 border-b border-amber-500/40 bg-amber-500/15 py-2.5 pl-4 pr-16 text-amber-900 dark:text-amber-100"
    >
      <div className="mx-auto flex max-w-[1600px] items-start gap-3">
        <Wrench className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
        <p className="min-w-0 flex-1 text-sm leading-relaxed">
          <span className="font-semibold">Posting is paused for maintenance.</span>{" "}
          You can still write, plan and edit posts as normal. Scheduling and
          posting are switched off for a few hours while we move to a new
          publishing provider. Posts you already scheduled are safe, they stay
          scheduled and go out once posting is back on.
        </p>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss maintenance notice"
          className="shrink-0 rounded-md p-1 text-amber-700 transition-colors hover:bg-amber-500/20 dark:text-amber-300"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
