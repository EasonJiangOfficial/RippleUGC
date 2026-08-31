"use client";

/**
 * components/editor/EditorLanguageSelect.tsx — THE LANGUAGE SWITCHER, IN THE
 * NAV.
 *
 * Owner: *"Make sure there's a language selector in the nav bar or something on
 * the editor route."* and *"A lot of these editors are going to be from
 * Pakistan, India, and Indonesia."*
 *
 * ═══ WHY THE SETTINGS CARD WAS NOT ENOUGH ══════════════════════════════════
 * `components/settings/EditorLanguageCard.tsx` has done this job since
 * 2026-08-27, and it works — but it lives at `/editor/settings`, which is the
 * FIRST entry of the account menu, behind an avatar, on a page reached by
 * reading the English word "Settings". Somebody who cannot read English cannot
 * navigate an English nav to find the control that stops the nav being in
 * English. The fix is not a better Settings page; it is putting the control on
 * the first screen.
 *
 * ═══ BOTH SURVIVE, AND THERE IS STILL ONE SOURCE OF TRUTH ══════════════════
 * The Settings card is NOT deleted. Both it and this render the same
 * `useEditorLocale()` context and call the same `setLocale`, so they cannot
 * disagree: change the language here and the Settings select is already
 * showing the new value when you open it. Deleting the card would only remove
 * a place people have already learned to look, and duplicating a CONTROL over
 * shared state is not duplicating state.
 *
 * ═══ EVERY OPTION IS IN ITS OWN SCRIPT ═════════════════════════════════════
 * हिन्दी, اردو, Bahasa Indonesia, Tagalog, English. A list that says "Hindi,
 * Urdu, Indonesian" in English is the same trap as burying it in Settings: it
 * only works for the people who did not need it. The English name rides along
 * in `title` and `aria-label` for a screen reader and for the admin looking
 * over a shoulder. The endonyms come from `LOCALES` in lib/i18n/locales.ts,
 * which is the one place they are written down.
 *
 * ═══ A NATIVE `<select>`, DELIBERATELY ════════════════════════════════════
 * The mobile drawer and the desktop rail both mount this, and the native
 * control is the one thing that is already correct in both: it renders the
 * platform picker on a phone, it is keyboard-operable, it needs no portal (so
 * no `dir` plumbing — see the PORTALS note in useEditorLocale.tsx), and its
 * dropdown is not clipped by the sidebar's `overflow-y-auto`. A Radix Select
 * here would be more chrome and one more portal to get right in Urdu.
 */
import { useState } from "react";
import { Languages } from "lucide-react";
import { cn } from "@/lib/utils";
import { LOCALE_LIST, type Locale } from "@/lib/i18n/locales";
import { hasTranslations } from "@/lib/i18n/catalogue";
import { useEditorLocale, useEditorT } from "@/lib/i18n/useEditorLocale";

/**
 * ⚠️ IT DOES NOT TAKE A `collapsed` PROP, and that is a decision. The sidebar
 * can be collapsed to a 64px icon rail, where the closed select truncates
 * ("Bahasa Indonesia" does not fit). The OPEN list is the browser's own popup
 * and is never clipped, so every option stays readable in full and the control
 * still works. A second rail-only rendering would be a second thing to keep
 * right in Urdu for a state the reader has to opt into on desktop.
 */
export function EditorLanguageSelect({ className }: { className?: string }) {
  const { locale, loading, setLocale } = useEditorLocale();
  const t = useEditorT("workspace");
  const [failed, setFailed] = useState(false);

  return (
    <div
      className={cn("flex min-w-0 items-center gap-2", className)}
      data-testid="editor-language-select-nav"
    >
      <Languages
        className="h-4 w-4 shrink-0 text-themed-muted"
        aria-hidden="true"
      />
      <select
        aria-label={t("settings.language.rowLabel")}
        aria-invalid={failed || undefined}
        data-testid="editor-nav-language-select"
        disabled={loading}
        value={locale}
        onChange={(e) => {
          setFailed(false);
          void setLocale(e.target.value as Locale).then((ok) => setFailed(!ok));
        }}
        className={cn(
          "min-w-0 flex-1 cursor-pointer truncate rounded-md border bg-transparent py-1.5 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50",
          "px-2",
          failed
            ? "border-[var(--color-danger)]"
            : "border-transparent hover:border-themed",
        )}
      >
        {LOCALE_LIST.map((l) => {
          const ready = hasTranslations(l.code);
          return (
            <option
              key={l.code}
              value={l.code}
              title={l.englishName}
              disabled={!ready}
            >
              {ready
                ? l.endonym
                : t("settings.language.notReady", { language: l.endonym })}
            </option>
          );
        })}
      </select>
    </div>
  );
}
