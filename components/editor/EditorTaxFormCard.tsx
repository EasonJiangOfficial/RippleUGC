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
  const [busy, setBusy] = useState(false);
  const [formType, setFormType] = useState<string | null>(null);

  if (!tax) {
    return (
      <Card className="p-6">
        <p className="text-body-sm text-themed-muted">
          Could not load your tax form status. Refresh to try again.
        </p>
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
        onBanner(`Error: ${data.error ?? "Could not save that answer"}`);
        return;
      }
      await onChanged();
    } catch {
      onBanner("Error: network problem, nothing was saved.");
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
        onBanner(`Error: ${minted.error ?? "Could not start that upload"}`);
        return;
      }

      // Straight to storage, exactly as every other uploader in this app does.
      const put = await fetch(minted.uploadUrl, {
        method: "PUT",
        body: file,
        headers: { "Content-Type": minted.contentType },
      });
      if (!put.ok) {
        onBanner("Error: the upload did not finish. Try again.");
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
        onBanner(`Error: ${done.error ?? "Could not save that form"}`);
        return;
      }
      onBanner(
        "Got it. Your signed form is on file. You can request a withdrawal " +
          "once you are over the minimum.",
      );
      await onChanged();
    } catch {
      onBanner("Error: network problem, nothing was uploaded.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-6 space-y-4">
      <h2 className="text-heading-3 text-themed">Your tax form</h2>

      <p className="text-body-sm text-themed-muted">
        {/* ⚠️ WHY, before WHAT. See the docblock. */}
        Before Ripple can pay you, we have to keep one signed form on file. If
        you are outside the United States that form is a{" "}
        <strong>W-8BEN</strong>, the form that certifies you are{" "}
        <em>not</em> a US person. It is never sent to the IRS; Ripple just keeps
        it. It has to be on file <strong>before</strong> your first payment, not
        after.
      </p>

      {!hasDestination && (
        <p className="surface-secondary border border-themed p-4 text-body-sm text-themed-muted">
          Add your PayPal email above first: the tax question is part of
          setting up where you get paid.
        </p>
      )}

      {/* ── STEP 1: the ONE question ── */}
      <div className="space-y-2">
        <p className="text-body-sm font-medium text-themed">
          Are you a US person? (a US citizen, a US resident, or a US company)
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
          aria-label="Are you a US person?"
          className="inline-flex flex-wrap gap-2"
        >
          {(
            [
              { value: true, label: "US person" },
              { value: false, label: "Non-US person" },
            ] as const
          ).map((opt) => {
            const selected = tax.usPerson === opt.value;
            return (
              <button
                key={opt.label}
                type="button"
                role="radio"
                aria-checked={selected}
                // Re-picking the current answer is a no-op, not a write: it
                // would otherwise re-issue the same answer and churn the form
                // state for nothing.
                disabled={busy || !hasDestination || selected}
                onClick={() => void answer(opt.value)}
                className={`inline-flex h-10 items-center rounded-lg border px-4 text-control transition-colors disabled:cursor-not-allowed ${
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

      {/* ── STEP 2: the blank form, FROM THE IRS ── */}
      {tax.forms.length > 0 && (
        <div className="space-y-2">
          <p className="text-body-sm font-medium text-themed">
            Download the blank form, print it, sign it
          </p>
          <ul className="space-y-2">
            {tax.forms.map((f) => (
              <li
                key={f.formType}
                className="surface-secondary border border-themed p-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={f.blankFormUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-control font-medium text-[var(--color-primary)] underline"
                  >
                    Form {f.label} (PDF, from the IRS)
                  </a>
                  <a
                    href={f.instructionsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-control text-themed-muted underline hover:text-themed transition-colors"
                  >
                    Instructions
                  </a>
                </div>
                <p className="mt-1 text-caption text-themed-muted">{f.who}</p>
              </li>
            ))}
          </ul>
          <p className="text-caption text-themed-muted">
            {/* Honest about what these links are. */}
            These open the IRS&apos;s own website. Ripple does not host or fill
            in tax forms, and cannot give you tax advice. If you are unsure how
            to complete it, the IRS instructions above are the right place to
            look.
          </p>
        </div>
      )}

      {/* ── STEP 3: send it back ── */}
      {tax.usPerson !== null && (
        <div className="space-y-2">
          <p className="text-body-sm font-medium text-themed">
            Upload your signed copy
          </p>
          {tax.allowedFormTypes.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {tax.allowedFormTypes.map((t) => {
                const link = tax.forms.find((f) => f.formType === t);
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setFormType(t)}
                    className={`rounded-lg border px-3 py-1.5 text-control transition-colors ${
                      chosen === t
                        ? "border-[var(--color-primary)] text-[var(--color-primary)]"
                        : "border-themed text-themed-muted hover:text-themed"
                    }`}
                  >
                    I am filing {link?.label ?? t}
                  </button>
                );
              })}
            </div>
          )}
          <input
            type="file"
            aria-label="Upload your signed tax form"
            accept="application/pdf,image/jpeg,image/png,image/heic"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              // Reset so re-picking the same file fires onChange again.
              e.target.value = "";
              if (file) void upload(file);
            }}
            className="block w-full text-body-sm text-themed file:mr-3 file:rounded-lg file:border file:border-themed file:bg-[var(--surface-secondary)] file:px-3 file:py-1.5 file:text-control file:text-themed disabled:cursor-not-allowed disabled:opacity-50"
          />
          <p className="text-caption text-themed-muted">
            A PDF, or a clear photo of the signed page (JPEG, PNG or HEIC).
          </p>
        </div>
      )}

      {busy && (
        <div className="flex items-center gap-2">
          <RippleLoader
            variant="inline"
            hideLabel
            color="current"
            label="Working"
            size={14}
          />
          <span className="text-caption text-themed-muted">Working…</span>
        </div>
      )}

      {/* ── STATUS ── */}
      {tax.onFile ? (
        <div className="surface-secondary border border-themed p-4">
          <p className="text-body-sm font-medium text-themed">
            {tax.filedLabel} on file
            {tax.filedAt ? ` since ${new Date(tax.filedAt).toLocaleDateString()}` : ""}
            .
          </p>
          <p className="mt-1 text-caption text-themed-muted">
            {/* Say why they cannot see it again. */}
            Ripple keeps this form private and does not show it back to you:
            only Ripple staff can open it, and every time one does it is
            recorded. Uploading a new one replaces it.
          </p>
          {tax.filedFormMismatch && (
            <p className="mt-2 text-caption text-[var(--color-warning)]">
              You changed your answer to the US-person question since filing
              this. Please upload the form that matches your new answer. The
              old one stays on file for payments already made.
            </p>
          )}
        </div>
      ) : (
        <p className="text-caption text-themed-muted">
          No form on file yet. You can keep earning, but withdrawals stay
          blocked until it is.
        </p>
      )}
    </Card>
  );
}
