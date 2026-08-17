"use client";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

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
import { Landmark } from "lucide-react";
import {
  DEFAULT_PAYOUT_COUNTRY,
  SUPPORTED_PAYOUT_COUNTRY_OPTIONS,
} from "@/lib/stripe/supported-countries";

interface PayoutStatus {
  status: string;
  /** null = no account yet (offer the country selector); else the immutable
   * account country (ISO alpha-2). */
  country: string | null;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  requirementsPastDue?: string[];
}

export function CreatorPayoutPrompt() {
  // null = probing; "off" = flag off / not a creator; else the account status.
  const [state, setState] = useState<PayoutStatus | null | "off">(null);
  const [connecting, setConnecting] = useState(false);
  // Country chosen before first account creation; immutable once an account
  // exists (state.country !== null).
  const [selectedCountry, setSelectedCountry] =
    useState<string>(DEFAULT_PAYOUT_COUNTRY);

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
    if (state === null || state === "off") return;
    setConnecting(true);
    try {
      // Send the chosen country ONLY on first creation (no account row yet). Once
      // an account exists its country is fixed — send no body so the server reuses
      // it instead of raising a spurious immutability 409.
      const isFirstCreation = state.country == null;
      const res = await fetch("/api/creator/payout-account/onboarding", {
        method: "POST",
        ...(isFirstCreation
          ? {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ country: selectedCountry }),
            }
          : {}),
      });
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
    <div className="mb-5 flex flex-col gap-3 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_5%,transparent)] p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-3">
        <Landmark className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-warning)]" />
        <div>
          <p className="text-sm font-medium text-themed">
            {started ? "Finish connecting your bank to get paid" : "Connect your bank to get paid"}
          </p>
          <p className="mt-0.5 text-xs text-themed-muted">
            {state.country === null
              ? "This campaign pays out through Stripe. Pick the country where you live (or where your business is legally registered) — not necessarily your bank's country — then connect. You're paid in USD, and this country can't be changed after setup."
              : "This sponsored campaign pays out through Stripe. Continue to receive your earnings."}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {/* Country selector — only before the account exists; immutable after. */}
        {state.country === null && (
          <Select value={selectedCountry || "__empty__"} onValueChange={(v) => setSelectedCountry(v)} disabled={connecting}>
            <SelectTrigger className="glass-input rounded-lg px-3 py-2 text-sm disabled:opacity-60" aria-label="Country where you live or your business is registered">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>

            {SUPPORTED_PAYOUT_COUNTRY_OPTIONS.map((o) => (
              <SelectItem key={o.code} value={o.code}>
                {o.name}
              </SelectItem>
            ))}
                      </SelectContent>
          </Select>
        )}
        <button
          onClick={() => void connect()}
          disabled={connecting}
          className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-[var(--color-primary-foreground)] transition hover:opacity-90 disabled:opacity-60"
        >
          {connecting && <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />}
          {started ? "Continue setup" : "Connect bank"}
        </button>
      </div>
    </div>
  );
}
