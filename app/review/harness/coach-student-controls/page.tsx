import { notFound } from "next/navigation";

import { CoachStudentControlsStates } from "./CoachStudentControlsStates";
import { HARNESS_STATES, type HarnessState } from "./states";

/**
 * Visual-verification harness for a coach's controls on a student's page: the
 * REAL CreatorIdentityBlock, CreatorDealEditor, AddDealSheet,
 * ArchivedDealsSheet and CreatorAccountsPanel over an in-memory fake of the
 * K3 routes. `?state=` picks what is open:
 *
 *   chips          deal chips (one with no account), tracking-only chips
 *   editor         the deal editor slideout
 *   editor-revenue the editor with Revenue Tracking open for editing
 *   conflict       a save answered 409, reloaded with the newer version
 *   add-deal       the Add UGC deal sheet, a name typed
 *   cap            the sheet refused by the student's plan cap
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
