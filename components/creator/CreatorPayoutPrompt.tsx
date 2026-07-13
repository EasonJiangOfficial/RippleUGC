"use client";

/**
 * Creator-facing "connect your bank to get paid" prompt for a sponsored brand
 * campaign. Wires the EXISTING Stripe Connect payout-account flow.
 *
 * Gated EXACTLY like BrandFundingSection: it probes GET /api/creator/payout-account,
 * which 404s when STRIPE_CONNECT_ENABLED is off — so while the flag is off (today)
 * this renders NOTHING and moves no money. It only appears once the owner flips
 * the Connect flag. When the account already has payouts enabled, it renders
 * nothing (no action needed). Onboarding POSTs to .../onboarding and redirects to
 * the returned Stripe Express link.
 */
import { useEffect, useState } from "react";
import { Landmark, Loader2 } from "lucide-react";

interface PayoutStatus {
  status: string;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  requirementsPastDue?: string[];
}

export function CreatorPayoutPrompt() {
  // null = probing; "off" = flag off / not a creator; else the account status.
  const [state, setState] = useState<PayoutStatus | null | "off">(null);
  const [connecting, setConnecting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/creator/payout-account");
        if (cancelled) return;
        if (!res.ok) {
          setState("off"); // 404 = Connect flag off (or 401/403) → render nothing
          return;
        }
        setState((await res.json()) as PayoutStatus);
      } catch {
        if (!cancelled) setState("off");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Probing, flag off, or payouts already active → nothing to prompt.
  if (state === null || state === "off" || state.payoutsEnabled) return null;

  async function connect() {
    setConnecting(true);
    try {
      const res = await fetch("/api/creator/payout-account/onboarding", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.url) {
        window.location.href = data.url as string;
        return;
      }
      throw new Error(data.error ?? "failed");
    } catch {
      alert("Couldn't start bank connection. Please try again.");
      setConnecting(false);
    }
  }

  const started = state.detailsSubmitted;

  return (
    <div className="mb-5 flex flex-col gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-3">
        <Landmark className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
        <div>
          <p className="text-sm font-medium text-themed">
            {started ? "Finish connecting your bank to get paid" : "Connect your bank to get paid"}
          </p>
          <p className="mt-0.5 text-xs text-themed-muted">
            This sponsored campaign pays out through Stripe. Connect a bank account to receive your earnings.
          </p>
        </div>
      </div>
      <button
        onClick={() => void connect()}
        disabled={connecting}
        className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-[var(--color-primary-foreground)] transition hover:opacity-90 disabled:opacity-60"
      >
        {connecting && <Loader2 className="h-4 w-4 animate-spin" />}
        {started ? "Continue setup" : "Connect bank"}
      </button>
    </div>
  );
}
