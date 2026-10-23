"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button";

/** Dispatch/queue acknowledgement is distinct from provider-confirmed payment. */
export function PayCycleDispatchNotice({ cycleId, pending, canRetry, onRefresh }: {
  cycleId: string;
  pending: boolean;
  canRetry: boolean;
  onRefresh: () => Promise<boolean>;
}) {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!pending && !canRetry) return null;

  async function retry() {
    if (inFlight.current || queued || unknown) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    let definitiveRefusal = false;
    try {
      const response = await fetch(`/api/brand/pay-cycles/${encodeURIComponent(cycleId)}/retry-wise-batch`, { method: "POST" });
      definitiveRefusal = response.status >= 400 && response.status < 500;
      const body = await response.json().catch(() => null);
      if (!response.ok || body?.ok !== true || body?.payCycleId !== cycleId || typeof body?.jobId !== "string") {
        throw new Error(typeof body?.error === "string" ? body.error : "Could not confirm the Wise retry. Refresh the cycle before trying again.");
      }
      setQueued(true);
      void onRefresh();
    } catch (cause) {
      if (!definitiveRefusal) setUnknown(true);
      setError(cause instanceof Error ? cause.message : "Could not retry Wise payouts.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function refreshUnknown() {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true);
    try {
      if (await onRefresh()) { setUnknown(false); setError(null); }
    } finally { inFlight.current = false; setBusy(false); }
  }

  return <div className="flex flex-col sm:flex-row items-start justify-between gap-3 border-t border-themed px-5 py-3" aria-live="polite">
    <div className="min-w-0 flex-1 text-sm text-themed-muted">
      <p className="font-semibold text-themed">{unknown ? "Wise retry status unknown" : queued ? "Wise retry queued" : pending ? "Payout dispatch pending" : "Wise payouts remain unpaid"}</p>
      <p className="mt-1">{unknown ? "Refresh payout statuses before trying again. A missing response does not confirm whether the retry was queued." : queued
        ? "The cycle remains closed. Payments are not confirmed yet; check each creator’s payout status."
        : pending ? "The cycle is closed. Payout dispatch has not completed; payment is not confirmed yet."
        : "The cycle is closed. Retry its unsent Wise payouts, then check each creator’s payout status."}</p>
      {error && <p className="mt-2 text-[var(--color-danger)]" role="alert">{error}</p>}
    </div>
    {unknown && <Button size="sm" variant="secondary" isLoading={busy} onClick={refreshUnknown}>Refresh payout status</Button>}
    {canRetry && !queued && !unknown && <Button size="sm" variant="secondary" isLoading={busy} onClick={retry}>Retry Wise payouts</Button>}
  </div>;
}
