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
import { requireEditingAccess } from "@/app/editing/require-editing-access";
import { redirectIfLiteEditingLocked } from "@/lib/editor/require-lite-editing";
import { EditingQueueView } from "@/components/creator-editing/EditingQueueView";

export const metadata: Metadata = {
  title: "Editing",
  robots: { index: false, follow: false },
};

export default async function EditingPage() {
  // TWO gates, and they answer different questions. MERGE REPAIR (v2/catchup):
  // the plan gate was lost when this page was rebuilt on ScheduledPost, so a
  // Lite/FREE creator with an assigned editor reached the surface their plan
  // does not include.
  //
  //   1. PLAN — `redirectIfLiteEditingLocked` (the SAME guard /auto-edit runs):
  //      PRO/MAX, or a live boosted campaign, unlock editing. Lite/FREE go to
  //      billing. It has to run FIRST: "your plan does not include this" is a
  //      different, more useful answer than being bounced to the planner.
  //   2. RELATIONSHIP — `requireEditingAccess`: an assigned editor, or a job
  //      already in flight, and the creator's own auto-editing switch.
  await redirectIfLiteEditingLocked();
  await requireEditingAccess();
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
