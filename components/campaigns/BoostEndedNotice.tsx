"use client";

/**
 * BoostEndedNotice — the in-app prompt on a UGC Deal that was boosted before
 * boosted posting ended (owner 2026-10-21: boosted deals = "Convert + in-app
 * prompt"). The data migration turned every BOOSTED deal into a NORMAL one;
 * the server marks the ones that still have no account of the creator's own
 * as `boostEnded` (GET /api/campaigns, GET /api/campaigns/[id]).
 *
 * ⛔ IT CARRIES NO CONNECT CONTROL OF ITS OWN (review UI-3, 2026-10-22; owner
 * 2026-10-20: "dont have ui repeating same info multiple times"). Both hosts
 * already show one right beside it: the deal page's per-platform Connect
 * cards, and the accounts page's "Posts go to" + "Connect account" header. A
 * second identical "Connect account" menu in the notice was that repeat. On
 * the deal page the notice is text only; on the accounts page, where several
 * deals share one header, it links to the converted deal, whose own cards
 * connect to that deal.
 */

import { PlanRefusalNotice } from "@/components/plan/PlanRefusalNotice";

/** Exact owner-approved copy (shared seam S6). */
export const BOOST_ENDED_PROMPT =
  "Boosted posting has ended. Connect your own accounts to keep posting.";

export interface BoostEndedNoticeProps {
  /** Names the deal when several notices can stack (the accounts page). */
  readonly dealName?: string;
  /** Links to the converted deal, where its own Connect cards are. */
  readonly dealHref?: string;
  readonly className?: string;
}

export function BoostEndedNotice({ dealName, dealHref, className }: BoostEndedNoticeProps) {
  return (
    <PlanRefusalNotice
      testId="boost-ended-notice"
      label={dealName ?? "Action needed"}
      title={BOOST_ENDED_PROMPT}
      action={dealHref ? { href: dealHref, label: "Open UGC Deal" } : null}
      className={className}
    />
  );
}
