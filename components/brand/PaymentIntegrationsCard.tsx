"use client";

/**
 * PaymentIntegrationsCard — brand-side settings UI for connecting PayPal
 * and Wise payout integrations. Brand owner pastes credentials; we test
 * the connection, encrypt + store on success, and display connection
 * status with a live/sandbox badge.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  ArrowRightLeft,
  CheckCircle2,
  CreditCard,
  ExternalLink,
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

// ─── Types ──────────────────────────────────────────────────────────────────

interface ProviderStatus {
  connected: boolean;
  live: boolean;
  accountEmail?: string;
  profileName?: string;
  lastTestedAt: string | null;
  lastError: string | null;
  // PayPal-specific OAuth fields
  flow?: "MANUAL" | "OAUTH";
  merchantId?: string;
  permissionsGranted?: boolean;
  onboardingComplete?: boolean;
}

interface IntegrationsResponse {
  paypal: ProviderStatus | null;
  wise: ProviderStatus | null;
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

const DEBOUNCE_MS = 3000;

/**
 * Payout integrations are not live yet (owner: "grey out the wise and
 * paypal payouts thing, it doesnt work yet"). While false, the card renders
 * greyed out with a Coming soon badge, makes NO integration fetches, and
 * every control is inert. Flip to true when payouts ship.
 */
const PAYOUT_INTEGRATIONS_ENABLED = false;

// ─── Main Component ─────────────────────────────────────────────────────────

export function PaymentIntegrationsCard() {
  const toast = useToast();
  const [isLoading, setIsLoading] = useState(true);
  const [integrations, setIntegrations] = useState<IntegrationsResponse>({
    paypal: null,
    wise: null,
  });
  const [openModal, setOpenModal] = useState<"paypal" | "wise" | null>(null);
  const [isStartingPaypalOAuth, setIsStartingPaypalOAuth] = useState(false);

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

  useEffect(() => {
    // Coming-soon gate: no point loading connection status for a surface
    // the brand cannot use yet.
    if (!PAYOUT_INTEGRATIONS_ENABLED) {
      setIsLoading(false);
      return;
    }
    loadIntegrations().finally(() => setIsLoading(false));
  }, [loadIntegrations]);

  const handlePaypalConnected = useCallback(
    (accountEmail?: string) => {
      setIntegrations((prev) => ({
        ...prev,
        paypal: {
          connected: true,
          live: prev.paypal?.live ?? false,
          accountEmail,
          lastTestedAt: new Date().toISOString(),
          lastError: null,
        },
      }));
      loadIntegrations();
    },
    [loadIntegrations],
  );

  const handleWiseConnected = useCallback(
    (profileName?: string) => {
      setIntegrations((prev) => ({
        ...prev,
        wise: {
          connected: true,
          live: prev.wise?.live ?? false,
          profileName,
          lastTestedAt: new Date().toISOString(),
          lastError: null,
        },
      }));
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
        setIntegrations((prev) => ({ ...prev, [provider]: null }));
        toast.success(`${label} disconnected`);
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : "Failed to disconnect";
        toast.error(message);
      }
    },
    [toast],
  );

  if (!PAYOUT_INTEGRATIONS_ENABLED) {
    return (
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <Link2 className="h-5 w-5 text-violet-500 dark:text-violet-400" />
          <h2 className="text-base font-semibold text-themed">
            Payment Integrations
          </h2>
          <Badge variant="glass">Coming soon</Badge>
        </div>
        {/* Greyed-out, fully inert preview of the providers — visible so
            brands know automated payouts are on the way, but nothing here
            is clickable and no integration calls are made. */}
        <div
          aria-disabled
          className="pointer-events-none select-none opacity-50"
        >
          <p className="text-sm text-themed-muted mb-5">
            Connect your payout provider accounts to send creator payments
            directly from the app. Credentials are encrypted at rest.
          </p>
          <div className="space-y-3">
            {(
              [
                ["PayPal", CreditCard],
                ["Wise", ArrowRightLeft],
              ] as const
            ).map(([name, Icon]) => (
              <div
                key={name}
                className="flex items-center gap-3 rounded-xl border border-themed px-4 py-3"
              >
                <Icon className="h-5 w-5 text-themed-dim shrink-0" />
                <p className="text-sm font-medium text-themed">{name}</p>
                <span className="ml-auto text-xs text-themed-dim">
                  Not available yet
                </span>
              </div>
            ))}
          </div>
        </div>
        <p className="mt-4 text-xs text-themed-dim">
          Automated PayPal and Wise payouts are not live yet. Until then,
          record payouts manually from the pay cycle drilldown.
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

        {isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner size="md" />
          </div>
        ) : (
          <div className="space-y-3">
            <ProviderRow
              provider="paypal"
              name="PayPal"
              description={
                PAYPAL_OAUTH_ENABLED
                  ? "Connect your PayPal business account in one click"
                  : "PayPal REST API (client credentials)"
              }
              Icon={CreditCard}
              iconClass="text-blue-500 dark:text-blue-400"
              iconBg="bg-blue-500/10"
              status={integrations.paypal}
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

            <ProviderRow
              provider="wise"
              name="Wise"
              description="Wise Business API (personal token)"
              Icon={ArrowRightLeft}
              iconClass="text-emerald-500 dark:text-emerald-400"
              iconBg="bg-emerald-500/10"
              status={integrations.wise}
              onConnect={() => setOpenModal("wise")}
              onDisconnect={() => handleDisconnect("wise")}
            />
          </div>
        )}
      </GlassCard>

      <PayPalConnectModal
        isOpen={openModal === "paypal"}
        onClose={() => setOpenModal(null)}
        onConnected={(email) => {
          handlePaypalConnected(email);
          setOpenModal(null);
        }}
      />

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

// ─── Provider Row ───────────────────────────────────────────────────────────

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
                hasError ? "text-red-500 dark:text-red-400" : "text-themed-dim"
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
        <div className="flex items-start gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-3">
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-amber-500" />
          <div className="flex-1 min-w-0">
            <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
              Complete PayPal onboarding to enable payouts
            </p>
            <p className="text-[11px] text-amber-700/80 dark:text-amber-300/80 mt-0.5">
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

// ─── Connect-Modal Shared Hook ──────────────────────────────────────────────

function useDebouncedSubmit(submit: () => Promise<void>, delay = DEBOUNCE_MS) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const lastSubmitRef = useRef(0);

  const run = useCallback(async () => {
    const now = Date.now();
    if (now - lastSubmitRef.current < delay) {
      return;
    }
    lastSubmitRef.current = now;
    setIsSubmitting(true);
    try {
      await submit();
    } finally {
      setIsSubmitting(false);
    }
  }, [submit, delay]);

  return { isSubmitting, run };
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

  const { isSubmitting, run } = useDebouncedSubmit(submit);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Connect PayPal">
      <div className="space-y-4">
        <p className="text-sm text-themed-muted">
          Paste your PayPal REST API client credentials. Find them in the{" "}
          <a
            href="https://developer.paypal.com/dashboard/applications"
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-500 hover:text-blue-400 inline-flex items-center gap-1"
          >
            PayPal Developer Dashboard
            <ExternalLink className="h-3 w-3" />
          </a>
          .
        </p>

        <div>
          <label className="text-sm text-themed-muted mb-1.5 block">
            Client ID
          </label>
          <Input
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="AY1234..."
            autoComplete="off"
          />
        </div>

        <div>
          <label className="text-sm text-themed-muted mb-1.5 block">
            Client Secret
          </label>
          <Input
            type="password"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            placeholder="EN1234..."
            autoComplete="off"
          />
        </div>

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
  const [apiToken, setApiToken] = useState("");
  const [live, setLive] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setApiToken("");
      setLive(false);
    }
  }, [isOpen]);

  const submit = useCallback(async () => {
    if (!apiToken.trim()) {
      toast.error("API token is required");
      return;
    }
    try {
      const res = await fetch("/api/brand/integrations/wise", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiToken: apiToken.trim(),
          live,
        }),
      });
      const data = await res.json().catch(() => ({}));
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
  }, [apiToken, live, onConnected, toast]);

  const { isSubmitting, run } = useDebouncedSubmit(submit);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Connect Wise">
      <div className="space-y-4">
        <p className="text-sm text-themed-muted">
          Paste a personal API token from your Wise account. Generate one in{" "}
          <a
            href="https://wise.com/settings/public-keys"
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-500 hover:text-blue-400 inline-flex items-center gap-1"
          >
            Wise Settings
            <ExternalLink className="h-3 w-3" />
          </a>
          .
        </p>

        <div>
          <label className="text-sm text-themed-muted mb-1.5 block">
            API Token
          </label>
          <Input
            type="password"
            value={apiToken}
            onChange={(e) => setApiToken(e.target.value)}
            placeholder="Your Wise API token"
            autoComplete="off"
          />
        </div>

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
            disabled={!apiToken.trim()}
          >
            Test & Connect
          </Button>
        </div>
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
            <ShieldAlert className="h-4 w-4 text-amber-500" />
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
