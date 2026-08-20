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
 * `require-assigned-editor.ts` for why a hidden nav row is not enough.
 */
import type { Metadata } from "next";
import { requireAssignedEditor } from "@/app/editing/require-assigned-editor";
import { EditingQueueView } from "@/components/creator-editing/EditingQueueView";

export const metadata: Metadata = {
  title: "Editing",
  robots: { index: false, follow: false },
};

export default async function EditingPage() {
  await requireAssignedEditor();
  return <EditingQueueView />;
}
