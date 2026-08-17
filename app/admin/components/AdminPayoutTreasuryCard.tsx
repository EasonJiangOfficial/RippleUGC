"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * Admin "Payout treasury" card — READ-ONLY status for Ripple's OWN Wise/
 * PayPal payout credentials.
 *
 * Owner decision 2026-07-23: credentials are ENVIRONMENT VARIABLES only —
 * no database storage, no admin write form. This card can only ever show
 * configured/not-configured (presence, never any part of the value) and run
 * a live "Verify" call per provider. There is no input field anywhere on
 * this card, by design — pasting a key here is not possible because the
 * backing routes have no write path.
 *
 * These are RIPPLE'S OWN treasury accounts, used to pay creators OUT OF
 * escrow once the disbursement router (a later unit) is wired — NOT a
 * brand's connected Wise/PayPal credentials (unrelated to this card).
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Card } from "@/components/shadcn/card";
import {
  Landmark,
  CheckCircle2,
  XCircle,
  ShieldCheck,

} from "lucide-react";
import {
  readAdminApiResponse,
  describeAdminApiError,
} from "@/lib/admin/api-fetch";

// ─── Response shapes (mirrors the API routes) ────────────────────────────────

type EnvironmentMode = "sandbox" | "live";

/** M19: the REAL environment a call would hit, not the raw configured env
 * var — the app-wide PAYMENT_MODE gate can silently downgrade a configured
 * "live" credential to sandbox (see lib/payout/platform-credentials.ts). */
interface EffectiveModeInfo {
  requestedMode: EnvironmentMode;
  effectiveMode: EnvironmentMode;
  gated: boolean;
}

interface StatusResponse {
  wise: { configured: boolean } & EffectiveModeInfo;
  paypal: { configured: boolean } & EffectiveModeInfo;
}

type Provider = "WISE" | "PAYPAL";

interface VerifyResponse {
  provider: Provider;
  configured: boolean;
  status?: "VERIFIED" | "FAILED";
  error?: string;
  balance?: { currency: string; availableUsd: number };
}

interface VerifyState {
  loading: boolean;
  result: VerifyResponse | null;
  error: string | null;
}

const INITIAL_VERIFY_STATE: VerifyState = {
  loading: false,
  result: null,
  error: null,
};

// ─── Sub-components ───────────────────────────────────────────────────────────

function ConfiguredBadge({ configured }: { configured: boolean }) {
  return configured ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] px-2.5 py-1 text-xs font-medium text-[var(--color-success)]">
      <CheckCircle2 className="h-3.5 w-3.5" />
      Configured
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-secondary)] px-2.5 py-1 text-xs font-medium text-themed-muted">
      <XCircle className="h-3.5 w-3.5" />
      Not configured
    </span>
  );
}

/**
 * M19: shows the REAL environment ("effective") a call would hit, not just
 * the configured/requested one. When the app-wide PAYMENT_MODE gate has
 * downgraded a "live"-intent credential to sandbox, that mismatch is called
 * out explicitly in an amber warning line — never silently just "Sandbox".
 */
function ModeLine({ info }: { info: EffectiveModeInfo }) {
  const label = (m: EnvironmentMode) => (m === "live" ? "Live" : "Sandbox");
  return (
    <p className="text-xs text-themed-muted">
      Mode: <span className="font-medium text-themed">{label(info.effectiveMode)}</span>
      {info.gated && (
        <span className="text-[var(--color-warning)]">
          {" "}
          — requested {label(info.requestedMode)}, actually contacted{" "}
          {label(info.effectiveMode)} (app-wide{" "}
          <code className="rounded bg-[var(--surface-secondary)] px-1 py-0.5">
            PAYMENT_MODE
          </code>{" "}
          gate)
        </span>
      )}
    </p>
  );
}

function ProviderRow({
  label,
  envHint,
  configured,
  extra,
  verify,
  onVerify,
}: {
  label: string;
  envHint: string;
  configured: boolean;
  extra?: ReactNode;
  verify: VerifyState;
  onVerify: () => void;
}) {
  return (
    <div className="rounded-xl border border-themed p-4 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-themed">{label}</p>
          <p className="text-xs text-themed-muted font-mono">{envHint}</p>
        </div>
        <ConfiguredBadge configured={configured} />
      </div>

      {extra}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <button
          type="button"
          onClick={onVerify}
          disabled={!configured || verify.loading}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-fill)] px-3 py-1.5 text-xs font-medium text-[var(--accent-fill-label)] transition-colors hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
        >
          {verify.loading ? (
            <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
          ) : (
            <ShieldCheck className="h-3.5 w-3.5" />
          )}
          {verify.loading ? "Verifying…" : "Verify"}
        </button>

        {verify.error && (
          <span className="text-xs text-[var(--color-danger)] dark:text-[var(--color-danger)]">
            {verify.error}
          </span>
        )}

        {verify.result?.status === "VERIFIED" && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--color-success)]">
            <CheckCircle2 className="h-3.5 w-3.5" />
            Verified
            {verify.result.balance && (
              <span className="font-normal text-themed-muted">
                — {verify.result.balance.currency}{" "}
                {verify.result.balance.availableUsd.toFixed(2)} available
              </span>
            )}
          </span>
        )}

        {verify.result?.status === "FAILED" && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--color-danger)] dark:text-[var(--color-danger)]">
            <XCircle className="h-3.5 w-3.5" />
            Failed — {verify.result.error}
          </span>
        )}
      </div>
    </div>
  );
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function AdminPayoutTreasuryCard() {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [wiseVerify, setWiseVerify] = useState<VerifyState>(INITIAL_VERIFY_STATE);
  const [paypalVerify, setPaypalVerify] = useState<VerifyState>(INITIAL_VERIFY_STATE);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/payout-treasury");
      const data = await readAdminApiResponse<StatusResponse>(res);
      if (data) {
        setStatus(data);
        setLoadError(null);
      }
    } catch (err) {
      setLoadError(describeAdminApiError(err));
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const runVerify = useCallback(async (provider: Provider) => {
    const setVerify = provider === "WISE" ? setWiseVerify : setPaypalVerify;
    setVerify({ loading: true, result: null, error: null });
    try {
      const res = await fetch("/api/admin/payout-treasury/verify", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // Required by the route (CSRF hardening, L1) — only same-origin
          // fetch/XHR can set a custom header; a cross-site form POST cannot.
          "X-Requested-With": "XMLHttpRequest",
        },
        body: JSON.stringify({ provider }),
      });
      const data = await readAdminApiResponse<VerifyResponse>(res);
      setVerify({ loading: false, result: data, error: null });
    } catch (err) {
      setVerify({ loading: false, result: null, error: describeAdminApiError(err) });
    }
  }, []);

  return (
    <Card className="p-5 space-y-4">
      <div className="flex items-start gap-3 border-b border-themed pb-4">
        <span
          className="flex h-9 w-9 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)]"
          aria-hidden
        >
          <Landmark className="h-4 w-4 text-[var(--color-success)]" />
        </span>
        <div>
          <h3 className="text-base font-semibold text-themed">Payout treasury</h3>
          <p className="text-xs text-themed-muted">
            Ripple&apos;s own Wise and PayPal accounts — used to pay creators
            out of escrow, not a brand&apos;s connected credentials.
          </p>
        </div>
      </div>

      {loadError && (
        <div
          role="alert"
          className="rounded-lg bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-3 py-2 text-sm text-[var(--color-danger)] dark:text-[var(--color-danger)]"
        >
          {loadError}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <ProviderRow
          label="Wise"
          envHint="PLATFORM_WISE_API_TOKEN + PLATFORM_WISE_PROFILE_ID"
          configured={status?.wise.configured ?? false}
          extra={status ? <ModeLine info={status.wise} /> : undefined}
          verify={wiseVerify}
          onVerify={() => runVerify("WISE")}
        />
        <ProviderRow
          label="PayPal"
          envHint="PLATFORM_PAYPAL_CLIENT_ID + PLATFORM_PAYPAL_CLIENT_SECRET"
          configured={status?.paypal.configured ?? false}
          extra={status ? <ModeLine info={status.paypal} /> : undefined}
          verify={paypalVerify}
          onVerify={() => runVerify("PAYPAL")}
        />
      </div>

      <p className="text-xs leading-relaxed text-themed-muted border-t border-themed pt-3">
        Credentials are environment variables only — there is no field here to
        paste a key. Set the five{" "}
        <code className="rounded bg-[var(--surface-secondary)] px-1 py-0.5">
          PLATFORM_WISE_*
        </code>{" "}
        /{" "}
        <code className="rounded bg-[var(--surface-secondary)] px-1 py-0.5">
          PLATFORM_PAYPAL_*
        </code>{" "}
        vars on <span className="font-medium text-themed">both</span> the
        Railway worker and the Vercel web app, then redeploy each — this card
        only reports what&apos;s configured and lets you Verify it live.
        Rotating a credential means updating the env var and redeploying both
        runtimes.
      </p>
    </Card>
  );
}
