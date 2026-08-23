"use client";

/**
 * ConnectBankCard — brand-side ACH bank-connect card (Stripe Connect funding
 * source). Replaces the greyed-out Wise/PayPal PaymentIntegrationsCard when
 * STRIPE_CONNECT_ENABLED is on; until then this card renders NOTHING (the
 * status endpoint 404s with the flag off) and the old greyed card stays.
 *
 * Flow (plan §6 / lib/stripe/connect-funding):
 *   1. GET /api/stripe/connect/funding-source — current status (404 = flag off).
 *   2. Connect → the brand accepts the ACH mandate (consent checkbox), then we
 *      POST /setup for a SetupIntent client secret, launch Financial
 *      Connections via Stripe.js collectBankAccountForSetup, confirm the
 *      mandate with confirmUsBankAccountSetup, then POST /confirm with the
 *      setupIntentId so the server persists the BrandFundingSource + mandate.
 *   3. Re-fetch status; show Not connected / Verifying / Active / Failed + last4.
 *
 * No money moves here — this only collects + verifies the bank and records the
 * authorization. The cycle debit happens later, server-side, on cycle close.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  CheckCircle2,
  Landmark,
  Link2Off,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Badge, type BadgeProps } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useToast } from "@/lib/toast-context";
import { getBrowserStripe } from "@/lib/stripe/stripe-browser";

function formatMoney(cents: number, currency: string): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

// ─── Types (mirror GET /api/stripe/connect/funding-source) ───────────────────
//
// `FundingStatus`, `FundingSourceResponse`, and `presentationFor` are exported
// so PaymentIntegrationsCard's Stripe row can derive its badge from the SAME
// status source and mapping this card uses — never a second, drifting copy.

export type FundingStatus =
  | "NOT_STARTED"
  | "PENDING"
  | "VERIFYING"
  | "ACTIVE"
  | "FAILED"
  | "DISABLED";

export interface FundingSourceResponse {
  status: FundingStatus;
  bankLast4: string | null;
  accountHolderType: string | null;
  mandateAcceptedAt: string | null;
  // Cached Financial Connections balance (present only when STRIPE_FC_BALANCES
  // is on and the bank was connected with the `balances` permission).
  balanceCents?: number | null;
  balanceCurrency?: string | null;
  balanceAsOf?: string | null;
}

interface BalanceResponse {
  balanceCents: number | null;
  balanceCurrency: string | null;
  balanceAsOf: string | null;
  available: boolean;
}

export interface StatusPresentation {
  label: string;
  variant: BadgeProps["variant"];
  Icon: typeof CheckCircle2;
}

export function presentationFor(status: FundingStatus): StatusPresentation {
  switch (status) {
    case "ACTIVE":
      return { label: "Active", variant: "success", Icon: CheckCircle2 };
    case "VERIFYING":
    case "PENDING":
      return { label: "Verifying", variant: "warning", Icon: Loader2 };
    case "FAILED":
    case "DISABLED":
      return { label: "Failed", variant: "error", Icon: AlertTriangle };
    case "NOT_STARTED":
    default:
      return { label: "Not connected", variant: "default", Icon: Link2Off };
  }
}

// The ACH authorization the brand confirms before we collect the bank. The
// server stores the mandate id + acceptance evidence; this checkbox is the
// in-UI consent gate the backend's mandate flow expects.
const MANDATE_TEXT =
  "I authorize RippleUGC to debit the connected bank account for each pay cycle total via ACH, per the displayed terms, until I revoke this authorization.";

// ─── Component ────────────────────────────────────────────────────────────────

interface ConnectBankCardProps {
  /**
   * Codex D9 — invoked after a successful connect or disconnect with the new
   * funding status, so a parent (the payments page) can re-probe and keep its
   * auto-pay label consistent with the server.
   */
  onFundingChanged?: (status: FundingStatus) => void;
}

export function ConnectBankCard({ onFundingChanged }: ConnectBankCardProps = {}) {
  const toast = useToast();
  const [available, setAvailable] = useState<boolean | null>(null);
  const [source, setSource] = useState<FundingSourceResponse | null>(null);
  const [mandateAccepted, setMandateAccepted] = useState(false);
  // Seeding bookkeeping for mandateAccepted: track the last server value we
  // synced from (so a rerender with the SAME payload never re-fires the sync)
  // and whether the brand has manually toggled the checkbox since the last
  // sync (so we never fight a deliberate uncheck by re-checking it).
  const lastSyncedMandateAcceptedAtRef = useRef<string | null>(null);
  const mandateUserInteractedRef = useRef(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  // Balance is a separate, opt-in fetch — POST /balance triggers a billable
  // Stripe refresh. `balanceUnavailable` hides the row when the FC balances
  // feature is off / no FC account (the route 404s or returns available:false).
  const [balance, setBalance] = useState<BalanceResponse | null>(null);
  const [isLoadingBalance, setIsLoadingBalance] = useState(false);
  const [balanceUnavailable, setBalanceUnavailable] = useState(false);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/stripe/connect/funding-source");
      if (!res.ok) {
        // 404 = flag off; 401/403 = not a brand owner — render nothing either way.
        setAvailable(false);
        return;
      }
      const data = (await res.json()) as FundingSourceResponse;
      setSource(data);
      setAvailable(true);
      // Seed the cached balance (free — from the status row) if present.
      if (typeof data.balanceCents === "number") {
        setBalance({
          balanceCents: data.balanceCents,
          balanceCurrency: data.balanceCurrency ?? "USD",
          balanceAsOf: data.balanceAsOf ?? null,
          available: true,
        });
      }
    } catch {
      setAvailable(false);
    }
  }, []);

  // Refresh the live balance (POST → billable Stripe FC refresh). Also runs
  // once automatically the first time an ACTIVE source has no cached balance.
  const loadBalance = useCallback(async () => {
    setIsLoadingBalance(true);
    try {
      const res = await fetch("/api/stripe/connect/funding-source/balance", {
        method: "POST",
      });
      if (!res.ok) {
        setBalanceUnavailable(true);
        return;
      }
      const data = (await res.json()) as BalanceResponse;
      if (!data.available || data.balanceCents === null) {
        setBalanceUnavailable(true);
        return;
      }
      setBalance(data);
      setBalanceUnavailable(false);
    } catch {
      setBalanceUnavailable(true);
    } finally {
      setIsLoadingBalance(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  // Seed/sync the consent checkbox from the server's mandateAcceptedAt so a
  // brand who already authorized ACH doesn't see it unchecked on load. Keyed
  // on the raw timestamp value (not the `source` object identity, which
  // changes on every fetch) so it only reacts to an actual payload change —
  // never on a plain rerender. A newly-set value always wins (fresh consent
  // event). A cleared value only unchecks the box if the brand hasn't
  // manually touched the checkbox since the last sync, so a deliberate
  // uncheck is never fought back to checked.
  const mandateAcceptedAt = source?.mandateAcceptedAt ?? null;
  useEffect(() => {
    if (mandateAcceptedAt === lastSyncedMandateAcceptedAtRef.current) return;
    lastSyncedMandateAcceptedAtRef.current = mandateAcceptedAt;
    if (mandateAcceptedAt) {
      setMandateAccepted(true);
      mandateUserInteractedRef.current = false;
    } else if (!mandateUserInteractedRef.current) {
      setMandateAccepted(false);
    }
  }, [mandateAcceptedAt]);

  // First time an ACTIVE source has no cached balance (e.g. just reconnected),
  // fetch it once. State transitions stop this from re-firing.
  useEffect(() => {
    if (
      source?.status === "ACTIVE" &&
      balance === null &&
      !balanceUnavailable &&
      !isLoadingBalance
    ) {
      void loadBalance();
    }
  }, [source?.status, balance, balanceUnavailable, isLoadingBalance, loadBalance]);

  const connectBank = useCallback(async () => {
    if (isConnecting) return;
    if (!mandateAccepted) {
      toast.error("Please authorize ACH debits to continue");
      return;
    }
    setIsConnecting(true);
    try {
      const stripe = await getBrowserStripe();
      if (!stripe) {
        throw new Error("Could not load the secure bank-connect form");
      }

      const setupRes = await fetch("/api/stripe/connect/funding-source/setup", {
        method: "POST",
      });
      const setupData = await setupRes.json().catch(() => ({}));
      if (!setupRes.ok || typeof setupData.clientSecret !== "string") {
        throw new Error(
          typeof setupData.error === "string"
            ? setupData.error
            : "Could not start bank connection",
        );
      }

      // Launch Financial Connections (instant verification) then confirm the
      // ACH mandate. Both run client-side against the SetupIntent client secret.
      const collected = await stripe.collectBankAccountForSetup({
        clientSecret: setupData.clientSecret,
        params: {
          payment_method_type: "us_bank_account",
          payment_method_data: {
            billing_details: { name: "RippleUGC brand funding" },
          },
        },
        expand: ["payment_method"],
      });
      if (collected.error) {
        throw new Error(
          collected.error.message ?? "Bank connection was cancelled",
        );
      }

      const confirmed = await stripe.confirmUsBankAccountSetup(
        setupData.clientSecret,
      );
      if (confirmed.error) {
        throw new Error(
          confirmed.error.message ?? "Could not confirm the ACH mandate",
        );
      }
      const setupIntentId = confirmed.setupIntent?.id ?? setupData.setupIntentId;
      if (typeof setupIntentId !== "string") {
        throw new Error("Bank connection did not complete");
      }

      // Server retrieves the SetupIntent, validates the mandate, and persists
      // the funding source with proof-of-authorization.
      const confirmRes = await fetch(
        "/api/stripe/connect/funding-source/confirm",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ setupIntentId }),
        },
      );
      const confirmData = await confirmRes.json().catch(() => ({}));
      if (!confirmRes.ok) {
        throw new Error(
          typeof confirmData.error === "string"
            ? confirmData.error
            : "Could not save the bank connection",
        );
      }

      const connectedSource = confirmData as FundingSourceResponse;
      setSource(connectedSource);
      setMandateAccepted(false);
      // Codex D9: tell the parent the funding source changed so the payments-page
      // auto-pay label re-syncs without a reload.
      onFundingChanged?.(connectedSource.status);
      toast.success("Bank account connected");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Could not connect bank account";
      toast.error(message);
    } finally {
      setIsConnecting(false);
    }
  }, [isConnecting, mandateAccepted, toast, onFundingChanged]);

  const disconnectBank = useCallback(async () => {
    if (isDisconnecting) return;
    setIsDisconnecting(true);
    try {
      const res = await fetch("/api/stripe/connect/funding-source", {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : "Could not disconnect the bank",
        );
      }
      const disconnectedSource = data as FundingSourceResponse;
      setSource(disconnectedSource);
      setConfirmDisconnect(false);
      setMandateAccepted(false);
      // Codex D9: notify the parent so its auto-pay label reflects the removed
      // funding source immediately.
      onFundingChanged?.(disconnectedSource.status);
      toast.success("Bank disconnected");
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Could not disconnect the bank",
      );
    } finally {
      setIsDisconnecting(false);
    }
  }, [isDisconnecting, toast, onFundingChanged]);

  // Flag off / not a brand owner / error → render nothing.
  if (available === false) return null;

  if (available === null || !source) {
    return (
      <GlassCard>
        <div className="flex items-start gap-2.5 mb-6 pb-4 border-b border-themed">
          <Landmark className="h-5 w-5 text-[var(--color-success)]" />
          <h2 className="text-base font-semibold text-themed">
            Funding source
          </h2>
        </div>
        <div className="flex justify-center py-6">
          <Spinner size="md" />
        </div>
      </GlassCard>
    );
  }

  const p = presentationFor(source.status);
  const isActive = source.status === "ACTIVE";
  const isVerifying = source.status === "VERIFYING" || source.status === "PENDING";

  return (
    <GlassCard>
      <div className="flex items-start gap-2.5 mb-6 pb-4 border-b border-themed">
        <Landmark className="h-5 w-5 text-[var(--color-success)]" />
        <h2 className="text-base font-semibold text-themed">Funding source</h2>
        <Badge variant={p.variant} className="gap-1">
          <p.Icon className="h-3 w-3" />
          {p.label}
        </Badge>
      </div>

      <p className="text-sm text-themed-muted mb-5">
        Connect a US bank account via ACH so RippleUGC can fund your pay cycles
        and pay creators directly. Stripe verifies and securely stores the
        account — we never see your bank credentials.
      </p>

      {(isActive || source.bankLast4) && (
        <motion.div
          layout
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          className="p-4 rounded-lg surface-card mb-4"
        >
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)] shrink-0">
              <Landmark className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium text-themed">
                Bank account ····{source.bankLast4 ?? "----"}
              </p>
              <p className="text-xs text-themed-dim capitalize">
                {source.accountHolderType
                  ? `${source.accountHolderType} account`
                  : "US bank account"}
                {isVerifying
                  ? " · verifying"
                  : isActive
                    ? " · ready to fund"
                    : ""}
              </p>
            </div>
            {!confirmDisconnect && (
              <button
                type="button"
                onClick={() => setConfirmDisconnect(true)}
                className="ml-auto shrink-0 text-xs text-themed-dim transition-colors hover:text-[var(--color-danger)]"
              >
                Disconnect
              </button>
            )}
          </div>

          {/* Connected-bank balance (Stripe Financial Connections). Hidden when
              the balances feature is off / unavailable for this account. */}
          {isActive && !balanceUnavailable && (
            <div className="mt-3 flex items-center justify-between gap-3 border-t border-themed pt-3">
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
                  Available balance
                </p>
                {balance ? (
                  <p className="text-lg font-semibold tabular-nums text-themed">
                    {formatMoney(
                      balance.balanceCents ?? 0,
                      balance.balanceCurrency ?? "USD",
                    )}
                    {balance.balanceAsOf && (
                      <span className="ml-2 text-[11px] font-normal text-themed-dim">
                        as of{" "}
                        {formatDistanceToNow(new Date(balance.balanceAsOf), {
                          addSuffix: true,
                        })}
                      </span>
                    )}
                  </p>
                ) : (
                  <p className="text-xs text-themed-dim">
                    {isLoadingBalance ? "Checking…" : "—"}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={loadBalance}
                disabled={isLoadingBalance}
                className="inline-flex shrink-0 items-center gap-1 text-[11px] text-themed-dim transition-colors hover:text-themed disabled:opacity-50"
              >
                {isLoadingBalance ? (
                  <RippleLoader variant="inline" hideLabel color="current" label="Refreshing" size={12} />
                ) : (
                  <RefreshCw className="h-3 w-3" />
                )}
                Refresh
              </button>
            </div>
          )}

          {confirmDisconnect && (
            <div className="mt-3 flex flex-col gap-3 border-t border-themed pt-3 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-xs text-themed-muted">
                Disconnect this bank? No further ACH debits will be made — you
                can reconnect anytime.
              </span>
              <div className="flex shrink-0 gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setConfirmDisconnect(false)}
                  disabled={isDisconnecting}
                >
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={disconnectBank}
                  isLoading={isDisconnecting}
                >
                  <Link2Off className="h-4 w-4 mr-1.5" />
                  Disconnect
                </Button>
              </div>
            </div>
          )}
        </motion.div>
      )}

      {!isActive && (
        <div className="space-y-4">
          <label className="flex items-start gap-3 rounded-lg border border-themed p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={mandateAccepted}
              onChange={(e) => {
                mandateUserInteractedRef.current = true;
                setMandateAccepted(e.target.checked);
              }}
              aria-label="Authorize ACH debits"
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--color-success)]"
            />
            <span className="text-xs text-themed-muted">{MANDATE_TEXT}</span>
          </label>

          <Button
            variant="primary"
            size="sm"
            onClick={connectBank}
            isLoading={isConnecting}
            disabled={!mandateAccepted}
          >
            <ShieldCheck className="h-4 w-4 mr-1.5" />
            {source.status === "FAILED" || source.status === "DISABLED"
              ? "Reconnect bank"
              : isVerifying
                ? "Update bank account"
                : "Connect bank (ACH)"}
          </Button>
        </div>
      )}
    </GlassCard>
  );
}
