"use client";

import { notFound } from "next/navigation";
import { BecomeEditorStates } from "@/e2e/visual/harness-components/BecomeEditorStates";

/**
 * Visual-verification harness — the self-serve editor application card
 * (`components/editor/BecomeEditorCard.tsx`) in all four states plus the submit
 * error. Three of the four exist only behind a session and an `EditorProfile`
 * row, so this is the only way to look at them. See `e2e/visual/README.md`.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It renders the REAL component from props — no session, no fetch,
 * never a live query, never the (production) database.
 */
export default function BecomeEditorHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <BecomeEditorStates />;
}
