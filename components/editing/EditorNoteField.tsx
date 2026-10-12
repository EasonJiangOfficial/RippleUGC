"use client";

/**
 * The optional note a creator hands an editor with a job. One field for every
 * send flow (one video, several, the pool batch), so the copy, the limit and
 * the counter cannot drift between them. The server is the authority on the
 * limit: `handOffNotes` / `EditRequest.notes` are both capped at 5000.
 */
import { useId } from "react";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

export const EDITOR_NOTE_MAX = 5000;
/** The counter stays quiet until the creator is close to the cap. */
const COUNTER_FROM = EDITOR_NOTE_MAX - 500;

export function EditorNoteField({
  value,
  onChange,
  disabled = false,
  rows = 3,
  testId,
  className = "",
}: {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly disabled?: boolean;
  readonly rows?: number;
  readonly testId?: string;
  readonly className?: string;
}) {
  const id = useId();
  const t = useEditorT("workspace");
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <label htmlFor={id} className="text-control text-themed-muted">
        {t("handOffNote.fieldLabel")}
      </label>
      <textarea
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        rows={rows}
        maxLength={EDITOR_NOTE_MAX}
        placeholder={t("handOffNote.fieldPlaceholder")}
        data-testid={testId}
        className="glass-input max-h-72 w-full resize-y px-3 py-2 text-body-sm"
        // Grows with the note (the house auto-grow, see the planner Script
        // field) so a long brief is never read through a scrolled slot; the
        // floor keeps `rows` of room while it is empty.
        style={{ fieldSizing: "content", minHeight: `calc(${rows}lh + 1rem + 2px)` } as React.CSSProperties}
      />
      {value.length >= COUNTER_FROM ? (
        <span
          className="self-end text-caption tabular-nums text-themed-dim"
          data-testid={testId ? `${testId}-count` : undefined}
        >
          {value.length}/{EDITOR_NOTE_MAX}
        </span>
      ) : null}
    </div>
  );
}
