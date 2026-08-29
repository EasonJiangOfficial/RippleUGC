"use client";

/**
 * Visual harness for `components/editor/BecomeEditorCard.tsx`.
 *
 * ⛔ IT IS IMPORTED, NOT COPIED — BUT THAT IS NOT THE SAME AS "THIS IS WHAT
 *    APPLICANTS SEE", WHICH IS WHAT THIS SENTENCE USED TO IMPLY.
 *    `/become-editor` renders its OWN inline panels and its OWN
 *    app/become-editor/ApplicationForm.tsx and imports BecomeEditorCard
 *    nowhere, so these screenshots prove nothing about the applicant's screen
 *    and the two have already drifted ("Which software?" here vs "Which one?"
 *    there; no `rejected` state here, one there). See the ⛔ block at the top
 *    of BecomeEditorCard.tsx for the fix — repoint the page at the component,
 *    or retire the component.
 *
 * ⚠️ THE PAIR TO LOOK AT IS "PENDING" AND "REVOKED". They are the two states the
 * owner's manual-approval ruling created (2026-08-11), they come from different
 * database columns (`approvedAt` vs `active`), and the product's single worst
 * available failure is showing one of them the other's message: telling somebody
 * whose access was withdrawn that their application is under review. On screen
 * they must not be mistakable — different icon, different colour, different
 * sentence.
 *
 * ⚠️ AND SINCE 2026-08-15, "NONE" IS THE FORM. Owner: *"for the application
 * there should be questions right now I just click the button and it just sends
 * it, it also doesnt collect my email or anything"*. Two of the states below
 * exist only to be looked at: the EMPTY form, and the SAME form after a submit
 * with every required answer missing — nine questions in one column is exactly
 * the shape that falls apart when six of them turn red at once, and it is not
 * reachable in a screenshot any other way.
 *
 * All states are prop-driven. Most of them exist only behind a session AND a
 * database row, so there is no other way to see them; and unlike the credits
 * harness there is no `fetch` branch inside this component to prove out — the
 * page owns every request.
 */
import { useEffect, useRef } from "react";
import {
  BecomeEditorCard,
  BECOME_EDITOR_HEADINGS,
  type ApplicationState,
} from "@/components/editor/BecomeEditorCard";
import { AuthShell } from "@/components/auth/AuthShell";
import type { EditorApplicationAnswers } from "@/lib/editor/application";

const ACCOUNT_EMAIL = "noa.ferreira@example.com";

/** A filled application, as the route stores it. */
const ANSWERS: EditorApplicationAnswers = {
  country: "US",
  portfolioUrls: [
    "https://drive.google.com/drive/folders/1a2b3c-reel",
    "https://www.youtube.com/@noa.edits",
  ],
  yearsEditing: "THREE_TO_FIVE",
  software: ["CAPCUT", "AFTER_EFFECTS", "OTHER"],
  softwareOther: "Alight Motion",
  weeklyVideoCapacity: 8,
  turnaround: "ONE_TO_TWO_DAYS",
  discordHandle: "noa.edits",
  niches: "fitness, talking-head, faceless",
  timezone: "Europe/Lisbon",
  notes: "Happy to take a paid test edit before you decide.",
};

const ORDER: readonly {
  key: ApplicationState;
  note: string;
  answers?: EditorApplicationAnswers | null;
}[] = [
  { key: "none", note: "has not applied — the nine questions, empty" },
  {
    key: "pending",
    note: "applied, waiting on the owner. Can claim NOTHING — and can still fix a broken link.",
    answers: ANSWERS,
  },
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
        {ORDER.map(({ key, note, answers }) => (
          <section key={key} data-testid={`become-editor-state-${key}`}>
            <h2 className="mb-1 text-xs uppercase tracking-wider text-themed-dim">
              {key} — {BECOME_EDITOR_HEADINGS[key]}
            </h2>
            <p className="mb-3 text-[11px] text-themed-dim">{note}</p>
            <AuthShell>
              <BecomeEditorCard
                state={key}
                accountEmail={ACCOUNT_EMAIL}
                maxActiveClaims={6}
                answers={answers ?? null}
              />
            </AuthShell>
          </section>
        ))}

        <ValidationErrorState />

        {/* The submit-failure banner, which no happy path reaches. */}
        <section data-testid="become-editor-state-error">
          <h2 className="mb-1 text-xs uppercase tracking-wider text-themed-dim">
            none + submit error
          </h2>
          <p className="mb-3 text-[11px] text-themed-dim">
            the POST failed; the form stays filled and submittable
          </p>
          <AuthShell>
            <BecomeEditorCard
              state="none"
              accountEmail={ACCOUNT_EMAIL}
              maxActiveClaims={6}
              error="That didn't go through. Try again."
            />
          </AuthShell>
        </section>
      </div>
    </div>
  );
}

/**
 * THE FORM WITH EVERY REQUIRED FIELD RED.
 *
 * There is no prop for this — the errors are the form's own state, set by its
 * own submit handler, which is the point: a harness that faked them with a prop
 * would prove a prop renders, not that the real validator produces a legible
 * screen. So this drives the REAL control: it clicks submit on an empty form,
 * once, after mount.
 */
function ValidationErrorState() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const button = ref.current?.querySelector<HTMLButtonElement>(
      'button[type="submit"]',
    );
    button?.click();
  }, []);

  return (
    <section ref={ref} data-testid="become-editor-state-invalid">
      <h2 className="mb-1 text-xs uppercase tracking-wider text-themed-dim">
        none — submitted empty
      </h2>
      <p className="mb-3 text-[11px] text-themed-dim">
        six required answers missing at once. Nothing was sent.
      </p>
      <AuthShell>
        <BecomeEditorCard
          state="none"
          accountEmail={ACCOUNT_EMAIL}
          maxActiveClaims={6}
        />
      </AuthShell>
    </section>
  );
}
