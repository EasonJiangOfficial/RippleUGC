"use client";

/**
 * components/editor/EditorTaxFormCard.tsx — THE TAX CERTIFICATE — one
 * question, one download, one upload.
 *
 * Extracted verbatim from `EditorEarningsView.tsx` (v2/editor-discord-join) so
 * the editor ONBOARDING roadmap (`EditorOnboardingView.tsx`) can embed the
 * SAME control rather than rebuild it — owner: "do not rebuild... the
 * blank-form links, or the upload." No markup or behaviour changed by the
 * move; `EditorEarningsView.tsx` now imports this instead of defining it
 * inline.
 *
 * Owner, 2026-08-09, verbatim: *"can I just send them a form through ripple and
 * they have to fill it out and reupload it into ripple and we're good"*. His
 * editors are in the PHILIPPINES.
 *
 * ═══ ⚠️ THE COPY HAS TO EXPLAIN WHY, BECAUSE THE ANSWER IS COUNTERINTUITIVE ═
 * An editor in Manila being asked for an IRS form will reasonably assume it is
 * a mistake, or that they are being asked to pay US tax. Neither is true: a
 * W-8BEN is the form that says *"I am NOT a US person"*, it is never sent to
 * the IRS, and the payer keeps it. Saying that plainly is the difference
 * between a form that comes back and a support thread.
 *
 * ═══ RIPPLE HOSTS NO BLANK FORM, AND THE LINK SAYS SO ══════════════════════
 * "Download from the IRS" opens `irs.gov`. Handing an editor a Ripple-rendered
 * lookalike would mean they sign something that is not the IRS's document.
 *
 * ⚠️ THE UPLOADED FILE IS NEVER SHOWN BACK. The server returns THAT a form is
 * on file, which one, and when — no key, no link, no preview, not even to the
 * person who uploaded it.
 */
import { useState } from "react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { taxFormLinks } from "@/lib/editor/tax-form-catalog";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { MessageKey, Translator } from "@/lib/i18n/catalogue";

/**
 * As `GET /api/editor/tax-form` serialises it (`EditorTaxFormStatusDto`).
 * Re-declared here rather than imported because a Next route module is not a
 * shared type home. The route annotates its response with the real type, so a
 * shape change fails THERE.
 *
 * ⚠️ NOTE WHAT IS ABSENT: no storage key, no download URL, no filename. The
 * editor is told THAT their form is on file, never handed it back.
 */
export interface EditorTaxFormStatusDto {
  usPerson: boolean | null;
  requiredFormType: string | null;
  allowedFormTypes: string[];
  forms: {
    formType: string;
    label: string;
    blankFormUrl: string;
    instructionsUrl: string;
    aboutUrl: string;
    who: string;
  }[];
  onFile: boolean;
  filedFormType: string | null;
  filedLabel: string | null;
  filedAt: string | null;
  satisfied: boolean;
  filedFormMismatch: boolean;
  maxBytes: number;
}


/**
 * ⚠️ THE SERVER STILL WRITES THIS SENTENCE, AND IT KEEPS WRITING IT. The
 * payload is the authority on which forms are offered and how each is
 * described, so the lookup is keyed by the ENGLISH SENTENCE the shared catalog
 * (lib/editor/tax-form-catalog.ts) actually produces, NOT by `formType`. A
 * sentence that catalog does not produce is rendered exactly as it arrived.
 *
 * ⛔ "US person", "W-9", "W-8BEN" and "W-8BEN-E" name real IRS documents and
 * stay English inside every translation of these sentences.
 */
const TAX_WHO_KEYS: Record<string, MessageKey<"earnings">> = Object.fromEntries(
  (
    [
      ["W9", "tax.who.W9"],
      ["W8BEN", "tax.who.W8BEN"],
      ["W8BENE", "tax.who.W8BENE"],
    ] as const
  ).map(([formType, key]) => [taxFormLinks(formType).who, key]),
);

function whoSentence(
  serverSentence: string,
  t: Translator<"earnings">,
): string {
  const key = TAX_WHO_KEYS[serverSentence];
  return key ? t(key) : serverSentence;
}

export function EditorTaxFormCard({
  tax,
  hasDestination,
  onChanged,
  onBanner,
}: {
  tax: EditorTaxFormStatusDto | null;
  hasDestination: boolean;
  onChanged: () => Promise<void>;
  onBanner: (message: string) => void;
}) {
  const t = useEditorT("earnings");
  const [busy, setBusy] = useState(false);
  const [formType, setFormType] = useState<string | null>(null);

  if (!tax) {
    return (
      <Card className="p-6">
        <p className="text-sm text-themed-muted">{t("tax.loadFailed")}</p>
      </Card>
    );
  }

  const chosen = formType ?? tax.requiredFormType;

  async function answer(usPerson: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/editor/tax-form", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ usPerson }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onBanner(`Error: ${data.error ?? t("tax.error.answerFailed")}`);
        return;
      }
      await onChanged();
    } catch {
      onBanner(`Error: ${t("tax.error.networkSave")}`);
    } finally {
      setBusy(false);
    }
  }

  async function upload(file: File) {
    if (busy) return;
    setBusy(true);
    try {
      const presign = await fetch("/api/editor/tax-form/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          formType: chosen,
          contentType: file.type,
          sizeBytes: file.size,
        }),
      });
      const minted = await presign.json().catch(() => ({}));
      if (!presign.ok) {
        onBanner(`Error: ${minted.error ?? t("tax.error.uploadStartFailed")}`);
        return;
      }

      // Straight to storage, exactly as every other uploader in this app does.
      const put = await fetch(minted.uploadUrl, {
        method: "PUT",
        body: file,
        headers: { "Content-Type": minted.contentType },
      });
      if (!put.ok) {
        onBanner(`Error: ${t("tax.error.uploadFailed")}`);
        return;
      }

      // ⚠️ The confirm carries the opaque uploadId, never a storage key.
      const confirm = await fetch("/api/editor/tax-form", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uploadId: minted.uploadId }),
      });
      const done = await confirm.json().catch(() => ({}));
      if (!confirm.ok) {
        onBanner(`Error: ${done.error ?? t("tax.error.saveFormFailed")}`);
        return;
      }
      onBanner(t("tax.banner.received"));
      await onChanged();
    } catch {
      onBanner(`Error: ${t("tax.error.networkUpload")}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-5 space-y-4">
      {/* ═══ THE HEADER CARRIES THE STATUS (compacted 2026-08-27) ═════════════
          Owner: *"compact the tax form compoentn"*. The "W-8BEN on file since
          …" bordered box at the foot of the card was a whole block of padding
          restating one fact, and the "no form yet" case was a second. Both are
          now the one line beside the title — the first thing read, and the
          answer to the only question an editor opens this card with: am I
          done? ⚠️ "<label> on file" and "withdrawals stay blocked until it is"
          are each still the DIRECT text of a single element, which is what the
          component test matches on. */}
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-lg font-semibold text-themed">{t("tax.title")}</h2>
        {tax.onFile ? (
          <p className="text-xs font-medium text-[var(--color-success)]">
            {/* ⚠️ ONE WHOLE SENTENCE PER OUTCOME, never a stem plus a glued-on
                " since …" tail: the date and the phrase swap places in several
                of the languages this ships to. */}
            {tax.filedAt
              ? t("tax.status.onFileSince", {
                  label: tax.filedLabel ?? "",
                  date: new Date(tax.filedAt).toLocaleDateString(),
                })
              : t("tax.status.onFile", { label: tax.filedLabel ?? "" })}
          </p>
        ) : (
          <p className="text-xs text-themed-dim">{t("tax.status.none")}</p>
        )}
      </div>

      {tax.filedFormMismatch && (
        <p className="text-xs text-[var(--color-warning)]">
          {t("tax.status.mismatch")}
        </p>
      )}

      <p className="text-sm text-themed-muted">
        {/* ⚠️ WHY, before WHAT. See the docblock. Every load-bearing clause is
            still here and still in ONE element: the form is required BEFORE
            the first payment, outside the US it is a W-8BEN, it certifies you
            are NOT a US person, and it never reaches the IRS. */}
        {/* ⛔ ONE STRING, NOT A SANDWICH OF <strong> AROUND FRAGMENTS. The
            emphasis went when the copy moved to the catalogue: a translator
            cannot be asked to keep three English fragments in English order. */}
        {t("tax.why")}
      </p>

      {!hasDestination && (
        <p className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-3 text-sm text-themed-muted">
          {t("tax.needDestination")}
        </p>
      )}

      {/* ── STEP 1: the ONE question, on ONE line with its answer ── */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-sm font-medium text-themed">
          {t("tax.usPerson.question")}{" "}
          <span className="font-normal text-themed-muted">
            {t("tax.usPerson.hint")}
          </span>
        </p>
        {/* ONE selector, in every state. It used to render two DIFFERENT UIs:
            two buttons while unanswered, then a read-only pill plus an
            "Update answer" button once answered. Owner: "This button is
            confusing. Just have a selector: yes U.S. person or non-U.S.
            person."

            The old answered-state made you click "Update answer" to reveal
            the very choices that had just been on screen — an extra step that
            showed nothing new — and the pill LOOKED like a disabled button
            next to a live one, so the current answer read as the thing you
            could not pick. A segmented control says the same thing in one
            control: both options always visible, the current one marked. */}
        <div
          role="radiogroup"
          aria-label={t("tax.usPerson.question")}
          className="inline-flex flex-wrap gap-2"
        >
          {(
            [
              { value: true, label: t("tax.usPerson.yes") },
              { value: false, label: t("tax.usPerson.no") },
            ] as const
          ).map((opt) => {
            const selected = tax.usPerson === opt.value;
            return (
              <button
                key={String(opt.value)}
                type="button"
                role="radio"
                aria-checked={selected}
                // Re-picking the current answer is a no-op, not a write: it
                // would otherwise re-issue the same answer and churn the form
                // state for nothing.
                disabled={busy || !hasDestination || selected}
                onClick={() => void answer(opt.value)}
                className={`inline-flex h-10 items-center rounded-lg border px-4 text-sm font-medium transition-colors disabled:cursor-not-allowed ${
                  selected
                    ? // Selected stays FULLY opaque even though it is disabled —
                      // the generic disabled:opacity-50 would fade the chosen
                      // answer and re-create the "which one is live?" confusion.
                      "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-themed"
                    : "border-themed text-themed hover:bg-[var(--surface-secondary)] disabled:opacity-50"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* ═══ STEPS 2 AND 3, SIDE BY SIDE ═════════════════════════════════════
          Get the form, then send it back — two short columns instead of two
          tall stacked blocks, which is most of the height this card used to
          spend. ⛔ `flex-1` on each column, NOT a 2-column grid: when only one
          of the two is showing (an editor who has not answered the residency
          question sees neither the links nor the upload), a fixed grid would
          leave the empty half that the 2026-08-27 gap report was about. A lone
          flex child takes the whole width instead. `flex-wrap` + a min width
          stacks them below ~34rem, so this is also the mobile layout. */}
      {(tax.forms.length > 0 || tax.usPerson !== null) && (
        <div className="flex flex-wrap gap-x-6 gap-y-4">
          {/* ── STEP 2: the blank form, FROM THE IRS ── */}
          {tax.forms.length > 0 && (
            <div className="min-w-[16rem] flex-1 space-y-2">
              <p className="text-sm font-medium text-themed">
                {t("tax.step1.title")}
              </p>
              {/* The per-form bordered box went; the link, its instructions and
                  who it is for are one line each. The BOX was the padding —
                  every fact it held is still here. */}
              <ul className="space-y-1.5">
                {tax.forms.map((f) => (
                  <li key={f.formType}>
                    <a
                      href={f.blankFormUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sm font-medium text-[var(--color-primary)] underline"
                    >
                      {t("tax.form.blankLink", { label: f.label })}
                    </a>{" "}
                    <a
                      href={f.instructionsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-themed-muted underline"
                    >
                      {t("tax.form.instructions")}
                    </a>
                    <span className="block text-xs text-themed-dim">
                      {whoSentence(f.who, t)}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-themed-dim">
                {/* Honest about what these links are. */}
                {t("tax.form.irsNote")}
              </p>
            </div>
          )}

          {/* ── STEP 3: send it back ── */}
          {tax.usPerson !== null && (
            <div className="min-w-[16rem] flex-1 space-y-2">
              <p className="text-sm font-medium text-themed">
                {t("tax.step2.title")}
              </p>
              {tax.allowedFormTypes.length > 1 && (
                <div className="flex flex-wrap gap-2">
                  {/* ⚠️ `formTypeCode`, not `t` — `t` is the translator now. */}
                  {tax.allowedFormTypes.map((formTypeCode) => {
                    const link = tax.forms.find(
                      (f) => f.formType === formTypeCode,
                    );
                    return (
                      <button
                        key={formTypeCode}
                        type="button"
                        onClick={() => setFormType(formTypeCode)}
                        className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                          chosen === formTypeCode
                            ? "border-[var(--color-primary)] text-[var(--color-primary)]"
                            : "border-themed text-themed-muted hover:text-themed"
                        }`}
                      >
                        {t("tax.form.filing", {
                          label: link?.label ?? formTypeCode,
                        })}
                      </button>
                    );
                  })}
                </div>
              )}
              <input
                type="file"
                aria-label={t("tax.upload.label")}
                accept="application/pdf,image/jpeg,image/png,image/heic"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  // Reset so re-picking the same file fires onChange again.
                  e.target.value = "";
                  if (file) void upload(file);
                }}
                className="block w-full text-sm text-themed file:me-3 file:rounded-lg file:border file:border-themed file:bg-[var(--surface-secondary)] file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-themed disabled:cursor-not-allowed disabled:opacity-50"
              />
              <p className="text-xs text-themed-dim">
                {/* ⚠️ THE ACCEPTED FORMATS AND THE PRIVACY RULE, in the one
                    place both are acted on. The privacy sentence used to sit in
                    the bordered status box at the foot of the card; that box is
                    gone, and this is where "uploading a new one replaces it"
                    actually applies — beside the control that does the
                    replacing. The clause "does not show it back to you" is
                    unchanged, and is still the direct text of one element. */}
                {t("tax.upload.note")}
              </p>
            </div>
          )}
        </div>
      )}

      {busy && (
        <div className="flex items-center gap-2">
          <RippleLoader
            variant="inline"
            hideLabel
            color="current"
            label={t("tax.working")}
            size={14}
          />
          <span className="text-xs text-themed-dim">
            {t("tax.workingEllipsis")}
          </span>
        </div>
      )}
    </Card>
  );
}
