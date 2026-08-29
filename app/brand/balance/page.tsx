"use client";

/**
 * Brand Balance page (Escrow epic U5, spec §4.2). Fund-first escrow: the
 * brand's Ripple-held balance that funds pay-cycle closes instead of a
 * per-cycle ACH debit at close.
 *
 * Gated end-to-end: GET /api/brand/escrow 404s for a brand that isn't
 * escrow-enabled (server-side `resolveEffectivePayoutGate` + `escrowEnabled`,
 * spec §4.1). This page treats that 404 as "nothing new to see" and bounces
 * back to the existing Creator Payments page rather than rendering any
 * escrow surface — no flash of tri-bucket UI before the gate check resolves.
 *
 * Route contracts this page builds against (U2's deposit API hadn't landed
 * at build time — see components/brand/EscrowTypes.ts for the full contract
 * this unit assumes). GET /api/brand/escrow and GET /api/brand/escrow/ledger
 * are now real on feat/escrow-deposits (U2's gap-fill); this branch still
 * builds against the contract below pending integration:
 *   GET  /api/brand/escrow                      -> EscrowSummary
 *   GET  /api/brand/escrow/ledger?cursor=        -> EscrowLedgerPage
 *   POST /api/brand/escrow/deposit/preview       -> EscrowDepositPreview
 *   POST /api/brand/escrow/deposit                -> { deposit, clientSecret }
 *                                                    REQUIRES idempotencyKey
 *                                                    (string, >=8 chars) in
 *                                                    the request body — see
 *                                                    EscrowAddFundsModal's
 *                                                    file header for the
 *                                                    client-side key lifecycle.
 *   PUT  /api/brand/escrow/auto-topup             -> EscrowAutoTopupConfig
 *                                                    ⚠️ NEVER BUILT — see
 *                                                    AUTO_TOPUP_BUILT below.
 *
 * "Retry close" on the HELD banner reuses the EXISTING, already-shipped
 * POST /api/brand/pay-cycles/[id]/close endpoint (idempotent retry per spec
 * §3.3) — not a new escrow route.
 */

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { EscrowBalanceHeader } from "@/components/brand/EscrowBalanceHeader";
import { EscrowHeldBanner } from "@/components/brand/EscrowHeldBanner";
import { EscrowLedgerTable } from "@/components/brand/EscrowLedgerTable";
import { EscrowAddFundsModal } from "@/components/brand/EscrowAddFundsModal";
import { EscrowAutoTopupCard } from "@/components/brand/EscrowAutoTopupCard";
import {
  type EscrowAutoTopupConfig,
  type EscrowDepositMethod,
  type EscrowDepositPreview,
  type EscrowLedgerEntryRow,
  type EscrowSummary,
} from "@/components/brand/EscrowTypes";

type PageState = "checking-gate" | "not-enabled" | "ready" | "error";

/**
 * Auto top-up is NOT BUILT, so its card is not rendered. Do not flip this to
 * true until ALL THREE of these exist:
 *
 *   1. `PUT /api/brand/escrow/auto-topup` — there is no such route (only
 *      /api/brand/escrow, /deposit and /ledger), so `handleSaveAutoTopup`
 *      below 404s.
 *   2. Somewhere to persist it — the Prisma schema has no auto-top-up columns
 *      (threshold / target / enabled) on the escrow account.
 *   3. Something that actually refills the balance from a saved ACH source
 *      when it drops below the threshold. Nothing does.
 *
 * Worse than the 404: turning the switch ON called nothing at all (the card
 * only saves on OFF and on an explicit Save), so a brand saw no error and
 * believed auto top-up was armed while their balance could still run dry
 * mid-pay-cycle. A switch that lies is worse than no switch.
 */
const AUTO_TOPUP_BUILT = false;

export default function BrandBalancePage() {
  const router = useRouter();
  const toast = useToast();

  const [pageState, setPageState] = useState<PageState>("checking-gate");
  const [summary, setSummary] = useState<EscrowSummary | null>(null);

  const [entries, setEntries] = useState<EscrowLedgerEntryRow[]>([]);
  const [ledgerCursor, setLedgerCursor] = useState<string | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(true);
  const [ledgerLoadingMore, setLedgerLoadingMore] = useState(false);

  const [autoTopup, setAutoTopup] = useState<EscrowAutoTopupConfig>({
    enabled: false,
    thresholdCents: null,
    topUpToCents: null,
  });

  const [addFundsOpen, setAddFundsOpen] = useState(false);
  const [retryingCycleId, setRetryingCycleId] = useState<string | null>(null);

  const fetchSummary = useCallback(async (): Promise<EscrowSummary | null> => {
    const res = await fetch("/api/brand/escrow");
    if (res.status === 404 || res.status === 403) return null;
    if (!res.ok) throw new Error("Failed to load balance");
    const body = await safeJson<EscrowSummary>(res);
    if (!body) throw new Error("Balance response was empty");
    return body;
  }, []);

  const fetchLedger = useCallback(
    async (cursor: string | null): Promise<{ entries: EscrowLedgerEntryRow[]; nextCursor: string | null }> => {
      const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const res = await fetch(`/api/brand/escrow/ledger${qs}`);
      if (!res.ok) throw new Error("Failed to load ledger");
      const body = await safeJson<{ entries: EscrowLedgerEntryRow[]; nextCursor: string | null }>(res);
      return body ?? { entries: [], nextCursor: null };
    },
    [],
  );

  // Gate check + initial load. Only renders the tri-bucket UI once we KNOW
  // this brand is escrow-enabled — a 404 bounces to the existing payments
  // page instead of flashing any escrow content.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const result = await fetchSummary();
        if (cancelled) return;
        if (result === null) {
          setPageState("not-enabled");
          router.replace("/brand/payments");
          return;
        }
        setSummary(result);
        setPageState("ready");
      } catch {
        if (!cancelled) setPageState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchSummary, router]);

  useEffect(() => {
    if (pageState !== "ready") return;
    let cancelled = false;
    setLedgerLoading(true);
    (async () => {
      try {
        const page = await fetchLedger(null);
        if (cancelled) return;
        setEntries(page.entries);
        setLedgerCursor(page.nextCursor);
      } catch {
        if (!cancelled) toast.error("Failed to load ledger history");
      } finally {
        if (!cancelled) setLedgerLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pageState, fetchLedger, toast]);

  const handleLoadMore = async () => {
    if (!ledgerCursor) return;
    setLedgerLoadingMore(true);
    try {
      const page = await fetchLedger(ledgerCursor);
      setEntries((prev) => [...prev, ...page.entries]);
      setLedgerCursor(page.nextCursor);
    } catch {
      toast.error("Failed to load more history");
    } finally {
      setLedgerLoadingMore(false);
    }
  };

  const refreshBalance = useCallback(async () => {
    try {
      const result = await fetchSummary();
      if (result) setSummary(result);
    } catch {
      /* keep the last-known summary on a transient refresh failure */
    }
  }, [fetchSummary]);

  const handleFetchPreview = async (
    method: EscrowDepositMethod,
    amountCents: number,
  ): Promise<EscrowDepositPreview | null> => {
    try {
      const res = await fetch("/api/brand/escrow/deposit/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method, amountCents }),
      });
      if (!res.ok) return null;
      return await safeJson<EscrowDepositPreview>(res);
    } catch {
      return null;
    }
  };

  const handleConfirmDeposit = async (
    method: EscrowDepositMethod,
    amountCents: number,
    idempotencyKey: string,
  ): Promise<boolean> => {
    try {
      const res = await fetch("/api/brand/escrow/deposit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // idempotencyKey is REQUIRED by the route (min 8 chars) — a caller
        // retrying with the SAME key gets back the SAME deposit instead of a
        // duplicate PaymentIntent (see EscrowAddFundsModal's file header for
        // the client-side key lifecycle).
        body: JSON.stringify({ method, amountCents, idempotencyKey }),
      });
      if (!res.ok) {
        const data = await safeJson<{ error?: string }>(res);
        toast.error(data?.error ?? "Failed to start deposit");
        return false;
      }
      toast.success(
        method === "ACH_DEBIT"
          ? "Bank transfer started — funds will show as Pending until they settle."
          : "Card payment submitted.",
      );
      await refreshBalance();
      const page = await fetchLedger(null);
      setEntries(page.entries);
      setLedgerCursor(page.nextCursor);
      return true;
    } catch {
      toast.error("Failed to start deposit");
      return false;
    }
  };

  const handleRetryClose = async (payCycleId: string) => {
    setRetryingCycleId(payCycleId);
    try {
      const res = await fetch(`/api/brand/pay-cycles/${payCycleId}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const data = await safeJson<{ error?: string }>(res);
        toast.error(data?.error ?? "Still short — top up and try again.");
        return;
      }
      toast.success("Cycle closed — payouts are on their way.");
      await refreshBalance();
    } catch {
      toast.error("Failed to retry the close");
    } finally {
      setRetryingCycleId(null);
    }
  };

  const handleSaveAutoTopup = async (config: EscrowAutoTopupConfig): Promise<boolean> => {
    try {
      const res = await fetch("/api/brand/escrow/auto-topup", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      });
      if (!res.ok) {
        toast.error("Failed to save auto top-up");
        return false;
      }
      setAutoTopup(config);
      toast.success(config.enabled ? "Auto top-up enabled" : "Auto top-up turned off");
      return true;
    } catch {
      toast.error("Failed to save auto top-up");
      return false;
    }
  };

  if (pageState === "checking-gate" || pageState === "not-enabled") {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (pageState === "error" || !summary) {
    return (
      <div className="flex h-[50vh] flex-col items-center justify-center gap-2 text-center">
        <p className="font-medium text-themed">Couldn&apos;t load your balance</p>
        <p className="text-sm text-themed-muted">Refresh the page to try again.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="text-heading-3 text-themed">
            Your{" "}
            <span className="text-themed-muted">
              balance
            </span>
          </h1>
          <p className="mt-1 text-sm text-themed-muted">
            RippleUGC pays your creators from funds you keep on deposit here.
          </p>
        </div>
        <Button onClick={() => setAddFundsOpen(true)} className="shrink-0">
          <Plus className="mr-1.5 h-4 w-4" />
          Add funds
        </Button>
      </div>

      <EscrowHeldBanner
        heldCycles={summary.heldCycles}
        currency={summary.currency}
        onAddFunds={() => setAddFundsOpen(true)}
        onRetry={handleRetryClose}
        retryingId={retryingCycleId}
      />

      <EscrowBalanceHeader
        availableCents={summary.availableCents}
        pendingCents={summary.pendingCents}
        reservedCents={summary.reservedCents}
        currency={summary.currency}
        status={summary.status}
        lifetimeDepositedCents={summary.lifetimeDepositedCents}
        lifetimePaidOutCents={summary.lifetimePaidOutCents}
      />

      <EscrowLedgerTable
        entries={entries}
        currency={summary.currency}
        hasMore={ledgerCursor !== null}
        loading={ledgerLoading}
        loadingMore={ledgerLoadingMore}
        onLoadMore={handleLoadMore}
        onAddFunds={() => setAddFundsOpen(true)}
      />

      {AUTO_TOPUP_BUILT && (
        <EscrowAutoTopupCard config={autoTopup} onSave={handleSaveAutoTopup} />
      )}

      <EscrowAddFundsModal
        isOpen={addFundsOpen}
        onClose={() => setAddFundsOpen(false)}
        currency={summary.currency}
        onFetchPreview={handleFetchPreview}
        onConfirm={handleConfirmDeposit}
      />
    </div>
  );
}
