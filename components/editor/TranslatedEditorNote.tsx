"use client";
import { useEffect, useState } from "react";
import { useEditorLocale, useEditorT } from "@/lib/i18n/useEditorLocale";
import type { EditorNoteSource } from "@/lib/editor/note-translation-source";

/** Dynamic creator prose only. Captions and creator/admin views stay original. */
export function TranslatedEditorNote({ source, original, preview = false }: { source: EditorNoteSource; original: string; preview?: boolean }) {
  const { locale, dir } = useEditorLocale();
  const t = useEditorT("marketplace");
  const identity = JSON.stringify([source.kind, source.id, source.field, original, locale]);
  const [state, setState] = useState<{ identity: string; text?: string; failed?: boolean }>({ identity });
  const [shownOriginal, setShownOriginal] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const current = state.identity === identity ? state : { identity };
  const translated = Boolean(current.text && current.text !== original);
  const displayOriginal = !translated || shownOriginal === identity;
  useEffect(() => {
    if (!original.trim()) return;
    const controller = new AbortController();
    let active = true;
    setState({ identity });
    void fetch("/api/editor/note-translation", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...source, locale }), signal: controller.signal,
    }).then(async (response) => {
      if (!response.ok) throw new Error("Translation unavailable");
      const body = await response.json();
      if (body.original !== original || body.targetLocale !== locale || typeof body.translatedText !== "string") throw new Error("Note changed");
      if (active) setState({ identity, text: body.translatedText });
    }).catch(() => { if (active) setState({ identity, failed: true }); });
    return () => { active = false; controller.abort(); };
  }, [identity, attempt]); // identity includes every source/locale field
  return (
    <span className="block min-w-0">
      <span dir={displayOriginal ? "auto" : dir} className={`block whitespace-pre-wrap break-words${preview ? " line-clamp-2" : ""}`}>
        {displayOriginal ? original : current.text}
      </span>
      {translated && <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-themed-muted">
        <span>{t("translation.label")}</span>
        <button type="button" className="min-h-11 underline underline-offset-2" onClick={(event) => { event.stopPropagation(); setShownOriginal(displayOriginal ? null : identity); }}>
          {t(displayOriginal ? "translation.viewTranslation" : "translation.viewOriginal")}
        </button>
      </span>}
      {current.failed && <span className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-themed-muted">
        <span>{t("translation.unavailable")}</span>
        <button type="button" className="min-h-11 underline underline-offset-2" onClick={(event) => { event.stopPropagation(); setAttempt((value) => value + 1); }}>{t("translation.retry")}</button>
      </span>}
    </span>
  );
}
