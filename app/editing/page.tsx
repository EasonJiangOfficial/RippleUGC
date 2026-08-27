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
  return <EditingQueueView />;
}
