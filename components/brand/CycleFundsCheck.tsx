"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * CycleFundsCheck — pre-cycle funds check shown inside the "Close Pay Cycle &
 * Pay" confirm modal. On mount it refreshes the brand's connected-bank balance
 * (Stripe Financial Connections) and compares it to the cycle total, rendering
 * a coverage meter + an advisory warning when the balance looks short.
 *
 * ADVISORY ONLY — it never blocks the close. The balance is a snapshot (can be
 * up to ~24h stale) and does not guarantee the ACH debit clears. When Financial
 * Connections balances are off, the bank isn't connected, or the fetch fails,
 * it renders nothing (the close flow is unaffected).
 */

import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import {
  Landmark,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,

} from "lucide-react";
import { formatDistanceToNow } from "date-fns";

interface BalanceResponse {
  balanceCents: number | null;
  balanceCurrency: string | null;
  balanceAsOf: string | null;
  balanceFetchedAt: string | null;
  available: boolean;
}

interface CycleFundsCheckProps {
  /**
   * The TRUE amount to be ACH-debited, in dollars — Codex G14: the fee-inclusive
   * `fundingPreview.totalDebitCents / 100` (creator comp + payout/cross-border/FX/ACH
   * fees), NOT `totalOwed` (creator comp only). Rendered only on the CONNECT route.
   */
  cycleTotalDollars: number;
}

type State =
  | { kind: "loading" }
  | { kind: "hidden" }
  | {
      kind: "ready";
      balanceDollars: number;
      currency: string;
      asOf: Date | null;
    };

function money(dollars: number, currency: string): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(dollars);
}

export function CycleFundsCheck({ cycleTotalDollars }: CycleFundsCheckProps) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/stripe/connect/funding-source/balance", {
        method: "POST",
      });
      if (!res.ok) {
        setState({ kind: "hidden" });
        return;
      }
      const data = (await res.json()) as BalanceResponse;
      if (!data.available || data.balanceCents === null) {
        setState({ kind: "hidden" });
        return;
      }
      setState({
        kind: "ready",
        balanceDollars: data.balanceCents / 100,
        currency: data.balanceCurrency?.toUpperCase() ?? "USD",
        asOf: data.balanceAsOf ? new Date(data.balanceAsOf) : null,
      });
    } catch {
      // Advisory only — never block the close on a balance error.
      setState({ kind: "hidden" });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load, refreshing]);

  if (state.kind === "hidden") return null;

  if (state.kind === "loading") {
    return (
      <div className="flex items-center gap-2.5 border border-[var(--hairline)] px-4 py-3.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
        Checking bank balance…
      </div>
    );
  }

  const { balanceDollars, currency, asOf } = state;
  const covers = balanceDollars >= cycleTotalDollars;
  const ratio =
    cycleTotalDollars > 0 ? balanceDollars / cycleTotalDollars : Infinity;
  // 3-tier verdict — a razor-thin margin shouldn't read "comfortably covered".
  const tier: "comfortable" | "tight" | "short" = !covers
    ? "short"
    : ratio >= 1.15
      ? "comfortable"
      : "tight";
  const fillPct = Math.max(0, Math.min(1, ratio)) * 100;

  // V2.1: the verdict is carried by the FRAME and the typographic status line,
  // not a coloured wash — depth is structural here as everywhere.
  const accent = covers
    ? {
        ring: "border-[color-mix(in_srgb,var(--color-success)_30%,transparent)]",
        wash: "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)]",
        text: "text-[var(--color-success)]",
        bar: "bg-[var(--color-success)]",
        Icon: CheckCircle2,
      }
    : {
        ring: "border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)]",
        wash: "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)]",
        text: "text-[var(--color-warning)]",
        bar: "bg-[var(--color-warning)]",
        Icon: AlertTriangle,
      };

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      className={`border ${accent.ring} bg-[var(--surface-secondary)] p-4`}
    >
      {/* Eyebrow + refresh */}
      <div className="flex items-center justify-between gap-3">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
          <Landmark className="h-3 w-3" />
          Funds check
        </span>
        <button
          type="button"
          onClick={refresh}
          disabled={refreshing}
          className="inline-flex items-center gap-1 text-body-sm text-themed-muted transition-colors duration-state ease-state hover:text-themed disabled:opacity-50"
        >
          {refreshing ? (
            <RippleLoader variant="inline" hideLabel color="current" label="Refreshing" size={12} />
          ) : (
            <RefreshCw className="h-3 w-3" />
          )}
          Refresh
        </button>
      </div>

      {/* Hero: balance figure + verdict. Big number / small everything-else is
          the whole hierarchy. The verdict word is emphasised typographically
          (Inter micro-caps in the status colour) — the old display-italic serif
          voice is on the V2 kill list. */}
      <div className="mt-2.5 flex items-end justify-between gap-3">
        <div>
          <div className="text-[32px] font-semibold leading-none tracking-tight tabular-nums text-themed">
            {money(balanceDollars, currency)}
          </div>
          <div className="mt-1.5 text-micro text-themed-muted">
            available
            {asOf
              ? ` · as of ${formatDistanceToNow(asOf, { addSuffix: true })}`
              : ""}
          </div>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 text-body-sm ${accent.text}`}
        >
          <accent.Icon className="h-4 w-4 shrink-0" />
          <span>
            {tier === "comfortable" && (
              <>
                comfortably{" "}
                <span className="text-[11px] font-semibold uppercase tracking-[0.14em]">covered</span>
              </>
            )}
            {tier === "tight" && (
              <>
                just <span className="text-[11px] font-semibold uppercase tracking-[0.14em]">covers</span>{" "}
                it
              </>
            )}
            {tier === "short" && (
              <>
                <span className="text-[11px] font-semibold uppercase tracking-[0.14em]">short</span> of
                total
              </>
            )}
          </span>
        </span>
      </div>

      {/* Coverage meter — fill = balance / cycle total, capped at 100%. The one
          distinctive element: reads as "how far the bank covers what's owed." */}
      {/* The track was `bg-themed-muted/15` — `bg-themed-muted` is not a class
          this codebase defines (only the `text-themed-*` colour utilities
          exist), so the track rendered fully transparent and the meter had no
          groove to read against. It is a real token now. Radius 0: a bar is not
          a circle. */}
      <div className="mt-3.5 h-2 overflow-hidden bg-[var(--surface-hover)]">
        <motion.div
          initial={{ width: 0 }}
          animate={{ width: `${fillPct}%` }}
          transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
          className={`h-full ${accent.bar}`}
        />
      </div>
      <div className="mt-1.5 flex items-center justify-between text-micro tabular-nums text-themed-muted">
        <span>{Math.round(fillPct)}% of cycle</span>
        <span>cycle pays {money(cycleTotalDollars, currency)}</span>
      </div>

      {!covers && (
        <p className={`mt-3 text-body-sm leading-relaxed ${accent.text}`}>
          This balance looks short of the cycle total. If the account is
          underfunded when the ACH debit runs, it can be returned for
          insufficient funds and delay creator payouts.
        </p>
      )}
    </motion.div>
  );
}
