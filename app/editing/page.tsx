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
  await requireEditingAccess();
  return <EditingQueueView />;
}
