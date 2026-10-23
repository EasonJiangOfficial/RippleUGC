"use client";

/**
 * ADVANCE warning for the Creator Catalyst cohort, whose community stops
 * funding their Ripple plan on a fixed date.
 *
 * ═══ WHY IT EXISTS ════════════════════════════════════════════════════════
 * Every other wind-down surface — the /pricing/decide copy, `communityFunded`
 * on GET /api/user/plan, the `planExpiresAt` wall itself — fires at
 * `planExpiresAt <= now`. So the cohort's FIRST notice was the lockout. Worse,
 * seven of these subscriptions renew between Sept 7 and Sept 14, all at $0.00
 * under a 100% coupon, so those seven were going to get a renewal receipt
 * reading "you are subscribed and fine" and lose access days later. Owner:
 * *"If they renew before the 15th they should get the warning before the
 * 15th"*.
 *
 * IT IS FOR THE WHOLE COHORT, NOT THE SEVEN. Warning seven people and
 * surprising forty-five is worse than warning nobody, because it reads as
 * arbitrary. The server-side predicate (`communityFundingEndsAt`, lib/plan.ts)
 * is membership plus a scheduled end, with no reference to renewal dates.
 *
 * ⚠️ NOT DISMISSIBLE, and that is the one place it departs from the house
 * banner pattern. `useBannerDismissal` is PERMANENT by owner ruling ("if I
 * exit from an announcment it should not come back"), which is right for a
 * maintenance notice and wrong for a deadline: an X on day one would silence
 * the only warning a creator ever gets. It removes itself instead — the moment
 * they pick a plan `planExpiresAt` goes null and the field stops being sent,
 * and at the cutoff the wall takes over.
 *
 * MOUNTED in the app-shell banner stack (components/layout/AppLayout.tsx),
 * beside PostingPausedBanner and ReconnectAccountsBanner, using the same
 * BannerRow primitive and the same in-flow, above-the-gates position. A
 * creator sees it in normal use of the app, on every route, and it persists;
 * a toast would have been gone before they read it.
 *
 * ⚠️ IT DOES ITS OWN FETCH rather than reading `usePlanStatus`, because the
 * PlanStatusProvider lives inside TrialGate and this row is deliberately
 * ABOVE the gates (a notice must never sit behind a plan gate). It is the same
 * shape ReconnectAccountsBanner already uses: one GET per shell mount, no
 * refetch on navigation, and it fails quiet — a warning we cannot justify is
 * worse than no warning.
 *
 * ⚠️ NO i18n KEY. /pricing/decide and the whole shell banner stack carry no
 * `lib/i18n` keys; five locales are at parity there and a new key would strand
 * four translations. Plain English matches every neighbouring banner.
 *
 * Deleted with COMMUNITY_FUNDED_BRAND_ID (lib/plan-expiry.ts) once the cohort
 * has wound down.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { CalendarClock } from "lucide-react";
import { BannerRow } from "@/components/layout/BannerRow";
import {
  communityFundingDaysLeft,
  communityFundingEndsOnLabel,
} from "@/app/trial-copy";

export function CommunityFundingBanner() {
  const [endsAt, setEndsAt] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/user/plan", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        const iso = data?.communityFundingEndsAt;
        setEndsAt(typeof iso === "string" ? iso : null);
      })
      .catch(() => {
        /* fail quiet */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!endsAt) return null;
  const ends = new Date(endsAt);
  if (Number.isNaN(ends.getTime())) return null;

  const days = communityFundingDaysLeft(ends);

  return (
    <BannerRow
      tone="warning"
      icon={CalendarClock}
      testId="community-funding-banner"
      collapsible
    >
      <span className="font-medium text-themed">
        Creator Catalyst stops covering your Ripple plan on{" "}
        {communityFundingEndsOnLabel(ends)}
        {days > 0 && ` (${days} ${days === 1 ? "day" : "days"} left)`}.
      </span>{" "}
      Everything you have made is safe and stays in your account. Your access
      stops on that date unless you are on your own plan by then.{" "}
      <Link
        href="/pricing/decide"
        className="font-medium text-[var(--link)] underline underline-offset-2"
      >
        Pick a plan
      </Link>
      .
    </BannerRow>
  );
}
