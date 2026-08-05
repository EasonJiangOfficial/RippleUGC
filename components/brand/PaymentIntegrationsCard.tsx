"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * PaymentIntegrationsCard — brand-side settings UI for connecting PayPal
 * and Wise payout integrations. Brand owner pastes credentials; we test
 * the connection, encrypt + store on success, and display connection
 * status with a live/sandbox badge.
 *
 * WISE-DESIGN-SPEC.md §4.2 / G1(UI half) / G13: the client-only
 * `PAYOUT_INTEGRATIONS_ENABLED` constant is gone. The card now consumes the
 * SERVER-resolved `gate` returned by `GET /api/brand/integrations`
 * (`resolveEffectivePayoutGate` — the same fail-closed policy every
 * money/config route enforces), so the client and server can never disagree
 * about whether this brand's payout rails are live. Wise is the only rail
 * this card can actually connect this launch (PayPal payouts are blocked by
 * the same gate every launch — see launch-gate.ts — so the whole card's
 * on/off state tracks `gate.wiseAllowed`).
 *
 * Escrow epic (U5 follow-on): a brand whose escrow balance is enabled never
 * needs to connect a payout provider at all — Ripple pays creators out of
 * their funded balance. This card probes `GET /api/brand/escrow` (the SAME
 * gate `app/brand/balance/page.tsx` checks: a 200 means enabled, a 404/403/
 * error fails CLOSED to "not enabled") and, when enabled, swaps its ENTIRE
 * body for `EscrowPointerCard` — a compact link to `/brand/balance` — before
 * ever consulting `gate.wiseAllowed`. A legacy (non-escrow) brand's render
 * path is completely untouched by this probe.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { motion } from "framer-motion";
import {
  ArrowRightLeft,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Landmark,
  Link2,
  Link2Off,
  Loader2,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { Spinner } from "@/components/ui/Spinner";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import {
  presentationFor as stripeStatusPresentation,
  type FundingSourceResponse,
} from "@/components/brand/ConnectBankCard";
import { EscrowPointerCard } from "@/components/brand/EscrowPointerCard";

// ─── Types ──────────────────────────────────────────────────────────────────

interface ProviderStatus {
  connected: boolean;
  live: boolean;
  accountEmail?: string;
  profileName?: string;
  // Wise profile type (BUSINESS | PERSONAL) once an explicit profile is
  // selected (G13). Undefined for PayPal / legacy rows.
  profileType?: string;
  lastTestedAt: string | null;
  lastError: string | null;
  // PayPal-specific OAuth fields
  flow?: "MANUAL" | "OAUTH";
  merchantId?: string;
  permissionsGranted?: boolean;
  onboardingComplete?: boolean;
}

/** Mirrors `resolveEffectivePayoutGate` (lib/payout/launch-gate.ts). */
interface EffectivePayoutGate {
  brandId: string;
  allowlisted: boolean;
  wiseAllowed: boolean;
  manualWiseAllowed: boolean;
  connectAllowed: boolean;
  paypalAllowed: boolean;
}

interface IntegrationsResponse {
  paypal: ProviderStatus | null;
  wise: ProviderStatus | null;
  gate: EffectivePayoutGate;
}

/** A profile candidate surfaced on a 409 multi-profile response. */
interface WiseProfileChoice {
  id: number;
  name: string;
  type: string;
}

// Mode flag exposed to the client so we can gate the "Live" toggle in the UI.
// Server enforces the real gate — this is a UX hint only.
const APP_LIVE_MODE =
  typeof process !== "undefined" &&
  process.env.NEXT_PUBLIC_PAYMENT_MODE === "live";

// When the OAuth flag is on, the PayPal row shows a "Connect with PayPal"
// primary button that redirects to PayPal's hosted onboarding UI. The manual
// credential-paste flow is still available via a secondary link.
const PAYPAL_OAUTH_ENABLED =
  typeof process !== "undefined" &&
  process.env.NEXT_PUBLIC_PAYPAL_OAUTH_ENABLED === "true";

// ─── Main Component ─────────────────────────────────────────────────────────

interface PaymentIntegrationsCardProps {
  /**
   * Invoked when the brand clicks Connect/Manage on the Stripe row. The
   * actual bank-connect flow (Financial Connections, mandate, SetupIntent)
   * lives ENTIRELY in ConnectBankCard — this card never reimplements it.
   * The default (no prop passed) scrolls the page to `#brand-funding-source`
   * if that anchor exists; a parent (BrandFundingSection, wired from the
   * payments page) can pass a callback that also REVEALS the ConnectBankCard
   * when it isn't currently mounted (mirrors the existing "Connect Wise
   * first" reachability fix for the reverse direction).
   */
  onManageStripe?: () => void;
}

export function PaymentIntegrationsCard({
  onManageStripe,
}: PaymentIntegrationsCardProps = {}) {
  const toast = useToast();
  const [isLoading, setIsLoading] = useState(true);
  const [integrations, setIntegrations] = useState<IntegrationsResponse | null>(
    null,
  );
  const [openModal, setOpenModal] = useState<"paypal" | "wise" | null>(null);
  const [isStartingPaypalOAuth, setIsStartingPaypalOAuth] = useState(false);
  // Stripe/bank-funding status for the new row — same data source
  // ConnectBankCard itself probes (GET /api/stripe/connect/funding-source).
  // null = still probing; false = unavailable (flag off / not a brand owner,
  // mirrored from ConnectBankCard's own 404-means-unavailable contract).
  const [stripeAvailable, setStripeAvailable] = useState<boolean | null>(null);
  const [stripeSource, setStripeSource] = useState<FundingSourceResponse | null>(
    null,
  );
  // Escrow gate: null = still checking, true = brand is escrow-enabled
  // (render the pointer card instead), false = not enabled (legacy render
  // path, unchanged). Fetched unconditionally — independent of
  // `gate.wiseAllowed` — since escrow is a distinct per-brand flag from the
  // Wise launch gate (see the file-header comment).
  const [escrowEnabled, setEscrowEnabled] = useState<boolean | null>(null);

  // Kicks off the PayPal Partner Referral flow. On success the server returns
  // an `actionUrl` — we redirect the whole window so PayPal can host its
  // onboarding UI. On failure we surface the error via toast and leave the
  // manual flow accessible.
  const startPaypalOAuth = useCallback(async () => {
    if (isStartingPaypalOAuth) return;
    setIsStartingPaypalOAuth(true);
    try {
      const res = await fetch("/api/brand/integrations/paypal/oauth/start", {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.actionUrl !== "string") {
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : "Failed to start PayPal onboarding",
        );
      }
      // Full-page redirect — PayPal hosts the next step.
      window.location.href = data.actionUrl;
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : "Failed to start PayPal onboarding";
      toast.error(message);
      setIsStartingPaypalOAuth(false);
    }
  }, [isStartingPaypalOAuth, toast]);

  const loadIntegrations = useCallback(async () => {
    try {
      const res = await fetch("/api/brand/integrations");
      if (!res.ok) throw new Error("Failed to load integrations");
      const data = (await res.json()) as IntegrationsResponse;
      setIntegrations(data);
    } catch {
      toast.error("Failed to load payment integrations");
    }
  }, [toast]);

  // Always fetch — this single GET returns the server-resolved `gate` we need
  // to decide on/off, so it is NOT behind any client flag. Once the gate
  // resolves OFF, no further network call is ever made (no connect modal is
  // reachable — see the early return below).
  useEffect(() => {
    loadIntegrations().finally(() => setIsLoading(false));
  }, [loadIntegrations]);

  // Escrow gate probe — fires unconditionally on mount (not gated behind
  // `gateOn`/isLoading), same "200 = enabled, 404/403/error = not enabled"
  // contract `app/brand/balance/page.tsx`'s `fetchSummary` uses for the same
  // `GET /api/brand/escrow` endpoint, so this card and the Balance page can
  // never disagree about whether escrow is on for this brand.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/brand/escrow");
        if (cancelled) return;
        setEscrowEnabled(res.ok);
      } catch {
        if (!cancelled) setEscrowEnabled(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Fail-closed: an unresolved/missing/malformed gate never renders the
  // connect UI (and never throws — a stale caller/mock that predates the
  // `gate` field on this response must degrade to "not enabled", not crash
  // the page around it). Computed here (not just below the early returns) so
  // the Stripe-status effect below — which must stay a top-level hook call —
  // can key off it.
  const gateOn = integrations?.gate?.wiseAllowed === true;

  // Stripe/bank-funding status for the new row. Fires only once the gate is
  // confirmed on, mirroring the existing Wise fetch's "no network call while
  // gated off" contract — same GET ConnectBankCard itself calls, so this
  // card never disagrees with it about connected/verifying/active/failed.
  // Also waits for escrow to be confirmed OFF (`false`, not just falsy/null)
  // — an escrow-enabled brand never renders this row at all (the pointer
  // card replaces the whole body), so there is no point probing for it.
  useEffect(() => {
    if (!gateOn || escrowEnabled !== false) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/stripe/connect/funding-source");
        if (cancelled) return;
        if (!res.ok) {
          // 404 = flag off; 401/403 = not a brand owner — same "unavailable"
          // contract ConnectBankCard uses for these responses.
          setStripeAvailable(false);
          return;
        }
        const data = (await res.json()) as FundingSourceResponse;
        if (cancelled) return;
        setStripeSource(data);
        setStripeAvailable(true);
      } catch {
        if (!cancelled) setStripeAvailable(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [gateOn, escrowEnabled]);

  // Default Connect/Manage handler for the Stripe row: scroll to the
  // page-level funding-source anchor if present. A parent that wires
  // `onManageStripe` (BrandFundingSection, from the payments page) can also
  // reveal the ConnectBankCard when it isn't currently mounted.
  const handleManageStripe = useCallback(() => {
    if (onManageStripe) {
      onManageStripe();
      return;
    }
    if (typeof document !== "undefined") {
      document
        .getElementById("brand-funding-source")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [onManageStripe]);

  const handlePaypalConnected = useCallback(
    (accountEmail?: string) => {
      setIntegrations((prev) =>
        prev
          ? {
              ...prev,
              paypal: {
                connected: true,
                live: prev.paypal?.live ?? false,
                accountEmail,
                lastTestedAt: new Date().toISOString(),
                lastError: null,
              },
            }
          : prev,
      );
      loadIntegrations();
    },
    [loadIntegrations],
  );

  const handleWiseConnected = useCallback(
    (profileName?: string) => {
      setIntegrations((prev) =>
        prev
          ? {
              ...prev,
              wise: {
                connected: true,
                live: prev.wise?.live ?? false,
                profileName,
                lastTestedAt: new Date().toISOString(),
                lastError: null,
              },
            }
          : prev,
      );
      loadIntegrations();
    },
    [loadIntegrations],
  );

  const handleDisconnect = useCallback(
    async (provider: "paypal" | "wise") => {
      const label = provider === "paypal" ? "PayPal" : "Wise";
      if (!confirm(`Disconnect ${label}? Payouts through this method will stop.`)) {
        return;
      }
      try {
        const res = await fetch(`/api/brand/integrations/${provider}`, {
          method: "DELETE",
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(
            typeof data.error === "string" ? data.error : "Failed to disconnect",
          );
        }
        setIntegrations((prev) =>
          prev ? { ...prev, [provider]: null } : prev,
        );
        toast.success(`${label} disconnected`);
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : "Failed to disconnect";
        toast.error(message);
      }
    },
    [toast],
  );

  // Waits on BOTH probes — the pre-existing integrations load AND the new
  // escrow check — before committing to a final render, so an escrow-enabled
  // brand never flashes the legacy connect UI while the escrow probe is
  // still in flight. The spinner markup itself is UNCHANGED from before this
  // probe existed.
  if (isLoading || escrowEnabled === null) {
    return (
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <Link2 className="h-5 w-5 text-violet-500 dark:text-violet-400" />
          <h2 className="text-base font-semibold text-themed">
            Payment Integrations
          </h2>
        </div>
        <div className="flex justify-center py-6">
          <Spinner size="md" />
        </div>
      </GlassCard>
    );
  }

  // Escrow-enabled: replace the ENTIRE card body with the compact pointer to
  // the Balance page — takes priority over `gateOn` (a brand can be
  // escrow-enabled independent of the Wise launch gate). Checked BEFORE
  // `!gateOn` below so an escrow-enabled-but-not-Wise-allowlisted brand still
  // gets the pointer, never the "automated payouts aren't enabled" copy.
  if (escrowEnabled) {
    return <EscrowPointerCard />;
  }

  if (!gateOn) {
    return (
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <Link2 className="h-5 w-5 text-violet-500 dark:text-violet-400" />
          <h2 className="text-base font-semibold text-themed">
            Payment Integrations
          </h2>
        </div>
        <p className="text-sm text-themed-muted">
          Automated payouts aren&apos;t enabled for your brand yet. Once
          enabled you&apos;ll be able to link a Wise account here to pay
          creators directly from the app.
        </p>
        <p className="mt-3 text-xs text-themed-dim">
          Until then, record payouts manually from the pay cycle drilldown.
        </p>
      </GlassCard>
    );
  }

  return (
    <>
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <Link2 className="h-5 w-5 text-violet-500 dark:text-violet-400" />
          <h2 className="text-base font-semibold text-themed">
            Payment Integrations
          </h2>
        </div>

        <p className="text-sm text-themed-muted mb-5">
          Connect your payout provider accounts to send creator payments
          directly from the app. Credentials are encrypted at rest.
        </p>

        <div className="space-y-3">
          {/* PayPal connect hidden 2026-07-22 (owner request — provider not working); uncomment to restore.
          <ProviderRow
            provider="paypal"
            name="PayPal"
            description={
              PAYPAL_OAUTH_ENABLED
                ? "Connect your PayPal business account in one click"
                : "PayPal REST API (client credentials)"
            }
            Icon={CreditCard}
            iconClass="text-[var(--color-primary)]"
            iconBg="bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]"
            status={integrations!.paypal}
            onConnect={
              PAYPAL_OAUTH_ENABLED
                ? startPaypalOAuth
                : () => setOpenModal("paypal")
            }
            onConnectManual={() => setOpenModal("paypal")}
            showManualFallback={PAYPAL_OAUTH_ENABLED}
            primaryLabel={
              PAYPAL_OAUTH_ENABLED ? "Connect with PayPal" : "Connect"
            }
            isBusy={isStartingPaypalOAuth}
            onDisconnect={() => handleDisconnect("paypal")}
          />
          */}

          <WiseProviderRow
            status={integrations!.wise}
            onConnect={() => setOpenModal("wise")}
            onDisconnect={() => handleDisconnect("wise")}
          />

          <StripeProviderRow
            available={stripeAvailable}
            source={stripeSource}
            onManage={handleManageStripe}
          />
        </div>
      </GlassCard>

      {/* PayPal connect hidden 2026-07-22 (owner request — provider not working); uncomment to restore.
      <PayPalConnectModal
        isOpen={openModal === "paypal"}
        onClose={() => setOpenModal(null)}
        onConnected={(email) => {
          handlePaypalConnected(email);
          setOpenModal(null);
        }}
      />
      */}

      <WiseConnectModal
        isOpen={openModal === "wise"}
        onClose={() => setOpenModal(null)}
        onConnected={(profileName) => {
          handleWiseConnected(profileName);
          setOpenModal(null);
        }}
      />
    </>
  );
}

// ─── Provider Row (PayPal) ──────────────────────────────────────────────────

interface ProviderRowProps {
  provider: "paypal" | "wise";
  name: string;
  description: string;
  Icon: typeof CreditCard;
  iconClass: string;
  iconBg: string;
  status: ProviderStatus | null;
  onConnect: () => void;
  onDisconnect: () => void;
  // Optional OAuth UX props — used only by the PayPal row when the OAuth
  // feature flag is enabled. The manual-paste modal stays reachable via a
  // small "Advanced" link below the primary button.
  onConnectManual?: () => void;
  showManualFallback?: boolean;
  primaryLabel?: string;
  isBusy?: boolean;
}

function ProviderRow({
  name,
  description,
  Icon,
  iconClass,
  iconBg,
  status,
  onConnect,
  onDisconnect,
  onConnectManual,
  showManualFallback,
  primaryLabel,
  isBusy,
}: ProviderRowProps) {
  const isConnected = status?.connected === true;
  const hasError = !!status?.lastError && !isConnected;

  // Brand is connected via OAuth but their onboarding is incomplete — either
  // they didn't grant all scopes or payments_receivable came back false. We
  // surface a warning + "Finish Setup" button that re-runs the OAuth flow.
  const needsOAuthFinish =
    status?.flow === "OAUTH" &&
    (status?.permissionsGranted === false ||
      status?.onboardingComplete === false);

  const statusBadge = (() => {
    if (isConnected) {
      return (
        <Badge variant="success" className="gap-1">
          <CheckCircle2 className="h-3 w-3" />
          Connected
        </Badge>
      );
    }
    if (hasError) {
      return (
        <Badge variant="error" className="gap-1">
          <XCircle className="h-3 w-3" />
          Error
        </Badge>
      );
    }
    return (
      <Badge variant="default" className="gap-1">
        <Link2Off className="h-3 w-3" />
        Not connected
      </Badge>
    );
  })();

  const subLabel = (() => {
    if (isConnected) {
      if (status?.flow === "OAUTH" && status?.merchantId) {
        return `Merchant ID: ${status.merchantId}`;
      }
      if (status?.accountEmail) return status.accountEmail;
      if (status?.profileName) return status.profileName;
      return description;
    }
    if (hasError) return status?.lastError ?? "Last test failed";
    return description;
  })();

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="flex flex-col gap-3 p-4 rounded-lg surface-card"
    >
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className={`p-2 rounded-lg ${iconBg} ${iconClass} shrink-0`}>
            <Icon className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-medium text-themed">{name}</span>
              {statusBadge}
              {isConnected && (
                <Badge variant={status?.live ? "success" : "warning"}>
                  {status?.live ? "Live" : "Sandbox"}
                </Badge>
              )}
              {status?.flow === "OAUTH" && (
                <Badge variant="default">OAuth</Badge>
              )}
            </div>
            <p
              className={`text-xs mt-0.5 truncate ${
                hasError ? "text-[var(--color-danger)]" : "text-themed-dim"
              }`}
            >
              {subLabel}
            </p>
          </div>
        </div>

        <div className="shrink-0 flex flex-col items-end gap-1">
          {isConnected ? (
            <Button
              variant="secondary"
              size="sm"
              className="h-8 px-3 text-xs"
              onClick={onDisconnect}
            >
              <Link2Off className="h-3 w-3 mr-1" />
              Disconnect
            </Button>
          ) : (
            <>
              <Button
                variant="primary"
                size="sm"
                className="h-8 px-3 text-xs"
                onClick={onConnect}
                isLoading={isBusy}
              >
                <Link2 className="h-3 w-3 mr-1" />
                {primaryLabel ?? "Connect"}
              </Button>
              {showManualFallback && onConnectManual && (
                <button
                  type="button"
                  onClick={onConnectManual}
                  className="text-[11px] text-themed-dim hover:text-themed underline underline-offset-2"
                >
                  Advanced: paste API credentials manually
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {isConnected && needsOAuthFinish && (
        <div className="flex items-start gap-3 rounded-md border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] p-3">
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-[var(--color-warning)]" />
          <div className="flex-1 min-w-0">
            <p className="text-xs font-medium text-[var(--color-warning)]">
              Complete PayPal onboarding to enable payouts
            </p>
            <p className="text-[11px] text-[var(--color-warning)]/80 mt-0.5">
              PayPal has not yet confirmed all required permissions. Finish
              setup to start sending payouts.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            className="h-7 px-2 text-[11px] shrink-0"
            onClick={onConnect}
            isLoading={isBusy}
          >
            Finish Setup
          </Button>
        </div>
      )}
    </motion.div>
  );
}

// ─── Provider Row (Wise) — spec 4.2 states ─────────────────────────────────

function formatLastTested(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString();
}

interface WiseProviderRowProps {
  status: ProviderStatus | null;
  onConnect: () => void;
  onDisconnect: () => void;
}

function WiseProviderRow({ status, onConnect, onDisconnect }: WiseProviderRowProps) {
  const isConnected = status?.connected === true;
  // A row exists but isn't connected — credentials were retained on
  // soft-disconnect (DELETE never clears the token). The server only ever
  // populates `lastError` when the row's status is ERROR, so its presence
  // distinguishes a genuine connection error from a plain retained
  // disconnect (spec 4.2: "Error" vs "Disconnected-but-retained").
  const hasRetainedRow = status != null && !isConnected;
  const hasError = hasRetainedRow && !!status?.lastError;
  const lastTested = formatLastTested(status?.lastTestedAt ?? null);

  const statusBadge = (() => {
    if (isConnected) {
      return (
        <Badge variant="success" className="gap-1">
          <CheckCircle2 className="h-3 w-3" />
          Connected
        </Badge>
      );
    }
    if (hasError) {
      return (
        <Badge variant="error" className="gap-1">
          <XCircle className="h-3 w-3" />
          Error
        </Badge>
      );
    }
    return (
      <Badge variant="default" className="gap-1">
        <Link2Off className="h-3 w-3" />
        Not connected
      </Badge>
    );
  })();

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="flex flex-col gap-3 p-4 rounded-lg surface-card"
    >
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-2 rounded-lg bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] text-[var(--color-success)] shrink-0">
            <ArrowRightLeft className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-medium text-themed">Wise</span>
              {statusBadge}
              {isConnected && (
                <Badge variant={status?.live ? "success" : "warning"}>
                  {status?.live ? "Live" : "Sandbox"}
                </Badge>
              )}
            </div>
            {isConnected ? (
              <div className="text-xs mt-0.5 text-themed-dim">
                <p className="truncate">
                  {status?.profileName ?? "Wise business profile"}
                  {status?.profileType ? ` · ${status.profileType}` : ""}
                </p>
                {lastTested && <p>Last tested {lastTested}</p>}
              </div>
            ) : (
              <p
                className={`text-xs mt-0.5 truncate ${
                  hasError ? "text-[var(--color-danger)]" : "text-themed-dim"
                }`}
              >
                {hasError
                  ? status?.lastError
                  : "Wise Business API (personal token)"}
              </p>
            )}
          </div>
        </div>

        <div className="shrink-0 flex flex-col items-end gap-1">
          {isConnected ? (
            <Button
              variant="secondary"
              size="sm"
              className="h-8 px-3 text-xs"
              onClick={onDisconnect}
            >
              <Link2Off className="h-3 w-3 mr-1" />
              Disconnect
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              className="h-8 px-3 text-xs"
              onClick={onConnect}
            >
              <Link2 className="h-3 w-3 mr-1" />
              {hasRetainedRow ? "Reconnect" : "Connect Wise"}
            </Button>
          )}
        </div>
      </div>

      {/* Owner-approved helper line (2026-07-23): API payout access requires a
          Wise BUSINESS account — personal Wise accounts cannot authenticate
          against the API this integration uses. Shown regardless of connect
          state so it's visible before a brand pastes a personal-account token
          that will only fail. */}
      <p className="text-[11px] text-themed-dim leading-snug">
        Requires a Wise Business account (free to open) — personal Wise
        accounts can&apos;t access the API.
      </p>
    </motion.div>
  );
}

// ─── Provider Row (Stripe / bank funding source) ───────────────────────────
//
// Mirrors the Wise row's idiom exactly (icon, name, status badge, action
// button) but never reimplements the connect flow: the badge/status text is
// derived from the SAME `/api/stripe/connect/funding-source` response and
// `presentationFor` mapping ConnectBankCard itself uses, and the action
// button hands off to `onManage` (the existing bank-connect flow lives
// entirely in ConnectBankCard) instead of opening a new modal here.

interface StripeProviderRowProps {
  available: boolean | null;
  source: FundingSourceResponse | null;
  onManage: () => void;
}

function StripeProviderRow({ available, source, onManage }: StripeProviderRowProps) {
  // Still probing the funding-source endpoint.
  if (available === null) {
    return (
      <motion.div
        layout
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        data-testid="stripe-provider-row"
        className="flex items-center justify-between gap-4 p-4 rounded-lg surface-card"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-2 rounded-lg bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)] shrink-0">
            <Landmark className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <span className="text-sm font-medium text-themed">Stripe</span>
            <p className="text-xs mt-0.5 text-themed-dim flex items-center gap-1.5">
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
              Checking status…
            </p>
          </div>
        </div>
      </motion.div>
    );
  }

  // Flag off for this brand / not a brand owner / probe error — same
  // "unavailable" contract ConnectBankCard itself uses for a non-OK response.
  if (available === false) {
    return (
      <motion.div
        layout
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        data-testid="stripe-provider-row"
        className="flex items-center justify-between gap-4 p-4 rounded-lg surface-card"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-2 rounded-lg bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)] shrink-0">
            <Landmark className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-medium text-themed">Stripe</span>
              <Badge variant="default" className="gap-1">
                <Link2Off className="h-3 w-3" />
                Not available
              </Badge>
            </div>
            <p className="text-xs mt-0.5 truncate text-themed-dim">
              Stripe bank-funding isn&apos;t enabled for your brand yet.
            </p>
          </div>
        </div>
      </motion.div>
    );
  }

  const status = source?.status ?? "NOT_STARTED";
  const p = stripeStatusPresentation(status);
  const isActive = status === "ACTIVE";
  const needsReconnect = status === "FAILED" || status === "DISABLED";

  const subLabel = source?.bankLast4
    ? `Bank account ····${source.bankLast4}`
    : "Connect a US bank account via ACH for creator payouts";

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      data-testid="stripe-provider-row"
      className="flex items-center justify-between gap-4 p-4 rounded-lg surface-card"
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="p-2 rounded-lg bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)] shrink-0">
          <Landmark className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium text-themed">Stripe</span>
            <Badge variant={p.variant} className="gap-1">
              <p.Icon className="h-3 w-3" />
              {p.label}
            </Badge>
          </div>
          <p className="text-xs mt-0.5 truncate text-themed-dim">{subLabel}</p>
        </div>
      </div>

      <div className="shrink-0 flex flex-col items-end gap-1">
        <Button
          variant={isActive ? "secondary" : "primary"}
          size="sm"
          className="h-8 px-3 text-xs"
          onClick={onManage}
        >
          <Link2 className="h-3 w-3 mr-1" />
          {isActive ? "Manage" : needsReconnect ? "Reconnect" : "Connect Stripe"}
        </Button>
      </div>
    </motion.div>
  );
}

// ─── Single-flight submit guard ────────────────────────────────────────────

/**
 * Guards a submit handler so at most one call is ever in flight — a rapid
 * double-click (or double Enter) is collapsed to a single request. Uses a
 * synchronous ref (not just `isSubmitting` state) so the guard is effective
 * even for two calls dispatched within the same tick, before React has a
 * chance to re-render with the updated `isSubmitting` flag.
 */
function useSingleFlightSubmit(submit: () => Promise<void>) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const inFlightRef = useRef(false);

  const run = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setIsSubmitting(true);
    try {
      await submit();
    } finally {
      inFlightRef.current = false;
      setIsSubmitting(false);
    }
  }, [submit]);

  return { isSubmitting, run };
}

// ─── Focus trap ─────────────────────────────────────────────────────────────

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keeps Tab / Shift+Tab focus cycling within `containerRef` while `active`.
 * Escape-to-close is already handled globally by the shared `Modal`
 * component — this only adds the trap + initial-focus half of the standard
 * dialog contract (spec 4.2 "focus trap + Escape closes").
 */
function useFocusTrap(containerRef: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;

    const getFocusable = () =>
      Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );

    // Move initial focus into the dialog body — prefer the first form
    // control (what a brand actually needs to interact with first) over a
    // leading inline link (e.g. the "Wise Settings" doc link in the intro
    // copy), falling back to the first focusable element of any kind.
    const initial = getFocusable();
    const firstControl = initial.find((el) =>
      ["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(el.tagName),
    );
    (firstControl ?? initial[0])?.focus();

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "Tab") return;
      const items = getFocusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first || !container!.contains(document.activeElement)) {
          e.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }

    container.addEventListener("keydown", handleKeyDown);
    return () => container.removeEventListener("keydown", handleKeyDown);
  }, [containerRef, active]);
}

// ─── PayPal Modal ───────────────────────────────────────────────────────────

interface PayPalConnectModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConnected: (accountEmail?: string) => void;
}

function PayPalConnectModal({
  isOpen,
  onClose,
  onConnected,
}: PayPalConnectModalProps) {
  const toast = useToast();
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [live, setLive] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(containerRef, isOpen);

  useEffect(() => {
    if (!isOpen) {
      setClientId("");
      setClientSecret("");
      setLive(false);
    }
  }, [isOpen]);

  const submit = useCallback(async () => {
    if (!clientId.trim() || !clientSecret.trim()) {
      toast.error("Client ID and Secret are required");
      return;
    }
    try {
      const res = await fetch("/api/brand/integrations/paypal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: clientId.trim(),
          clientSecret: clientSecret.trim(),
          live,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : "Failed to connect PayPal",
        );
      }
      toast.success("PayPal connected");
      onConnected(
        typeof data.accountEmail === "string" ? data.accountEmail : undefined,
      );
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to connect PayPal";
      toast.error(message);
    }
  }, [clientId, clientSecret, live, onConnected, toast]);

  const { isSubmitting, run } = useSingleFlightSubmit(submit);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Connect PayPal">
      <div ref={containerRef} className="space-y-4">
        <p className="text-sm text-themed-muted">
          Paste your PayPal REST API client credentials. Find them in the{" "}
          <a
            href="https://developer.paypal.com/dashboard/applications"
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--color-primary)] hover:text-[var(--color-primary-hover)] inline-flex items-center gap-1"
          >
            PayPal Developer Dashboard
            <ExternalLink className="h-3 w-3" />
          </a>
          .
        </p>

        <Input
          label="Client ID"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          placeholder="AY1234..."
          autoComplete="off"
        />

        <Input
          label="Client Secret"
          type="password"
          value={clientSecret}
          onChange={(e) => setClientSecret(e.target.value)}
          placeholder="EN1234..."
          autoComplete="off"
        />

        <LiveModeToggle live={live} setLive={setLive} />

        <div className="flex justify-end gap-3 pt-2">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={run}
            isLoading={isSubmitting}
            disabled={!clientId.trim() || !clientSecret.trim()}
          >
            Test & Connect
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ─── Wise Modal ─────────────────────────────────────────────────────────────

/**
 * Never displays the raw token anywhere except the (masked-by-default,
 * type="password") input the brand is actively typing into — every other
 * surface (the confirmation preview line, error copy) only ever sees a
 * redacted form. The token itself is never logged.
 */
function redactToken(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length <= 4) return "•".repeat(Math.max(trimmed.length, 4));
  return `••••${trimmed.slice(-4)}`;
}

interface WiseConnectModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConnected: (profileName?: string) => void;
}

function WiseConnectModal({
  isOpen,
  onClose,
  onConnected,
}: WiseConnectModalProps) {
  const toast = useToast();
  const [step, setStep] = useState<"token" | "profiles">("token");
  const [apiToken, setApiToken] = useState("");
  const [live, setLive] = useState(false);
  const [profiles, setProfiles] = useState<WiseProfileChoice[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<number | null>(
    null,
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(containerRef, isOpen);

  useEffect(() => {
    if (!isOpen) {
      setStep("token");
      setApiToken("");
      setLive(false);
      setProfiles([]);
      setSelectedProfileId(null);
    }
  }, [isOpen]);

  const connect = useCallback(
    async (wiseProfileId?: number) => {
      const trimmedToken = apiToken.trim();
      if (!trimmedToken) {
        toast.error("API token is required");
        return;
      }
      try {
        const res = await fetch("/api/brand/integrations/wise", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            apiToken: trimmedToken,
            live,
            ...(wiseProfileId != null ? { wiseProfileId } : {}),
          }),
        });
        const data = await res.json().catch(() => ({}));

        // Multiple business profiles: NOT an error — present the explicit
        // selection step and wait for a re-submit (spec 4.2 / G13).
        if (res.status === 409 && data?.needsProfileSelection) {
          const choices: WiseProfileChoice[] = Array.isArray(data.profiles)
            ? data.profiles
            : [];
          setProfiles(choices);
          setSelectedProfileId(choices[0]?.id ?? null);
          setStep("profiles");
          return;
        }

        if (!res.ok) {
          throw new Error(
            typeof data.error === "string" ? data.error : "Failed to connect Wise",
          );
        }

        toast.success("Wise connected");
        onConnected(
          typeof data.profileName === "string" ? data.profileName : undefined,
        );
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : "Failed to connect Wise";
        toast.error(message);
      }
    },
    [apiToken, live, onConnected, toast],
  );

  const { isSubmitting: isTesting, run: submitToken } = useSingleFlightSubmit(
    useCallback(() => connect(), [connect]),
  );
  const { isSubmitting: isSelecting, run: submitProfile } = useSingleFlightSubmit(
    useCallback(
      () => connect(selectedProfileId ?? undefined),
      [connect, selectedProfileId],
    ),
  );

  const redacted = apiToken.trim() ? redactToken(apiToken) : null;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Connect Wise">
      <div ref={containerRef} className="space-y-4">
        {step === "token" ? (
          <>
            <p className="text-sm text-themed-muted">
              Paste a personal API token from your Wise account. Generate one
              in{" "}
              <a
                href="https://wise.com/settings/public-keys"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--color-primary)] hover:text-[var(--color-primary-hover)] inline-flex items-center gap-1"
              >
                Wise Settings
                <ExternalLink className="h-3 w-3" />
              </a>
              .
            </p>

            <div>
              <Input
                type="password"
                label="API Token"
                value={apiToken}
                onChange={(e) => setApiToken(e.target.value)}
                placeholder="Your Wise API token"
                autoComplete="off"
                revealable
              />
              {redacted && (
                <p className="mt-1.5 text-xs text-themed-dim">
                  Will connect using {redacted}
                </p>
              )}
            </div>

            <LiveModeToggle live={live} setLive={setLive} />

            <div className="flex justify-end gap-3 pt-2">
              <Button variant="secondary" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={submitToken}
                isLoading={isTesting}
                disabled={!apiToken.trim()}
              >
                {isTesting ? "Testing connection…" : "Test & Connect"}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-themed-muted">
              This token has access to multiple Wise business profiles.
              Choose which one to use for payouts.
            </p>

            <div
              role="radiogroup"
              aria-label="Wise business profile"
              className="space-y-2"
            >
              {profiles.map((p) => (
                <label
                  key={p.id}
                  className="flex items-center gap-3 rounded-lg border border-themed p-3 cursor-pointer"
                >
                  <input
                    type="radio"
                    name="wise-profile"
                    checked={selectedProfileId === p.id}
                    onChange={() => setSelectedProfileId(p.id)}
                  />
                  <span className="text-sm text-themed">
                    {p.name}{" "}
                    <span className="text-themed-dim">· {p.type}</span>
                  </span>
                </label>
              ))}
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setStep("token")}
              >
                Back
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={submitProfile}
                isLoading={isSelecting}
                disabled={selectedProfileId == null}
              >
                Use this profile
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

// ─── Shared Live-Mode Toggle ────────────────────────────────────────────────

interface LiveModeToggleProps {
  live: boolean;
  setLive: (v: boolean) => void;
}

function LiveModeToggle({ live, setLive }: LiveModeToggleProps) {
  const liveAllowed = APP_LIVE_MODE;

  const hint = useMemo(() => {
    if (!liveAllowed) {
      return "Live mode is disabled on this deployment. Credentials will test against the sandbox environment.";
    }
    return live
      ? "Using live credentials: real payouts will be processed."
      : "Using sandbox credentials: test only, no money moves.";
  }, [liveAllowed, live]);

  return (
    <div className="rounded-lg border border-themed p-3 space-y-2">
      <label
        htmlFor="live-mode-switch"
        className={`flex items-center justify-between select-none ${
          liveAllowed ? "cursor-pointer" : "cursor-not-allowed"
        }`}
      >
        <span className="flex items-center gap-2 text-sm text-themed">
          {live ? (
            <ShieldAlert className="h-4 w-4 text-[var(--color-warning)]" />
          ) : (
            <Loader2 className="h-4 w-4 text-themed-dim" />
          )}
          Live mode
        </span>
        <Toggle
          id="live-mode-switch"
          checked={live && liveAllowed}
          onChange={setLive}
          disabled={!liveAllowed}
          ariaLabel="Toggle live mode"
          tone="emerald"
        />
      </label>
      <p className="text-xs text-themed-dim">{hint}</p>
    </div>
  );
}
