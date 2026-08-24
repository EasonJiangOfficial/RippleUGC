import type { Metadata } from "next";
import { EditorJobsView } from "@/components/editing/EditorJobsView";

export const metadata: Metadata = {
  title: "Jobs",
  robots: { index: false, follow: false },
};

/**
 * `/editor/jobs` — the editor's own editing jobs list.
 *
 * The SAME list the creator sees on `/editing`, with the viewer flipped, so
 * "waiting on you" names the editor here and the creator there. Access is the
 * editor route group's guard plus `requireEditor` on the data route; this page
 * adds no gate of its own and must never grow one, because a second gate is a
 * second opinion about who an editor is.
 */
export default function EditorJobsPage() {
  return <EditorJobsView />;
}
