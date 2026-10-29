"use client";

import { notFound } from "next/navigation";
import { BecomeEditorStates } from "@/e2e/visual/harness-components/BecomeEditorStates";
import { EditorDirection, EditorLocaleProvider } from "@/lib/i18n/useEditorLocale";

/**
 * Visual-verification harness — the self-serve editor application card
 * (`components/editor/BecomeEditorCard.tsx`) in all four states plus the submit
 * error. Three of the four exist only behind a session and an `EditorProfile`
 * row, so this is the only way to look at them. See `e2e/visual/README.md`.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It renders the component from props — no session, no fetch,
 * never a live query, never the (production) database.
 *
 * ⛔ AND NOT THE CARD `/become-editor` RENDERS. That page has its own inline
 * copy (see the ⛔ block in components/editor/BecomeEditorCard.tsx), so what is
 * photographed here is not what an applicant sees.
 */
export default function BecomeEditorHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  // The same locale tree as app/become-editor/page.tsx, so a seeded Urdu
  // locale ("ripple.editor.locale" in localStorage) reads right to left here.
  return (
    <EditorLocaleProvider persist={false}>
      <EditorDirection>
        <BecomeEditorStates />
      </EditorDirection>
    </EditorLocaleProvider>
  );
}
