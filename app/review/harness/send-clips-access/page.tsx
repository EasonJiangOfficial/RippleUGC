import { Suspense } from "react";
import { notFound } from "next/navigation";
import { SendClipsAccessStates } from "@/e2e/visual/harness-components/SendClipsAccessStates";

/**
 * Visual-verification harness — the send-clips gate.
 *
 * "Creators can see and use it REGARDLESS OF PLAN if they have an assigned
 * editor." One state per load: `?state=lite-with-editor` (the requirement),
 * `?state=lite-no-editor` (the one locked case), `?state=paid-no-editor`
 * (Pro/Max, unchanged). Batch (planner row) and single (panel) on each.
 *
 * Renders the REAL `SendClipsToEditorButton` against a stubbed `fetch` —
 * nothing here queries a database. Gated out of production builds, so this
 * route only exists under `next dev`.
 */
export default function SendClipsAccessHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <SendClipsAccessStates />
    </Suspense>
  );
}
