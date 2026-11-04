import { notFound } from "next/navigation";

import { CoachStudentControlsStates } from "./CoachStudentControlsStates";
import { HARNESS_STATES, type HarnessState } from "./states";

/**
 * Visual-verification harness for a coach's controls on a student's page: the
 * REAL CreatorIdentityBlock, CreatorDealEditor, AddDealPanel,
 * ArchivedDealsSheet and CreatorAccountsPanel over an in-memory fake of the
 * K3 routes and the coach join routes. `?state=` picks what is open:
 *
 *   chips          deal chips (one with no account), tracking-only chips
 *   editor         the deal editor slideout
 *   editor-revenue the editor with Revenue Tracking open for editing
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
 *   accounts       the Accounts panel: login + tracking-only rows
 *   handle-error   Add by username with an invalid username
 *   handle-warning Add by username answered with "couldn't find" (link pasted)
 *   archived       the Archived list with Restore
 *   readonly       View-as: every chip, no control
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
