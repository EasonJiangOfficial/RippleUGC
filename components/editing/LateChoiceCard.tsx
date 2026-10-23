"use client";

/**
 * THE CREATOR'S LATE CHOICE — two buttons against the existing POST route.
 *
 * Route, domain logic and copy already existed. Nothing rendered them.
 * This is the one card both creator surfaces mount so the wording cannot
 * drift: planner row slideout and /auto-edit queue.
 */
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import {
  LATE_CHOICE_COPY,
  lateChoiceIgnoredNote,
} from "@/lib/editor/creator-request-state-meta";

export function LateChoiceCard({
  requestId,
  deliveryDeadlineAt,
  disabled = false,
  onDone,
}: {
  requestId: string;
  deliveryDeadlineAt: string | Date | null;
  disabled?: boolean;
  onDone?: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function choose(action: "repool" | "refund") {
    if (busy || disabled) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/editing/requests/${requestId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const body = await safeJson<{
        error?: string;
        refundedCredits?: number;
      }>(res);
      if (!res.ok) {
        toast.error(body?.error ?? "Couldn't update that request.");
        return;
      }
      if (action === "refund") {
        toast.success(
          body?.refundedCredits
            ? `Request cancelled. ${body.refundedCredits} credits went back to your balance.`
            : "Request cancelled.",
        );
      } else {
        toast.success("Sent back to the editor pool. Your credits stay on it.");
      }
      onDone?.();
    } catch {
      toast.error("Couldn't update that request.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="mt-3 border border-themed p-3"
      data-testid="late-choice-card"
    >
      <p className="text-body-sm font-medium text-themed">{LATE_CHOICE_COPY.heading}</p>
      <p className="mt-1 text-body-sm text-themed-muted">{LATE_CHOICE_COPY.note}</p>
      <p className="mt-1 text-caption text-themed-dim">
        {lateChoiceIgnoredNote(deliveryDeadlineAt)}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          disabled={busy || disabled}
          onClick={() => void choose("repool")}
          data-testid="late-choice-repool"
        >
          {LATE_CHOICE_COPY.repool.label}
        </Button>
        <Button
          size="sm"
          disabled={busy || disabled}
          onClick={() => void choose("refund")}
          data-testid="late-choice-refund"
        >
          {LATE_CHOICE_COPY.refund.label}
        </Button>
      </div>
      <p className="mt-2 text-caption text-themed-dim">{LATE_CHOICE_COPY.repool.note}</p>
      <p className="text-caption text-themed-dim">{LATE_CHOICE_COPY.refund.note}</p>
    </div>
  );
}
