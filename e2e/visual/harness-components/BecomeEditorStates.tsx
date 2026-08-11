"use client";

/**
 * Visual harness for the REAL `components/editor/BecomeEditorCard.tsx`.
 *
 * The component is IMPORTED, never copied.
 *
 * ⚠️ THE PAIR TO LOOK AT IS "PENDING" AND "REVOKED". They are the two states the
 * owner's manual-approval ruling created (2026-08-11), they come from different
 * database columns (`approvedAt` vs `active`), and the product's single worst
 * available failure is showing one of them the other's message: telling somebody
 * whose access was withdrawn that their application is under review. On screen
 * they must not be mistakable — different icon, different colour, different
 * sentence.
 *
 * All four states are prop-driven. Three of them exist only behind a session AND
 * a database row, so there is no other way to see them; and unlike the credits
 * harness there is no `fetch` branch inside this component to prove out — the
 * page owns every request.
 */
import {
  BecomeEditorCard,
  BECOME_EDITOR_HEADINGS,
  type ApplicationState,
} from "@/components/editor/BecomeEditorCard";
import { AuthShell } from "@/components/auth/AuthShell";

const ORDER: readonly { key: ApplicationState; note: string }[] = [
  { key: "none", note: "has not applied — the one CTA" },
  { key: "pending", note: "applied, waiting on the owner. Can claim NOTHING." },
  { key: "approved", note: "in the general Ripple pool" },
  {
    key: "revoked",
    note: "access withdrawn — must NOT read as 'under review'",
  },
];

export function BecomeEditorStates() {
  return (
    <div className="min-h-screen bg-[var(--surface-primary)] px-4 py-10">
      <div className="mx-auto max-w-md space-y-12">
        {ORDER.map(({ key, note }) => (
          <section key={key} data-testid={`become-editor-state-${key}`}>
            <h2 className="mb-1 text-xs uppercase tracking-wider text-themed-dim">
              {key} — {BECOME_EDITOR_HEADINGS[key]}
            </h2>
            <p className="mb-3 text-[11px] text-themed-dim">{note}</p>
            <AuthShell>
              <BecomeEditorCard state={key} />
            </AuthShell>
          </section>
        ))}

        {/* The submit-failure banner, which no happy path reaches. */}
        <section data-testid="become-editor-state-error">
          <h2 className="mb-1 text-xs uppercase tracking-wider text-themed-dim">
            none + submit error
          </h2>
          <p className="mb-3 text-[11px] text-themed-dim">
            the POST failed; the CTA stays pressable
          </p>
          <AuthShell>
            <BecomeEditorCard
              state="none"
              error="That didn't go through. Try again."
            />
          </AuthShell>
        </section>
      </div>
    </div>
  );
}
