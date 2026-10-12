import { Suspense } from "react";
import { notFound } from "next/navigation";
import { EditorHandOffNotesStates } from "@/e2e/visual/harness-components/EditorHandOffNotesStates";

/**
 * Visual-verification harness — the creator's optional note to an editor.
 *
 * `?state=single` (One video, named editor), `?state=several` (per-video
 * notes on the named rail), `?state=pool` (one note for the pool batch),
 * `?state=editor` (the editor's read-only drawer), `?state=editor-board`
 * (the editor planner row preview).
 *
 * Renders the REAL components against a stubbed `fetch`; nothing here reaches
 * a database. Gated out of production builds.
 */
export default function EditorHandOffNotesHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <EditorHandOffNotesStates />
    </Suspense>
  );
}
