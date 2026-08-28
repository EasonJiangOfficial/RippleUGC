"use client";

/**
 * components/settings/EditorLanguageCard.tsx — THE LANGUAGE SWITCHER.
 *
 * Owner, 2026-08-27, verbatim: *"also add a language selector in settings,
 * hindi, tagalog, indonesian, and pakastani that trnaslates everythign to their
 * lagnguage on editing side"*.
 *
 * ═══ EVERY OPTION IS SHOWN IN ITS OWN SCRIPT ═══════════════════════════════
 * हिन्दी, not "Hindi". اردو, not "Urdu". Somebody who needs the Hindi option
 * cannot necessarily read the English word for it, so an English-only list is
 * a language picker that only works for people who do not need one. The
 * English name rides along in the `title` and the `aria-label` so a screen
 * reader and an admin looking over a shoulder still get it.
 *
 * ═══ IT TAKES EFFECT WITHOUT A RELOAD ══════════════════════════════════════
 * `setLocale` writes through `EditorLocaleProvider`, which holds the value for
 * the whole /editor subtree, so the change is a React re-render: the copy
 * swaps and, for Urdu, the shell flips to right-to-left, in place. The PATCH
 * is what makes it survive the next reload.
 *
 * Same Card + icon chip + one row shape as `EditorNotificationsCard` beside it,
 * with the same optimistic write and rollback (which lives in the provider).
 */
import { useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Languages } from "lucide-react";
import { LOCALE_LIST, type Locale } from "@/lib/i18n/locales";
import { useEditorLocale } from "@/lib/i18n/useEditorLocale";

export function EditorLanguageCard() {
  const { locale, loading, setLocale } = useEditorLocale();
  const [failed, setFailed] = useState(false);

  return (
    <Card className="p-5" data-testid="editor-language-card">
      <div className="mb-6 flex items-center gap-3">
        <div className="rounded-xl border border-themed bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] p-2.5 text-[var(--color-primary)]">
          <Languages className="h-5 w-5" />
        </div>
        <h2 className="text-lg font-semibold text-themed">Language</h2>
      </div>

      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-themed">
            Your editor workspace language
          </p>
          <p className="mt-0.5 text-xs text-themed-muted">
            This changes the words on your editor pages only. Video briefs,
            names and links stay exactly as they were written.
          </p>
          {failed ? (
            <p role="alert" className="mt-1.5 text-xs font-medium text-[var(--color-danger)]">
              Could not save that. Try again.
            </p>
          ) : null}
        </div>
        <select
          aria-label="Your editor workspace language"
          data-testid="editor-language-select"
          disabled={loading}
          value={locale}
          onChange={(e) => {
            setFailed(false);
            void setLocale(e.target.value as Locale).then((ok) =>
              setFailed(!ok),
            );
          }}
          className="h-10 shrink-0 rounded-lg border border-[var(--glass-border)] bg-[var(--surface)] px-3 text-sm text-themed disabled:opacity-50"
        >
          {LOCALE_LIST.map((l) => (
            <option key={l.code} value={l.code} title={l.englishName}>
              {l.endonym}
            </option>
          ))}
        </select>
      </div>
    </Card>
  );
}
