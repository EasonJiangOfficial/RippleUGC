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
 * ═══ THE DUPLICATE IS GONE (2026-08-31) ════════════════════════════════════
 * A ⛔ block here used to warn that `/become-editor` rendered its OWN inline
 * panels and its OWN `app/become-editor/ApplicationForm.tsx`, so this
 * component and the harnesses that photograph it proved nothing about what an
 * applicant sees. That was true, and it cost the product the entire
 * translation: `application.*` and `become.*` were extracted here and
 * translated into hi, tl, ur and id — 60-odd keys, four times over — and shown
 * to NOBODY, because the screen an applicant actually reached was the
 * hard-coded English copy.
 *
 * The fix was the one that block named: `app/become-editor/page.tsx` now
 * renders THIS component, and the copy is deleted. There is one application
 * screen again.
 *
 * ⛔ SO DO NOT RE-FORK IT. If `/become-editor` needs a state or a field this
 * card does not have, add it HERE. That is how "rejected" arrived — the page's
 * copy had it, this did not.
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
 * ⚠️ ALL FIVE MEMBERS OF `EditorApplicationState` (lib/editor/provisioning.ts),
 * and it has to stay that way now that this is the screen an applicant
 * reaches. It was a four-member SUBSET until 2026-08-31 — "rejected" was
 * missing, and the page's own copy was the only thing rendering it.
 *
 * ⚠️ "rejected" AND "revoked" ARE NOT SYNONYMS and must never share a message.
 * Rejected: we read the application and said no. Revoked: this account WAS an
 * editor and the access was withdrawn. They come from different columns, and
 * telling somebody the wrong one is the worst sentence this screen can say.
 */
export type ApplicationState =
  | "none"
  | "pending"
  | "approved"
  | "rejected"
  | "revoked";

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
  rejected: "We are not moving forward",
  revoked: "Editor access is off",
};

const BECOME_EDITOR_HEADING_KEYS: Record<
  ApplicationState,
  MessageKey<"workspace">
> = {
  none: "become.heading.none",
  pending: "become.heading.pending",
  approved: "become.heading.approved",
  rejected: "become.heading.rejected",
  revoked: "become.heading.revoked",
};

export function BecomeEditorCard({
  state,
  accountEmail = null,
  maxActiveClaims = 6,
  answers = null,
  reviewNote = null,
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
  /**
   * The reviewer's own sentence, shown to a DECLINED applicant so a decline is
   * something they can act on rather than a closed door with no reason.
   *
   * ⚠️ IT IS NOT TRANSLATED AND CANNOT BE. A human typed it, in English, after
   * this card rendered. The generic fallback beside it IS translated, so a
   * reviewer who left the note empty does not hand an Urdu reader an English
   * paragraph.
   */
  reviewNote?: string | null;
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
                    <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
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
            {/* ⚠️ ONBOARDING, NOT THE MARKETPLACE. `requireEditor` 403s an
                approved editor who has not finished onboarding and
                app/editor/layout.tsx bounces them straight there, so a
                marketplace link was an instruction the product refuses to
                carry out. See "become.approved.cta" in lib/i18n/en/workspace. */}
            <Link
              href="/editor/onboarding"
              className="glass-button-primary inline-flex h-11 w-full items-center justify-center text-body-sm font-semibold"
            >
              {t("become.approved.cta")}
            </Link>
          </div>
        )}

        {state === "rejected" && (
          <div className="space-y-4" data-testid="become-editor-rejected">
            <div className="flex items-start gap-2 text-sm text-themed">
              <Ban size={18} className="mt-0.5 shrink-0 text-themed-dim" />
              {/* The reviewer's note when there is one, in whatever language
                  they wrote it; the translated generic when there is not. */}
              <p>{reviewNote?.trim() || t("become.rejected.body")}</p>
            </div>
            <Link
              href="/dashboard"
              className="glass-button-primary inline-flex h-11 w-full items-center justify-center text-body-sm font-semibold"
            >
              {t("become.backToDashboard")}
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
              <p>{reviewNote?.trim() || t("become.revoked.body")}</p>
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
