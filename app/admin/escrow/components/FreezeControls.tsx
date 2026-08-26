"use client";

/**
 * U6 fast-follow (H12) — freeze/unfreeze button pair for the drill-in page.
 *
 * Freezing is single-admin, immediate (POST .../freeze). Unfreezing an
 * account with outstanding brand debt is NOT — the server routes it to the
 * proposal queue instead (202) and this component surfaces that instead of
 * pretending the account unfroze.
 */
import { useState } from "react";
import { Snowflake, PlayCircle } from "lucide-react";
import { readAdminApiResponse, describeAdminApiError } from "@/lib/admin/api-fetch";
import { formatUsd } from "./format";

interface Props {
  brandId: string;
  status: "ACTIVE" | "FROZEN";
  outstandingDebtCents: number;
  onChanged: () => void;
}

export function FreezeControls({ brandId, status, outstandingDebtCents, onChanged }: Props) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [routedMessage, setRoutedMessage] = useState<string | null>(null);

  const isFrozen = status === "FROZEN";
  const endpoint = isFrozen ? "unfreeze" : "freeze";

  const submit = async () => {
    if (!reason.trim()) {
      setError("A reason is required.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/escrow/${brandId}/${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      const body = await readAdminApiResponse<{ routedToProposal?: boolean }>(res);
      setOpen(false);
      setReason("");
      setRoutedMessage(
        body?.routedToProposal
          ? "This account has outstanding debt. Unfreezing needs a second admin's approval. Submitted to the proposal queue below."
          : null,
      );
      onChanged();
    } catch (err) {
      setError(describeAdminApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) {
    return (
      <div className="flex flex-col items-end gap-1">
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            setRoutedMessage(null);
          }}
          className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium ${
            isFrozen
              ? "border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] text-[var(--color-success)]"
              : "border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] text-[var(--color-danger)]"
          }`}
        >
          {isFrozen ? <PlayCircle className="h-4 w-4" /> : <Snowflake className="h-4 w-4" />}
          {isFrozen ? "Unfreeze" : "Freeze"}
        </button>
        {routedMessage && (
          <p className="max-w-[16rem] text-right text-xs text-[var(--color-warning)]">
            {routedMessage}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="w-72 rounded-xl border border-themed bg-[var(--surface)] p-3">
      <p className="mb-2 text-sm font-semibold text-themed">
        {isFrozen ? "Unfreeze this account?" : "Freeze this account?"}
      </p>
      {isFrozen && outstandingDebtCents > 0 && (
        <p className="mb-2 rounded-lg bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] p-2 text-xs text-[var(--color-warning)]">
          This account has {formatUsd(outstandingDebtCents)} of outstanding brand debt —
          unfreezing will be routed to a second admin for approval instead of applied
          immediately.
        </p>
      )}
      <textarea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Reason (required)"
        rows={2}
        className="w-full rounded-lg border border-themed bg-[var(--input-bg)] px-2 py-1.5 text-sm"
      />
      {error && <p className="mt-1 text-xs text-[var(--color-danger)]">{error}</p>}
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          disabled={submitting}
          onClick={submit}
          className={`rounded-lg px-3 py-1.5 text-sm font-semibold disabled:opacity-60 ${
            isFrozen
              ? "bg-[var(--success-fill)] text-[var(--success-fill-label)]"
              : "bg-[var(--danger-fill)] text-[var(--danger-fill-label)]"
          }`}
        >
          {isFrozen ? "Confirm unfreeze" : "Confirm freeze"}
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={() => {
            setOpen(false);
            setReason("");
            setError(null);
          }}
          className="rounded-lg px-3 py-1.5 text-sm font-medium text-themed-muted hover:text-themed disabled:opacity-60"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
