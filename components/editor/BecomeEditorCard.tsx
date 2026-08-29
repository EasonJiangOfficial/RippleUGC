"use client";

/**
 * The self-serve editor application card — owner, 2026-08-11: *"they should be
 * able to just sign up to Ripple and then start editing… then I manually
 * approve them."*
 *
 * PURELY PRESENTATIONAL, and split out of app/become-editor/page.tsx for one
 * reason: three of its four states only exist behind a session and a database
 * row, so the only way to SEE them is to render the card from props. The page
 * owns the session, the fetch and the POST; this owns the pixels.
 *
 * ⛔ THE "BOTH THE PAGE AND THE HARNESS RENDER THIS COMPONENT, NEVER A COPY"
 *    CLAIM THAT USED TO SIT HERE IS FALSE, AND IT IS FALSE IN THE WAY IT
 *    WARNED ABOUT. Grep it: the only importers are
 *    app/review/harness/become-editor/page.tsx and
 *    e2e/visual/harness-components/BecomeEditorStates.tsx. `/become-editor`
 *    itself renders its OWN inline panels and its OWN
 *    app/become-editor/ApplicationForm.tsx — so what the applicant actually
 *    sees IS a copy of this, and the harnesses are photographing the other
 *    one. Two smaller copies come with it: `BECOME_EDITOR_HEADINGS` below
 *    duplicates `become.heading.*` from lib/i18n/en/workspace.ts verbatim, and
 *    the local form duplicates `application.*`.
 *
 *    ⚠️ SO A PIXEL FIX MADE HERE DOES NOT REACH USERS, and a copy fix made on
 *    the page does not reach these screenshots. Do not "fix" that by editing
 *    both — repoint app/become-editor/page.tsx at this component (that is what
 *    the split was for), or retire this one. Until then, treat every sentence
 *    below as harness-only.
 *
 * ⚠️ "REVOKED" MUST NEVER READ AS "PENDING". They come from different columns
 * (`EditorProfile.active` vs `approvedAt`), and telling someone whose access was
 * withdrawn that their application is under review is a lie the product would
 * tell on every visit.
 *
 * ═══ WHAT CHANGED ON 2026-08-15 ════════════════════════════════════════════
 * Owner: *"for the application there should be questions right now I just click
 * the button and it just sends it, it also doesnt collect my email or
 * anything"*. `none` is no longer one button — it is the questionnaire
 * (`EditorApplicationForm`).
 *
 * `pending` gained a second job with it. The answers are EDITABLE while a
 * decision is outstanding (people fix a portfolio link that 404s), so pending
 * shows the reassurance FIRST, then what was sent, then a way in to change it.
 * The reassurance stays the headline: opening straight into a wall of inputs
 * would read as "we lost it, do it again".
 */
import { useState } from "react";
import Link from "next/link";
import { Ban, CheckCircle2, Clock, Pencil, Scissors } from "lucide-react";
import { AuthCard, AuthError } from "@/components/auth/AuthShell";
import { EditorApplicationForm } from "@/components/editor/EditorApplicationForm";
import { EditorApplicationSummary } from "@/components/editor/EditorApplicationSummary";
import type { EditorApplicationAnswers } from "@/lib/editor/application";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { MessageKey } from "@/lib/i18n/catalogue";

/**
 * ⚠️ A SUBSET of `EditorApplicationState` (lib/editor/provisioning.ts:51) — NOT
 * a mirror, and it is not in app/api/become-editor/route.ts, which is where
 * this comment used to send people. The real union has FIVE members; the one
 * missing here is `"rejected"`, which app/become-editor/page.tsx does render.
 * That is one more way this card and the page an applicant actually sees have
 * drifted apart (see the ⛔ block above) — not a state to bolt on here, since
 * nothing but the harnesses renders this component at all.
 */
export type ApplicationState = "none" | "pending" | "approved" | "revoked";

/**
 * ⚠️ ENGLISH, AND IT STAYS. The visual harness
 * (e2e/visual/harness-components/BecomeEditorStates.tsx) renders these as its
 * own section titles OUTSIDE React state, and this whole card is read BEFORE
 * any locale is known (an applicant has no `User.editorLocale` yet). The card
 * itself reads the catalogue via `BECOME_EDITOR_HEADING_KEYS` below.
 */
export const BECOME_EDITOR_HEADINGS: Record<ApplicationState, string> = {
  none: "Edit for Ripple",
  pending: "Application received",
  approved: "You are a Ripple editor",
  revoked: "Editor access is off",
};

const BECOME_EDITOR_HEADING_KEYS: Record<
  ApplicationState,
  MessageKey<"workspace">
> = {
  none: "become.heading.none",
  pending: "become.heading.pending",
  approved: "become.heading.approved",
  revoked: "become.heading.revoked",
};

export function BecomeEditorCard({
  state,
  accountEmail = null,
  maxActiveClaims = 6,
  answers = null,
  working = false,
  error = "",
  onApply,
}: {
  state: ApplicationState;
  /** The session `User.email`. Shown on the form; never an input. */
  accountEmail?: string | null;
  /** `EDITOR_MAX_ACTIVE_CLAIMS`, over the wire from GET /api/become-editor. */
  maxActiveClaims?: number;
  /** Answers already on file, for the pending read-back and re-edit. */
  answers?: EditorApplicationAnswers | null;
  working?: boolean;
  error?: string;
  onApply?: (answers: EditorApplicationAnswers) => void;
}) {
  const t = useEditorT("workspace");
  const [editing, setEditing] = useState(false);

  return (
    <>
      <div className="mb-5 text-center">
        <div className="mb-3 inline-flex h-10 w-10 items-center justify-center border border-[color-mix(in_srgb,var(--link)_25%,transparent)] bg-[color-mix(in_srgb,var(--link)_10%,transparent)]">
          <Scissors size={20} className="text-[var(--link)]" />
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          {t(BECOME_EDITOR_HEADING_KEYS[state])}
        </h1>
      </div>

      <AuthCard>
        {/* The form renders its OWN error banner in place, above question 01.
            This one covers the states that have no form. */}
        {error && state !== "none" && !editing && (
          <div className="mb-4">
            <AuthError>{error}</AuthError>
          </div>
        )}

        {state === "none" && (
          <div className="space-y-5" data-testid="become-editor-apply">
            <p className="text-sm leading-relaxed text-themed-muted">
              {t("become.none.intro")}
            </p>
            <EditorApplicationForm
              accountEmail={accountEmail}
              maxActiveClaims={maxActiveClaims}
              working={working}
              error={error}
              onSubmit={(a) => onApply?.(a)}
            />
          </div>
        )}

        {state === "pending" && (
          <div className="space-y-4" data-testid="become-editor-pending">
            <div className="flex items-start gap-2 text-sm text-themed">
              <Clock
                size={18}
                className="mt-0.5 shrink-0 text-[var(--color-warning)]"
              />
              <p>{t("become.pending.body")}</p>
            </div>

            {editing ? (
              <div className="border-t border-[var(--hairline)] pt-4">
                <EditorApplicationForm
                  accountEmail={accountEmail}
                  maxActiveClaims={maxActiveClaims}
                  initialAnswers={answers}
                  working={working}
                  error={error}
                  onSubmit={(a) => onApply?.(a)}
                />
              </div>
            ) : (
              <>
                {answers && (
                  <div className="border-t border-[var(--hairline)] pt-4">
                    <p className="mb-3 font-mono text-micro uppercase text-themed-dim">
                      {t("become.pending.sentLabel")}
                    </p>
                    <EditorApplicationSummary
                      answers={answers}
                      testId="become-editor-answers"
                    />
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="inline-flex h-10 w-full items-center justify-center gap-2 border border-[var(--border-strong)] bg-[var(--surface)] text-sm font-medium text-themed transition-colors hover:bg-[var(--surface-hover)] active:translate-y-px"
                >
                  <Pencil size={14} aria-hidden />
                  {t("become.pending.edit")}
                </button>
                <Link
                  href="/dashboard"
                  className="glass-button-primary inline-flex h-11 w-full items-center justify-center text-body-sm font-semibold"
                >
                  {t("become.backToDashboard")}
                </Link>
              </>
            )}
          </div>
        )}

        {state === "approved" && (
          <div className="space-y-4" data-testid="become-editor-approved">
            <div className="flex items-start gap-2 text-sm text-themed">
              <CheckCircle2
                size={18}
                className="mt-0.5 shrink-0 text-[var(--color-success)]"
              />
              <p>{t("become.approved.body")}</p>
            </div>
            <Link
              href="/editor/marketplace"
              className="glass-button-primary inline-flex h-11 w-full items-center justify-center text-body-sm font-semibold"
            >
              {t("become.approved.cta")}
            </Link>
          </div>
        )}

        {/*
          ⚠️ DELIBERATELY *NOT* WARNING-AMBER. Pending uses amber, and a revoked
          card in the same colour with the same icon family was mistakable for it
          on screen — the exact confusion the two-column state model exists to
          prevent. Dim/neutral matches the admin tab's own "Revoked" chip, so the
          two surfaces describing the same row agree.
        */}
        {state === "revoked" && (
          <div className="space-y-4" data-testid="become-editor-revoked">
            <div className="flex items-start gap-2 text-sm text-themed">
              <Ban size={18} className="mt-0.5 shrink-0 text-themed-dim" />
              <p>{t("become.revoked.body")}</p>
            </div>
            <Link
              href="/dashboard"
              className="glass-button-primary inline-flex h-11 w-full items-center justify-center text-body-sm font-semibold"
            >
              {t("become.backToDashboard")}
            </Link>
          </div>
        )}
      </AuthCard>
    </>
  );
}
