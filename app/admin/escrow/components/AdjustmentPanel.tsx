"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * The AUDITED manual adjustment tool (spec §4.4) — the break-glass path that
 * posts a signed ledger entry with a required reason, attributed to the
 * acting admin. Deliberately NOT a bulk tool: one brand, one signed amount,
 * one reason, one explicit two-step confirm per adjustment.
 *
 * Confirm-step UI: clicking "Post adjustment" does NOT call the API. It
 * moves the form into a review state showing exactly what will be posted
 * (brand, signed dollar amount, reason, "this cannot be undone" warning);
 * only the review state's "Confirm & post" button calls the API. "Back" from
 * review returns to editing without discarding the entered values.
 *
 * U6 fast-follow (H12) — the route is now a ROUTER: an amount over the
 * configured cap, or ANY positive credit on a FROZEN account, comes back as
 * 202 (routed to the second-approver proposal queue, not posted) instead of
 * 201 (posted immediately). This panel shows a distinct confirmation for
 * each so an admin never mistakes "submitted for approval" for "done".
 */
import { useState } from "react";
import { useSession } from "next-auth/react";
import { AlertTriangle, Clock } from "lucide-react";
import { readAdminApiResponse, describeAdminApiError } from "@/lib/admin/api-fetch";
import { formatUsd } from "./format";

type Step = "closed" | "editing" | "reviewing";

interface Props {
  brandId: string;
  brandName: string;
  onPosted: () => void;
}

export function AdjustmentPanel({ brandId, brandName, onPosted }: Props) {
  const { data: session } = useSession();
  const actorLabel =
    (session?.user as { email?: string; name?: string } | undefined)?.email ??
    (session?.user as { name?: string } | undefined)?.name ??
    "you";

  const [step, setStep] = useState<Step>("closed");
  const [sign, setSign] = useState<"credit" | "debit">("credit");
  const [dollars, setDollars] = useState("");
  const [reason, setReason] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [lastResult, setLastResult] = useState<"posted" | "routed_to_proposal" | null>(null);

  const reset = () => {
    setStep("closed");
    setSign("credit");
    setDollars("");
    setReason("");
    setValidationError(null);
    setSubmitError(null);
  };

  const parsedAmountCents = (): number | null => {
    const n = Number(dollars);
    if (!Number.isFinite(n) || n <= 0) return null;
    const cents = Math.round(n * 100);
    return sign === "debit" ? -cents : cents;
  };

  const goToReview = () => {
    setValidationError(null);
    const amountCents = parsedAmountCents();
    if (amountCents === null) {
      setValidationError("Enter a positive dollar amount.");
      return;
    }
    if (!reason.trim()) {
      setValidationError("A reason is required. This is an audited entry.");
      return;
    }
    setStep("reviewing");
  };

  const confirmPost = async () => {
    const amountCents = parsedAmountCents();
    if (amountCents === null || !reason.trim()) {
      // Shouldn't happen (goToReview already validated), but never post a
      // malformed request.
      setStep("editing");
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch(`/api/admin/escrow/${brandId}/adjust`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountCents, reason: reason.trim() }),
      });
      const routedToProposal = res.status === 202;
      await readAdminApiResponse(res);
      reset();
      setLastResult(routedToProposal ? "routed_to_proposal" : "posted");
      onPosted();
    } catch (err) {
      setSubmitError(describeAdminApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (step === "closed") {
    return (
      <div className="flex flex-col items-start gap-2">
        {lastResult === "routed_to_proposal" && (
          <p className="flex items-center gap-1.5 rounded-lg bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] px-3 py-2 text-sm text-[var(--color-warning)]">
            <Clock className="h-4 w-4 shrink-0" />
            This adjustment exceeds the direct-post limit (or the account is frozen), submitted
            to the proposal queue below for a second admin&apos;s approval. Nothing was posted
            yet.
          </p>
        )}
        <button
          type="button"
          onClick={() => {
            setLastResult(null);
            setStep("editing");
          }}
          className="rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-semibold text-[var(--color-primary-foreground)]"
        >
          New manual adjustment
        </button>
      </div>
    );
  }

  const amountCents = parsedAmountCents();

  return (
    <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] p-4">
      <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-[var(--color-warning)]">
        <AlertTriangle className="h-4 w-4" />
        Manual escrow adjustment: audited, irreversible
      </div>

      {step === "editing" && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <div className="flex overflow-hidden rounded-lg border border-themed">
              <button
                type="button"
                onClick={() => setSign("credit")}
                className={`px-3 py-1.5 text-sm font-medium ${
                  sign === "credit"
                    ? "bg-[var(--success-fill)] text-[var(--success-fill-label)]"
                    : "text-themed-muted"
                }`}
              >
                Credit (+)
              </button>
              <button
                type="button"
                onClick={() => setSign("debit")}
                className={`px-3 py-1.5 text-sm font-medium ${
                  sign === "debit"
                    ? "bg-[var(--danger-fill)] text-[var(--danger-fill-label)]"
                    : "text-themed-muted"
                }`}
              >
                Debit (−)
              </button>
            </div>
            <div className="flex items-center gap-1">
              <span className="text-sm text-themed-muted">$</span>
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={dollars}
                onChange={(e) => setDollars(e.target.value)}
                placeholder="0.00"
                className="w-32 rounded-lg border border-themed bg-[var(--input-bg)] px-2 py-1.5 text-sm"
              />
            </div>
          </div>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Reason (required), e.g. 'Goodwill credit for ACH deposit delay, ticket #1234'"
            rows={3}
            className="w-full rounded-lg border border-themed bg-[var(--input-bg)] px-3 py-2 text-sm"
          />
          {validationError && (
            <p className="text-sm text-[var(--color-danger)]">{validationError}</p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={goToReview}
              className="rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-semibold text-[var(--color-primary-foreground)]"
            >
              Review adjustment
            </button>
            <button
              type="button"
              onClick={reset}
              className="rounded-lg px-4 py-2 text-sm font-medium text-themed-muted hover:text-themed"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {step === "reviewing" && amountCents !== null && (
        <div className="space-y-3">
          <div className="rounded-lg border border-themed bg-[var(--surface)] p-3 text-sm">
            <p className="text-themed">
              Post a{" "}
              <span
                className={
                  amountCents >= 0
                    ? "font-bold text-[var(--color-success)]"
                    : "font-bold text-[var(--color-danger)]"
                }
              >
                {amountCents >= 0 ? "+" : ""}
                {formatUsd(amountCents)}
              </span>{" "}
              adjustment to <span className="font-semibold">{brandName}</span>&apos;s escrow
              balance.
            </p>
            <p className="mt-2 text-themed-muted">Reason: &ldquo;{reason.trim()}&rdquo;</p>
            <p className="mt-2 text-xs text-themed-dim">
              If this is within the direct-post limit (and, for a credit, the account isn&apos;t
              frozen), it posts immediately as an immutable ledger entry attributed to{" "}
              {actorLabel} (never edited or deleted, only reversed by posting another
              adjustment) and files an ops alert. Otherwise it's submitted to the proposal
              queue for a DIFFERENT admin to approve before anything is posted.
            </p>
          </div>
          {submitError && <p className="text-sm text-[var(--color-danger)]">{submitError}</p>}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={confirmPost}
              className="flex items-center gap-1.5 rounded-lg bg-[var(--danger-fill)] px-4 py-2 text-sm font-semibold text-[var(--danger-fill-label)] disabled:opacity-60"
            >
              {submitting && <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />}
              Confirm &amp; post
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => setStep("editing")}
              className="rounded-lg px-4 py-2 text-sm font-medium text-themed-muted hover:text-themed disabled:opacity-60"
            >
              Back
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
