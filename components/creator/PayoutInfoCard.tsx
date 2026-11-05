"use client";

/**
 * PayoutInfoCard — creator-facing "How you get paid" editor, scoped to a
 * single brand: Bank (Stripe) / PayPal / Wise.
 *
 * Owner directive (2026-07-23): "The creator on their end should be able to
 * set up their payment method. On the brand side it shouldn't be set. It
 * should be set on the creator side." This card is the ONE place that
 * choice is made — the brand's roster (components/brand/PaymentsCreatorRoster.tsx)
 * now only ever displays it read-only.
 *
 * Composes THREE existing, unmodified server surfaces rather than owning new
 * money-config logic:
 *  - GET/POST/DELETE /api/creator/brand-payout-info/[brandId] — the PayPal/
 *    Wise PAYEE IDENTITY (CreatorPayoutInfo: email / payment link), unchanged.
 *  - GET/PATCH /api/creator/payout-rail/[brandId] — the creator-scoped write
 *    path for BrandMembership.payoutRailOverride (which automatic lane, if
 *    any, this brand's cycle close uses for this creator). PayPal has no
 *    automatic lane — choosing PayPal PATCHes rail:null.
 *  - GET /api/creator/payout-account — the creator's Stripe Connect account
 *    status (global, one per creator across every brand — NOT re-implemented
 *    here; onboarding itself stays on components/creator/ConnectPayoutsCard.tsx
 *    at /settings, this card only links out to it).
 *
 * "Switch takes effect next cycle" is not new logic: the close reads
 * BrandMembership.payoutRailOverride live, so a switch here is simply picked
 * up by whichever cycle closes next — exactly the existing rail-resolution
 * semantics (lib/payout/rail-resolution.ts), unchanged.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import {
  DollarSign,
  Mail,
  Link as LinkIcon,
  Trash2,
  ChevronDown,
  Landmark,
  ExternalLink,
  Info,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { SelectField } from "@/components/ui/SelectField";
import { useToast } from "@/lib/toast-context";
import {
  AVAILABLE_PAYOUT_CURRENCIES,
  BANK_DETAIL_PAYOUT_CURRENCIES,
  DEFAULT_PAYOUT_CURRENCY,
  classifyPayoutCurrency,
} from "@/lib/payout/payout-currencies";

export interface PayoutInfoCardProps {
  brandId: string;
  brandName: string;
}

type PayoutMethod = "STRIPE_CONNECT" | "PAYPAL" | "WISE";

interface PayoutInfoResponse {
  brandId: string;
  brandName: string;
  method: "PAYPAL" | "WISE" | null;
  details: {
    paypalEmail?: string;
    wiseEmail?: string;
    wisePaymentLink?: string;
    /** Absent for every creator who hasn't chosen one — which means USD. */
    wisePayoutCurrency?: string;
  } | null;
  acceptedMethods?: ("PAYPAL" | "WISE")[];
  defaultMethod?: "PAYPAL" | "WISE" | null;
}

interface RailResponse {
  rail: "STRIPE_CONNECT" | "WISE" | null;
}

/** Subset of GET /api/creator/payout-account this card needs. */
interface StripeAccountStatus {
  status: "NOT_STARTED" | "PENDING" | "RESTRICTED" | "DISABLED" | "READY";
  payoutsEnabled: boolean;
}

const WISE_LINK_PATTERN = /^https:\/\/wise\.com\/pay\/me\/[A-Za-z0-9._-]+\/?$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const METHOD_LABEL: Record<PayoutMethod, string> = {
  STRIPE_CONNECT: "Bank (Stripe)",
  PAYPAL: "PayPal",
  WISE: "Wise",
};

const STRIPE_STATUS_COPY: Record<StripeAccountStatus["status"], string> = {
  NOT_STARTED: "Not started",
  PENDING: "Pending verification",
  RESTRICTED: "Action needed",
  DISABLED: "Disabled",
  READY: "Verified",
};

async function responseErrorMessage(res: Response, fallback: string): Promise<string> {
  const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof data?.error === "string" ? data.error : `${fallback} (${res.status})`;
}

export function PayoutInfoCard({ brandId, brandName }: PayoutInfoCardProps) {
  const { success, error: showError } = useToast();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const [method, setMethod] = useState<PayoutMethod>("PAYPAL");
  const [paypalEmail, setPaypalEmail] = useState("");
  const [wiseEmail, setWiseEmail] = useState("");
  const [wiseLink, setWiseLink] = useState("");
  // The DELIVERY currency. Defaults to USD and is never required — a creator who
  // never touches this control saves the exact same payload they always have,
  // because the USD default is stripped before the request is built.
  const [wiseCurrency, setWiseCurrency] = useState<string>(DEFAULT_PAYOUT_CURRENCY);

  const [savedMethod, setSavedMethod] = useState<PayoutMethod | null>(null);
  const [acceptedMethods, setAcceptedMethods] = useState<("PAYPAL" | "WISE")[]>([]);
  const [stripeAvailable, setStripeAvailable] = useState(false);
  const [stripeStatus, setStripeStatus] = useState<StripeAccountStatus["status"] | null>(null);
  const [stripeReady, setStripeReady] = useState(false);

  const loadInfo = useCallback(async () => {
    setLoading(true);
    try {
      const [infoRes, railRes, stripeRes] = await Promise.all([
        fetch(`/api/creator/brand-payout-info/${encodeURIComponent(brandId)}`, {
          cache: "no-store",
        }),
        fetch(`/api/creator/payout-rail/${encodeURIComponent(brandId)}`, {
          cache: "no-store",
        }),
        fetch("/api/creator/payout-account", { cache: "no-store" }),
      ]);

      if (!infoRes.ok) throw new Error(`Failed to load (${infoRes.status})`);
      const data = (await infoRes.json()) as PayoutInfoResponse;
      const accepted = data.acceptedMethods ?? [];
      setAcceptedMethods(accepted);
      setPaypalEmail(data.details?.paypalEmail ?? "");
      setWiseEmail(data.details?.wiseEmail ?? "");
      setWiseLink(data.details?.wisePaymentLink ?? "");
      // Upper-cased, as classifyPayoutCurrency and the API read it, so a
      // stored "gbp" matches the GBP option.
      setWiseCurrency(data.details?.wisePayoutCurrency?.trim().toUpperCase() || DEFAULT_PAYOUT_CURRENCY);

      // Rail read is best-effort: a non-OK read (e.g. a transient error) just
      // means "no automatic rail known" — never blocks the rest of the card.
      const rail: "STRIPE_CONNECT" | "WISE" | null = railRes.ok
        ? ((await railRes.json()) as RailResponse).rail
        : null;

      // 404 = the global Stripe Connect flag is off (or this account isn't
      // creator-capable) — an EXPECTED "unavailable" case, not an error.
      const stripeIsAvailable = stripeRes.ok;
      setStripeAvailable(stripeIsAvailable);
      if (stripeIsAvailable) {
        const stripeData = (await stripeRes.json()) as StripeAccountStatus;
        setStripeStatus(stripeData.status);
        setStripeReady(stripeData.payoutsEnabled);
      } else {
        setStripeStatus(null);
        setStripeReady(false);
      }

      // Priority mirrors the server-side derivation the brand's read-only
      // roster display uses: STRIPE_CONNECT rail > WISE rail > saved PayPal/
      // Wise identity (covers PayPal, which has no rail at all).
      const effective: PayoutMethod | null =
        rail === "STRIPE_CONNECT" ? "STRIPE_CONNECT" : rail === "WISE" ? "WISE" : data.method;
      setSavedMethod(effective);

      if (effective) {
        setMethod(effective);
      } else {
        const preferred: PayoutMethod | null =
          data.defaultMethod ?? (stripeIsAvailable ? "STRIPE_CONNECT" : accepted[0]) ?? null;
        if (preferred) setMethod(preferred);
      }
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to load payout info");
    } finally {
      setLoading(false);
    }
  }, [brandId, showError]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const validationError = useMemo((): string | null => {
    if (method === "STRIPE_CONNECT") return null;
    if (method === "PAYPAL") {
      if (!paypalEmail.trim()) return "PayPal email is required";
      if (!EMAIL_PATTERN.test(paypalEmail.trim())) return "Invalid PayPal email";
      return null;
    }
    // WISE
    const hasEmail = wiseEmail.trim().length > 0;
    const hasLink = wiseLink.trim().length > 0;
    if (!hasEmail && !hasLink) return "Wise requires an email or a payment link";
    if (hasEmail && !EMAIL_PATTERN.test(wiseEmail.trim())) return "Invalid Wise email";
    if (hasLink && !WISE_LINK_PATTERN.test(wiseLink.trim())) {
      return "Payment link must look like https://wise.com/pay/me/yourname";
    }
    return null;
  }, [method, paypalEmail, wiseEmail, wiseLink]);

  /**
   * The currency refusal, kept OUT of `validationError` on purpose. A missing
   * Wise email is the creator doing something wrong; picking EUR is the creator
   * doing something reasonable that we can't support. It gets its own calm
   * callout with a one-click way out, not a red error line — but it still blocks
   * Save, because the alternative is storing a currency that can only fail at
   * payout time. Same `classifyPayoutCurrency` the API enforces, so the form can
   * never disagree with the server about what's acceptable.
   */
  const currencyIssue = useMemo((): string | null => {
    if (method !== "WISE") return null;
    if (wiseCurrency === DEFAULT_PAYOUT_CURRENCY) return null;
    const verdict = classifyPayoutCurrency(wiseCurrency);
    return verdict.ok ? null : verdict.message;
  }, [method, wiseCurrency]);

  const patchRail = useCallback(
    (rail: "STRIPE_CONNECT" | "WISE" | null) =>
      fetch(`/api/creator/payout-rail/${encodeURIComponent(brandId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rail }),
      }),
    [brandId],
  );

  const handleSave = useCallback(async () => {
    if (validationError) {
      showError(validationError);
      return;
    }
    if (currencyIssue) {
      showError(currencyIssue);
      return;
    }
    setSaving(true);
    try {
      if (method === "STRIPE_CONNECT") {
        const res = await patchRail("STRIPE_CONNECT");
        if (!res.ok) {
          throw new Error(await responseErrorMessage(res, "Failed to save"));
        }
      } else {
        const details =
          method === "PAYPAL"
            ? { paypalEmail: paypalEmail.trim() }
            : {
                ...(wiseEmail.trim() ? { wiseEmail: wiseEmail.trim() } : {}),
                ...(wiseLink.trim() ? { wisePaymentLink: wiseLink.trim() } : {}),
                // Sent ONLY when the creator actually moved off USD. This is the
                // regression guarantee for the ~all existing creators: leave the
                // control alone and the request body is byte-identical to the one
                // this form has always sent — the new key never appears.
                ...(wiseCurrency !== DEFAULT_PAYOUT_CURRENCY
                  ? { wisePayoutCurrency: wiseCurrency }
                  : {}),
              };

        const infoRes = await fetch("/api/creator/brand-payout-info", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ brandId, method, details }),
        });
        if (!infoRes.ok) {
          throw new Error(await responseErrorMessage(infoRes, "Failed to save"));
        }

        // PayPal has no automatic lane (rail:null); Wise enables it. Clears
        // any prior Stripe/Wise rail when switching TO PayPal.
        const railRes = await patchRail(method === "WISE" ? "WISE" : null);
        if (!railRes.ok) {
          throw new Error(
            await responseErrorMessage(
              railRes,
              "Saved your details, but couldn't update how you're routed",
            ),
          );
        }
      }

      setSavedMethod(method);
      success("Payout method saved");
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to save payout info");
    } finally {
      setSaving(false);
    }
  }, [brandId, method, paypalEmail, wiseEmail, wiseLink, wiseCurrency, validationError, currencyIssue, patchRail, success, showError]);

  const handleRemove = useCallback(async () => {
    setRemoving(true);
    try {
      if (savedMethod === "STRIPE_CONNECT") {
        const res = await patchRail(null);
        if (!res.ok) throw new Error(`Failed to remove (${res.status})`);
      } else {
        const res = await fetch(
          `/api/creator/brand-payout-info/${encodeURIComponent(brandId)}`,
          { method: "DELETE" },
        );
        if (!res.ok) throw new Error(`Failed to remove (${res.status})`);
        // Safety: a legacy WISE identity could exist alongside a stale rail —
        // clear it too so "removed" is unambiguous. Best-effort; a failure
        // here doesn't undo the identity delete that already succeeded.
        await patchRail(null).catch(() => {});
      }
      setSavedMethod(null);
      setPaypalEmail("");
      setWiseEmail("");
      setWiseLink("");
      setWiseCurrency(DEFAULT_PAYOUT_CURRENCY);
      success("Payout info removed");
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to remove payout info");
    } finally {
      setRemoving(false);
    }
  }, [brandId, savedMethod, patchRail, success, showError]);

  const availableMethods = useMemo<PayoutMethod[]>(
    () => [...(stripeAvailable ? (["STRIPE_CONNECT"] as const) : []), ...acceptedMethods],
    [stripeAvailable, acceptedMethods],
  );
  const canShowMultiple = availableMethods.length > 1;
  const onlyMethod = !canShowMultiple && availableMethods.length === 1 ? availableMethods[0] : null;
  const noMethodsAvailable = !loading && availableMethods.length === 0;

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: "spring", stiffness: 220, damping: 28 }}
    >
      <GlassCard>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-3 w-full text-left"
          aria-expanded={expanded}
        >
          <DollarSign className="h-5 w-5 text-[var(--color-success)]" />
          <h2 className="text-heading-3 text-themed">
            How you get paid: {brandName}
          </h2>
          {savedMethod && (
            <Badge variant="success" className="ml-auto">
              {METHOD_LABEL[savedMethod]} on file
            </Badge>
          )}
          <ChevronDown
            className={`h-4 w-4 text-themed-dim transition-transform ${
              savedMethod ? "" : "ml-auto"
            } ${expanded ? "rotate-180" : ""}`}
          />
        </button>

        <AnimatePresence initial={false}>
          {expanded && (
            <motion.div
              key="payout-body"
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden"
            >
              <div className="pt-4 mt-4 border-t border-themed">
                <p className="mb-5 text-body text-themed-muted">
                  Choose how {brandName} pays you. Switching takes effect for
                  your next pay cycle, only visible to this brand.
                </p>

                {loading ? (
                  <div className="flex items-center justify-center py-6">
                    <Spinner />
                  </div>
                ) : noMethodsAvailable ? (
                  <p className="py-2 text-body italic text-themed-muted">
                    {/* A JSX text child's LEADING whitespace is trimmed, so a
                        bare "{brandName} hasn't…" here silently swallows the
                        space right after the expression (pinned bug, fixed
                        while adding Stripe as a method) — an explicit {" "}
                        keeps it. */}
                    {brandName}
                    {" "}
                    hasn&apos;t configured a payout method yet. Check back
                    once they do.
                  </p>
                ) : (
                  <div className="space-y-5">
                    {/* Method selector — only shown when more than one method
                        is available (Stripe is a global creator flag; PayPal/
                        Wise depend on what this brand has connected). */}
                    {canShowMultiple && (
                      <div className="flex gap-2">
                        {stripeAvailable && (
                          <MethodRadio
                            label="Bank (Stripe)"
                            value="STRIPE_CONNECT"
                            current={method}
                            onSelect={setMethod}
                          />
                        )}
                        {acceptedMethods.includes("PAYPAL") && (
                          <MethodRadio
                            label="PayPal"
                            value="PAYPAL"
                            current={method}
                            onSelect={setMethod}
                          />
                        )}
                        {acceptedMethods.includes("WISE") && (
                          <MethodRadio
                            label="Wise"
                            value="WISE"
                            current={method}
                            onSelect={setMethod}
                          />
                        )}
                      </div>
                    )}

                    {onlyMethod && (
                      <p className="text-body-sm text-themed-muted">
                        {brandName} pays creators via{" "}
                        <span className="font-semibold text-themed">
                          {METHOD_LABEL[onlyMethod]}
                        </span>
                        .
                      </p>
                    )}

                    {/* Fields — per method */}
                    {method === "STRIPE_CONNECT" ? (
                      <div className="space-y-3">
                        <div className="flex items-center gap-2">
                          <Landmark className="h-4 w-4 text-themed-dim" />
                          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                            Stripe status
                          </span>
                          <Badge
                            variant={
                              stripeReady
                                ? "success"
                                : stripeStatus === "RESTRICTED" || stripeStatus === "DISABLED"
                                  ? "error"
                                  : "warning"
                            }
                          >
                            {stripeStatus ? STRIPE_STATUS_COPY[stripeStatus] : "Not started"}
                          </Badge>
                        </div>
                        {!stripeReady && (
                          <Link
                            href="/settings"
                            className="inline-flex items-center gap-1.5 text-body-sm font-medium text-[var(--link)] underline-offset-2 hover:underline"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            {stripeStatus && stripeStatus !== "NOT_STARTED"
                              ? "Continue Stripe setup in Settings"
                              : "Set up Stripe in Settings"}
                          </Link>
                        )}
                        <p className="text-body-sm text-themed-muted">
                          Stripe handles your bank details and identity
                          verification. {brandName} never sees them.
                        </p>
                      </div>
                    ) : method === "PAYPAL" ? (
                      <div className="space-y-2">
                        <label className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                          PayPal email
                        </label>
                        <Input
                          icon={Mail}
                          type="email"
                          placeholder="you@example.com"
                          value={paypalEmail}
                          onChange={(e) => setPaypalEmail(e.target.value)}
                          autoComplete="email"
                        />
                      </div>
                    ) : (
                      <div className="space-y-4">
                        <div className="space-y-2">
                          <label className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                            Wise email
                          </label>
                          <Input
                            icon={Mail}
                            type="email"
                            placeholder="you@example.com"
                            value={wiseEmail}
                            onChange={(e) => setWiseEmail(e.target.value)}
                            autoComplete="email"
                          />
                        </div>
                        {/* Delivery currency — only meaningful on Wise, which is
                            the one rail that can pay in the creator's own
                            currency. Optional in the strongest sense: the USD
                            default is stripped from the request, so ignoring
                            this control leaves the saved record untouched. */}
                        <div className="space-y-2">
                          <label
                            htmlFor="wise-payout-currency"
                            className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted"
                          >
                            Get paid in
                            <span className="rounded-sm border border-current px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.14em]">
                              Optional
                            </span>
                          </label>
                          <SelectField
                            id="wise-payout-currency"
                            value={wiseCurrency}
                            onValueChange={setWiseCurrency}
                            // A stored code outside both lists (legacy) still
                            // shows itself, not a blank trigger.
                            placeholder={wiseCurrency || "Choose a currency"}
                            contentClassName="max-h-[min(20rem,var(--radix-select-content-available-height))]"
                            options={[
                              {
                                group: "Available",
                                options: AVAILABLE_PAYOUT_CURRENCIES.map((c) => ({
                                  value: c.code,
                                  label: `${c.code}: ${c.name}`,
                                })),
                              },
                              // Listed but refused on purpose (still SELECTABLE,
                              // so the warning below can explain it): a creator
                              // hunting for EUR should find it and learn WHY,
                              // rather than conclude we forgot their currency.
                              {
                                group: "Needs bank details we don't collect",
                                options: BANK_DETAIL_PAYOUT_CURRENCIES.map((c) => ({
                                  value: c.code,
                                  label: `${c.code}: ${c.name}`,
                                })),
                              },
                            ]}
                          />
                          {currencyIssue ? (
                            <div className="flex items-start gap-2.5 border border-[var(--hairline)] border-l-2 border-l-[var(--color-warning)] p-3">
                              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-warning)]" />
                              <div className="space-y-2">
                                <p className="text-body-sm leading-relaxed text-themed">
                                  {currencyIssue}
                                </p>
                                <button
                                  type="button"
                                  onClick={() => setWiseCurrency(DEFAULT_PAYOUT_CURRENCY)}
                                  className="text-body-sm font-medium text-[var(--link)] underline underline-offset-2"
                                >
                                  Switch back to US Dollar
                                </button>
                              </div>
                            </div>
                          ) : wiseCurrency === DEFAULT_PAYOUT_CURRENCY ? (
                            <p className="text-body-sm text-themed-muted">
                              Leave this as US Dollar unless you&apos;d rather be
                              paid in your own currency.
                            </p>
                          ) : (
                            // Once they HAVE chosen, "leave it as USD" is stale
                            // advice. Say what their choice actually means —
                            // including that the delivered amount can move,
                            // since the USD figure is the one that's fixed.
                            <p className="text-body-sm text-themed-muted">
                              {brandName} still sends US Dollars. Wise converts
                              them to {wiseCurrency} at their rate on the day
                              your payout arrives, so the exact amount you
                              receive can vary.
                            </p>
                          )}
                        </div>
                        <div className="space-y-2">
                          <label className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                            Wise payment link (optional)
                          </label>
                          <Input
                            icon={LinkIcon}
                            type="url"
                            placeholder="https://wise.com/pay/me/yourname"
                            value={wiseLink}
                            onChange={(e) => setWiseLink(e.target.value)}
                            autoComplete="off"
                          />
                          <p className="text-body-sm text-themed-muted">
                            Get a link at{" "}
                            <a
                              href="https://wise.com/pay/me"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="underline hover:text-themed-muted"
                            >
                              wise.com/pay/me
                            </a>
                            .
                          </p>
                        </div>
                      </div>
                    )}

                    {validationError && (
                      <p className="text-body-sm font-medium text-[var(--color-danger)]">
                        {validationError}
                      </p>
                    )}

                    <div className="flex gap-2 pt-1">
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={handleSave}
                        isLoading={saving}
                        disabled={
                          saving ||
                          removing ||
                          Boolean(validationError) ||
                          Boolean(currencyIssue)
                        }
                      >
                        {savedMethod === method ? "Update" : "Save"}
                      </Button>
                      {savedMethod && (
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={handleRemove}
                          isLoading={removing}
                          disabled={saving || removing}
                        >
                          <Trash2 className="mr-1.5 h-4 w-4" />
                          Remove
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </GlassCard>
    </motion.div>
  );
}

interface MethodRadioProps {
  label: string;
  value: PayoutMethod;
  current: PayoutMethod;
  onSelect: (v: PayoutMethod) => void;
}

function MethodRadio({ label, value, current, onSelect }: MethodRadioProps) {
  const selected = value === current;
  return (
    <button
      type="button"
      onClick={() => onSelect(value)}
      className={
        "h-9 flex-1 border text-body-sm font-medium transition-colors duration-state ease-state " +
        (selected
          ? "border-[var(--accent-fill-border)] bg-[var(--accent-fill)] text-[var(--accent-fill-label)]"
          : "border-[var(--border-strong)] text-themed-muted hover:text-themed")
      }
      aria-pressed={selected}
    >
      {label}
    </button>
  );
}
