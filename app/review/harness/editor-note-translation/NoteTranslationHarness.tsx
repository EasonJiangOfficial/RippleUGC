"use client";
import { EditorLocaleProvider, useEditorLocale, useEditorT } from "@/lib/i18n/useEditorLocale";
import { LOCALE_CODES, type Locale } from "@/lib/i18n/locales";
import { TranslatedEditorNote } from "@/components/editor/TranslatedEditorNote";
function Notes() {
  const { locale, setLocale, dir } = useEditorLocale();
  const t = useEditorT("marketplace");
  return <main className="mx-auto flex max-w-2xl flex-col gap-6 px-5 py-10" dir={dir}>
    <label className="flex flex-wrap items-center gap-3 text-body-sm">Editor language
      <select aria-label="Editor language" value={locale} onChange={(event) => void setLocale(event.target.value as Locale)} className="glass-input min-h-11 px-3">
        {LOCALE_CODES.map((value) => <option key={value} value={value}>{value}</option>)}
      </select>
    </label>
    <section className="surface-secondary flex flex-col gap-3 rounded-control px-4 py-4" data-testid="brief-proof">
      <h1 className="text-body-sm font-semibold">{t("brief.heading")}</h1>
      <TranslatedEditorNote source={{ kind: "request", id: "proof-job", field: "original" }} original={'  Keep the opening quick.\nAt 00:04 use "BUY NOW" and https://example.com/brief  '} />
    </section>
    <section className="surface-secondary flex flex-col gap-3 rounded-control px-4 py-4" data-testid="revision-proof">
      <h2 className="text-body-sm font-semibold">{t("brief.revisionNote")}</h2>
      <TranslatedEditorNote source={{ kind: "request", id: "proof-job", field: "revision" }} original={"Make the first shot shorter.\nKeep the last shot."} />
    </section>
  </main>;
}
export function NoteTranslationHarness() { return <EditorLocaleProvider persist={false}><Notes /></EditorLocaleProvider>; }
