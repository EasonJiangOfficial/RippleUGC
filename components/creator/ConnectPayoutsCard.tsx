"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

/**
 * ConnectPayoutsCard — creator-side settings card for connecting a Stripe
 * Express payout account, so RippleUGC can pay them directly when a brand's
 * pay cycle closes.
 *
 * FLAG GATING: the card fetches GET /api/creator/payout-account, which 404s
 * when STRIPE_CONNECT_ENABLED is off (server-only flag). On a 404 — or any
 * non-OK / non-creator response — the card renders NOTHING, so it is fully
 * invisible until the feature ships. There is no client flag; the gate is the
 * endpoint's 404.
 *
 * Flow: GET status → status badge + requirements summary → "Connect payouts"
 * (or "Continue onboarding") POSTs /api/creator/payout-account/onboarding and
 * redirects the whole window to the returned Stripe Express Account Link. On
 * return the user lands on /settings?stripe_connect=return|refresh; this card
 * re-fetches status on mount AND when that param is present (and on tab focus).
 */

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Clock,
  ExternalLink,
  Landmark,
  ShieldAlert,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Badge, type BadgeProps } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";
import {
  DEFAULT_PAYOUT_COUNTRY,
  SUPPORTED_PAYOUT_COUNTRIES,
  SUPPORTED_PAYOUT_COUNTRY_OPTIONS,
} from "@/lib/stripe/supported-countries";

// ─── Types (mirror GET /api/creator/payout-account) ──────────────────────────

type PayoutAccountStatus =
  | "NOT_STARTED"
  | "PENDING"
  | "RESTRICTED"
  | "READY"
  | "DISABLED";

interface PayoutAccountResponse {
  status: PayoutAccountStatus;
  /** null = no Stripe account yet (offer the country selector); else the stored,
   * immutable account country (ISO alpha-2). */
  country: string | null;
  payoutsEnabled: boolean;
  transfersActive: boolean;
  detailsSubmitted: boolean;
  disabledReason: string | null;
  requirementsCurrentlyDue: string[];
  requirementsPastDue: string[];
  externalAccountLast4: string | null;
}

// ─── Status → presentation ───────────────────────────────────────────────────

interface StatusPresentation {
  label: string;
  variant: BadgeProps["variant"];
  Icon: typeof CheckCircle2;
  description: string;
  /** Primary button label, or null when no action is offered (READY). */
  cta: string | null;
}

function presentationFor(status: PayoutAccountStatus): StatusPresentation {
  switch (status) {
    case "READY":
      return {
        label: "Ready",
        variant: "success",
        Icon: CheckCircle2,
        description:
          "Your payout account is verified. Brand payments will be sent straight to your bank when a pay cycle closes.",
        cta: null,
      };
    case "PENDING":
      return {
        label: "Pending verification",
        variant: "warning",
        Icon: Clock,
        description:
          "Stripe is verifying your details. This usually takes a few minutes but can take longer. You can add any missing info below.",
        cta: "Continue onboarding",
      };
    case "RESTRICTED":
      return {
        label: "Action needed",
        variant: "warning",
        Icon: ShieldAlert,
        description:
          "Stripe needs more information before you can be paid. Continue onboarding to resolve the outstanding requirements.",
        cta: "Continue onboarding",
      };
    case "DISABLED":
      return {
        label: "Disabled",
        variant: "error",
        Icon: AlertTriangle,
        description:
          "Payouts to this account are disabled. Continue onboarding to see what Stripe needs, or contact support.",
        cta: "Continue onboarding",
      };
    case "NOT_STARTED":
    default:
      return {
        label: "Not started",
        variant: "default",
        Icon: Banknote,
        description:
          "Connect a payout account to get paid directly when a brand closes a pay cycle. Stripe handles your bank details and identity verification — we never see them.",
        cta: "Connect payouts",
      };
  }
}

/** Human label for a Stripe requirement key (e.g. external_account). */
function humanizeRequirement(key: string): string {
  const tail = key.split(".").pop() ?? key;
  return tail
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

// ─── Component ────────────────────────────────────────────────────────────────

export function ConnectPayoutsCard() {
  const toast = useToast();
  const searchParams = useSearchParams();
  const returnParam = searchParams?.get("stripe_connect") ?? null;

  // `available` tri-state: null = still checking; false = flag off (404) so we
  // render nothing; true = the feature is live and we have data.
  const [available, setAvailable] = useState<boolean | null>(null);
  const [account, setAccount] = useState<PayoutAccountResponse | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  // The country chosen BEFORE the Express account is created. Only meaningful
  // while no account exists (account.country === null); immutable afterwards.
  const [selectedCountry, setSelectedCountry] =
    useState<string>(DEFAULT_PAYOUT_COUNTRY);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/creator/payout-account");
      if (res.status === 404 || res.status === 403) {
        // Flag off (404) or not a creator (403) — surface nothing.
        setAvailable(false);
        return;
      }
      if (!res.ok) {
        setAvailable(false);
        return;
      }
      const data = (await res.json()) as PayoutAccountResponse;
      setAccount(data);
      setAvailable(true);
    } catch {
      // Network error — keep the card hidden rather than show a broken shell.
      setAvailable(false);
    }
  }, []);

  // Initial load + refresh when returning from Stripe onboarding + on tab focus.
  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus, returnParam]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void fetchStatus();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [fetchStatus]);

  const startOnboarding = useCallback(async () => {
    if (isStarting) return;
    setIsStarting(true);
    try {
      // Send the chosen country ONLY on first creation (no account row yet). Once
      // an account exists its country is fixed, so we send no body and the server
      // just reuses it — this avoids a spurious immutability 409 on re-entry.
      const isFirstCreation = account?.country == null;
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
      if (!res.ok || typeof data.url !== "string") {
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : "Could not start payout onboarding",
        );
      }
      // Full-page redirect — Stripe hosts the Express onboarding flow.
      window.location.href = data.url;
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Could not start payout onboarding";
      toast.error(message);
      setIsStarting(false);
    }
  }, [isStarting, toast, account?.country, selectedCountry]);

  // Flag off / not a creator / error → render nothing (invisible surface).
  if (available === false) return null;

  // Still resolving availability → a quiet loading shell keeps layout stable.
  if (available === null || !account) {
    return (
      <GlassCard>
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] border border-themed text-[var(--color-success)] dark:text-[var(--color-success)]">
            <Landmark className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-themed">Payouts</h2>
        </div>
        <div className="flex justify-center py-6">
          <Spinner size="md" />
        </div>
      </GlassCard>
    );
  }

  const p = presentationFor(account.status);
  const dueRequirements = Array.from(
    new Set([
      ...account.requirementsPastDue,
      ...account.requirementsCurrentlyDue,
    ]),
  );

  return (
    <GlassCard>
      <div className="flex items-center gap-3 mb-6">
        <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] border border-themed text-[var(--color-success)] dark:text-[var(--color-success)]">
          <Landmark className="h-5 w-5" />
        </div>
        <h2 className="text-lg font-semibold text-themed">Payouts</h2>
        <Badge variant={p.variant} className="gap-1">
          <p.Icon className="h-3 w-3" />
          {p.label}
        </Badge>
      </div>

      <p className="text-sm text-themed-muted">{p.description}</p>

      {account.externalAccountLast4 && (
        <p className="mt-3 inline-flex items-center gap-2 text-sm text-themed">
          <Banknote className="h-4 w-4 text-themed-dim" />
          Bank account ending in
          <span className="font-medium tabular-nums">
            ····{account.externalAccountLast4}
          </span>
        </p>
      )}

      {dueRequirements.length > 0 && account.status !== "READY" && (
        <div className="mt-4 rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[var(--color-warning)]/10 p-3">
          <p className="text-xs font-medium text-[var(--color-warning)]">
            Stripe still needs:
          </p>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {dueRequirements.map((req) => (
              <li key={req}>
                <Badge variant="warning" className="text-[11px]">
                  {humanizeRequirement(req)}
                </Badge>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Country selector — shown ONLY before the Express account is created
          (account.country === null). Payout country is immutable after setup. */}
      {account.country === null && (
        <div className="mt-5">
          <label
            htmlFor="payout-country"
            className="text-sm text-themed-muted mb-1.5 block"
          >
            Country where you live (or where your business is registered)
          </label>
          <Select value={selectedCountry || "__empty__"} onValueChange={(v) => setSelectedCountry(v)} disabled={isStarting}>
            <SelectTrigger className="glass-input w-full px-4 py-2.5 text-sm rounded-xl sm:max-w-xs" id="payout-country">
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
          <p className="mt-1.5 text-xs text-themed-dim">
            The country where you reside, or where your business is legally
            established — not necessarily your bank&apos;s country. You&apos;re
            paid in USD and Stripe converts to your local currency at payout.
            Clicking Connect creates your account and this country{" "}
            <span className="font-medium">can&apos;t be changed afterward</span>.
          </p>
        </div>
      )}

      {/* Locked country, once an account exists. */}
      {account.country !== null && (
        <p className="mt-3 text-xs text-themed-dim">
          Payout country:{" "}
          <span className="font-medium text-themed">
            {SUPPORTED_PAYOUT_COUNTRIES[
              account.country as keyof typeof SUPPORTED_PAYOUT_COUNTRIES
            ] ?? account.country}
          </span>
        </p>
      )}

      {p.cta && (
        <div className="mt-5">
          <Button
            variant="primary"
            size="sm"
            onClick={startOnboarding}
            isLoading={isStarting}
          >
            <ExternalLink className="h-4 w-4 mr-1.5" />
            {p.cta}
          </Button>
        </div>
      )}
    </GlassCard>
  );
}
