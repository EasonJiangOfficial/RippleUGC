import { notFound } from "next/navigation";

import { CoachStudentControlsStates } from "./CoachStudentControlsStates";
import { HARNESS_STATES, type HarnessState } from "./states";

/**
 * Visual-verification harness for a coach's controls on a student's page: the
 * REAL CreatorIdentityBlock, CreatorDealEditor (with the DealAccounts cards),
 * AddDealPanel, ArchivedDealsSheet and LinkToDealSheet over an in-memory fake
 * of the K3 routes and the coach join routes. `?state=` picks what is open:
 *
 *   chips          3 deal chips with account counts (one brand-sponsored, one
 *                  with none), Archived (2), "3 accounts not on a UGC deal"
 *                  (one on no deal, one on an archived brand deal, one on the
 *                  community's program row), "Data as of 1d ago · next sync …"
 *   chips-one      1 deal chip, nothing archived
 *   chips-six      6 deal chips (one with a very long name): the row wraps
 *   editor         a coach-editable deal's panel: 3 accounts (one a TikTok
 *                  with only a provider id), Link an account, its terms
 *   editor-revenue that panel with Revenue Tracking open for editing
 *   deal-brand     a brand-sponsored deal: read-only terms, tracking-only off
 *   deal-link      Link an account, with Add by username open
 *   deal-empty     a deal with no accounts
 *   link-pick      "2 accounts not on a UGC deal": pick the deal to link to
 *   conflict       a save answered 409, reloaded with the newer version
 *   join-list      Add a UGC deal: the Join tab's open deals
 *   join-sponsored a brand-sponsored deal picked: its terms, read-only
 *   join-open      a not-sponsored deal picked: editable, prefilled
 *   join-empty     no open deals to join
 *   accounts-brand-disabled  the Accounts section of a brand-sponsored join
 *   bind-errors    joined, but one picked account did not move
 *   add-deal       Create your own, a name typed
 *   create-full    Create your own, every section filled in
 *   cap            Create refused by the student's plan cap
 *   handle-error   Add by username with an invalid username
 *   handle-warning Add by username answered with "couldn't find" (link pasted),
 *                  the new account on the deal with the warning on its row
 *   archived       the Archived list with Restore
 *   readonly       View-as: every handle and deal chip, no control
 *   refresh-idle     Refresh beside View portfolio; its title "Last refreshed
 *                    5 minutes ago · 3 refreshes left today"
 *   refresh-running  Refresh clicked, the sync still running: "Refreshing…"
 *   refresh-success  the sync answered: the "Updated … videos" toast, views refetched
 *   refresh-limited  429: the server's sentence + "Try again in 2 hours"
 *   refresh-error    500: "Couldn't refresh. Try again."
 *   sync           the sync-health story: Spring Push holds a healthy login, a
 *                  login failing on auth, an unreadable tracking-only handle
 *                  and a TikTok connected twice (one entry); its chip and the
 *                  unlinked line carry the warning mark; "Data as of 4d ago"
 *   sync-panel     that story's Spring Push panel: every account's sync line,
 *                  the twin hint, the program row's account locked, and the
 *                  boosted account "Boosted · no longer synced"
 *   sync-link      that panel scrolled to Link an account (the phone's view of
 *                  the locked program-row account and the boosted one)
 *   sync-readonly  that story under View-as: the handle chips (twins as one,
 *                  "· Sync failing", the boosted one last)
 *
 * Gated out of production. Fixture only. No query, no network.
 */
export default async function CoachStudentControlsHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const sp = await searchParams;
  const state = (HARNESS_STATES as readonly string[]).includes(sp.state ?? "")
    ? (sp.state as HarnessState)
    : "chips";
  // A new state is a fresh fake server: remount on every change.
  return <CoachStudentControlsStates key={state} state={state} />;
}
