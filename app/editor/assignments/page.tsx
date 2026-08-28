"use client";

/**
 * app/editor/assignments/page.tsx — the head editor's assignment screen.
 *
 * ⚠️ A CLIENT COMPONENT, and only because of language. It does no server work
 * (no session read, no query, no fetch) — `EditorManager` loads its own data.
 * `useEditorT` is a hook, so the two strings here cannot be translated from a
 * server component, and this page was the only thing on /editor still painting
 * English into a Hindi page.
 */
import { EditorManager } from "@/components/editor/EditorManager";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

export default function HeadEditorAssignmentsPage() {
  const t = useEditorT("earnings");
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-heading-3 text-themed">{t("assignments.title")}</h1>
        <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
          {t("assignments.blurb")}
        </p>
      </div>
      <EditorManager
        assignEndpoint="/api/editor/assignments"
        hideInvite
        hidePreferences
      />
    </div>
  );
}
