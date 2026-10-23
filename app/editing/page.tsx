/**
 * `/editing` — everything this creator has sent to their editor.
 *
 * Ported from V2's editing board for its UX, its states and its copy voice.
 * NOT ported: V2's `EditRequest` model family, which shipped a second editing
 * data model alongside the post-based flow and was removed for exactly that
 * reason. Every block on this page is a `ScheduledPost` — the same row the
 * planner shows — so the queue and the planner cannot drift apart.
 *
 * ACCESS IS DECIDED HERE, server-side, before a byte of the page is sent. Read
 * `require-editing-access.ts` for the rule and for why a hidden nav row is not
 * enough on its own.
 */
import type { Metadata } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { markEditingVisited } from "@/lib/creator/editing-visit";
import { requireEditingAccess } from "@/app/editing/require-editing-access";
import { EditingQueueView } from "@/components/creator-editing/EditingQueueView";

// `requireEditingAccess` reads the signed-in creator's row from Postgres, so
// this page is per-request and must never be prerendered into `next build`.
// See __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Editing",
  robots: { index: false, follow: false },
};

export default async function EditingPage() {
  // ONE guard (owner, 2026-10-21: *"only availbe on max and pro plan unless
  // assigned an editor"*). `requireEditingAccess` admits an assigned editor on
  // any plan, a PRO / MAX / ADMIN plan, or a job already in flight, and checks
  // the creator's own editing switch. The old plan-only lock that ran first
  // refused LITE / FREE creators who HAD an assigned editor; it is gone.
  await requireEditingAccess();

  // ⛳ THE "CHECK OUT THE EDITING PAGE" ONBOARDING STEP'S ONLY SIGNAL (owner,
  // 2026-09-04: *"I need to add, chekc out editing page to it for pro and max
  // plan"*). See `markEditingVisited` for why it is first-wins and never throws.
  //
  // ⚠️ AFTER THE ACCESS GUARD, and that ordering is the whole honesty of the
  // step. It can `redirect()`, and a redirect throws — so stamping
  // above them would credit a creator who was bounced straight back off the
  // page with having looked at it. /inspiration and /finances state the same
  // rule; both keep their guard and their stamp in ONE module, in this order,
  // because a guard in a sibling layout runs in PARALLEL and orders nothing.
  //
  // ⚠️ THE SESSION USER, NOT THE ACTING ONE. Under admin "view as" the acting
  // id is the CREATOR being inspected, and an admin opening this page is not
  // that creator checking anything out. Stamping the session user keeps the
  // creator's own step honest; the admin's own row is stamped instead, which is
  // exactly what happened (they opened the page).
  //
  // Awaited rather than fired and forgotten: an un-awaited promise in a server
  // component is not guaranteed to run to completion, and this is one indexed
  // no-op update on every visit after the first.
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (userId) await markEditingVisited(userId);
  /**
   * ⛔ NO LOCALE PROVIDER AND NO LANGUAGE SELECTOR ON THIS PAGE, ON PURPOSE.
   *
   * One was added here on 2026-09-01 and removed the same day. Owner, in his
   * own correction: *"you misunderstand me, I dont want the language selector
   * on the editing page creator side I want it on editors route landing page
   * and on the editor side becuase the editors are most likely
   * international"*, and *"for creators most fo them understand english so
   * dont ahve the language selector creator side"*.
   *
   * The ambiguity that caused it: "the editing page" reads as THIS route,
   * `/editing`, but this is the CREATOR's surface - where a creator sends
   * clips OUT to an editor. The people the five locales were written for are
   * on the other side of that hand-off. The control lives in three places, all
   * of them the editor's: `/editors` (the public pitch), the editor rail
   * (`components/editor/EditorLanguageSelect.tsx`), and editor settings
   * (`components/settings/EditorLanguageCard.tsx`).
   *
   * ⛔ DO NOT ADD ONE BACK because this page is called "Editing". That is the
   * third time round this loop; the owner has now ruled on it explicitly.
   */
  return <EditingQueueView />;
}
