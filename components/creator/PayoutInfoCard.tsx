"use client";

/**
 * PayoutInfoCard — creator-facing editor for payout info scoped to a single brand.
 *
 * Shows the current method (PayPal / Wise) if already saved, with fields to edit
 * or remove. Values are sent to /api/creator/brand-payout-info (encrypted server-side).
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  DollarSign,
  Mail,
  Link as LinkIcon,
  Trash2,
  ChevronDown,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";

export interface PayoutInfoCardProps {
  brandId: string;
  brandName: string;
}

type PayoutMethod = "PAYPAL" | "WISE";

interface PayoutInfoResponse {
  brandId: string;
  brandName: string;
  method: PayoutMethod | null;
  details: {
    paypalEmail?: string;
    wiseEmail?: string;
    wisePaymentLink?: string;
  } | null;
  acceptedMethods?: PayoutMethod[];
  defaultMethod?: PayoutMethod | null;
}

const WISE_LINK_PATTERN = /^https:\/\/wise\.com\/pay\/me\/[A-Za-z0-9._-]+\/?$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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

  const [savedMethod, setSavedMethod] = useState<PayoutMethod | null>(null);
  const [acceptedMethods, setAcceptedMethods] = useState<PayoutMethod[]>([]);

  const loadInfo = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/creator/brand-payout-info/${encodeURIComponent(brandId)}`,
        { cache: "no-store" }
      );
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const data = (await res.json()) as PayoutInfoResponse;
      const accepted = data.acceptedMethods ?? [];
      setAcceptedMethods(accepted);
      if (data.method) {
        setMethod(data.method);
        setSavedMethod(data.method);
        setPaypalEmail(data.details?.paypalEmail ?? "");
        setWiseEmail(data.details?.wiseEmail ?? "");
        setWiseLink(data.details?.wisePaymentLink ?? "");
      } else {
        setSavedMethod(null);
        const preferred = data.defaultMethod ?? accepted[0] ?? null;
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

  const handleSave = useCallback(async () => {
    if (validationError) {
      showError(validationError);
      return;
    }
    setSaving(true);
    try {
      const details =
        method === "PAYPAL"
          ? { paypalEmail: paypalEmail.trim() }
          : {
              ...(wiseEmail.trim() ? { wiseEmail: wiseEmail.trim() } : {}),
              ...(wiseLink.trim() ? { wisePaymentLink: wiseLink.trim() } : {}),
            };

      const res = await fetch("/api/creator/brand-payout-info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandId, method, details }),
      });

      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
        const msg =
          typeof data?.error === "string"
            ? data.error
            : `Failed to save (${res.status})`;
        throw new Error(msg);
      }

      setSavedMethod(method);
      success("Payout info saved");
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to save payout info");
    } finally {
      setSaving(false);
    }
  }, [
    brandId,
    method,
    paypalEmail,
    wiseEmail,
    wiseLink,
    validationError,
    success,
    showError,
  ]);

  const handleRemove = useCallback(async () => {
    setRemoving(true);
    try {
      const res = await fetch(
        `/api/creator/brand-payout-info/${encodeURIComponent(brandId)}`,
        { method: "DELETE" }
      );
      if (!res.ok) throw new Error(`Failed to remove (${res.status})`);
      setSavedMethod(null);
      setPaypalEmail("");
      setWiseEmail("");
      setWiseLink("");
      success("Payout info removed");
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to remove payout info");
    } finally {
      setRemoving(false);
    }
  }, [brandId, success, showError]);

  const canShowMultiple = acceptedMethods.length > 1;
  const onlyMethod = !canShowMultiple && acceptedMethods.length === 1
    ? acceptedMethods[0]
    : null;
  const brandHasNoMethods = !loading && acceptedMethods.length === 0;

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
          <DollarSign className="h-5 w-5 text-emerald-500 dark:text-emerald-400" />
          <h2 className="text-base font-semibold text-themed">
            Payment Info for {brandName}
          </h2>
          {savedMethod && (
            <Badge variant="success" className="ml-auto">
              {savedMethod === "PAYPAL" ? "PayPal" : "Wise"} on file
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
                <p className="text-sm text-themed-muted mb-5">
                  This brand will use this info to send you payouts. Only visible
                  to this brand.
                </p>

                {loading ? (
                  <div className="flex items-center justify-center py-6">
                    <Spinner />
                  </div>
                ) : brandHasNoMethods ? (
                  <p className="text-sm text-themed-dim italic py-2">
                    {brandName} hasn&apos;t configured a payout method yet. Check
                    back once they do.
                  </p>
                ) : (
                  <div className="space-y-5">
                    {/* Method selector — only shown when brand accepts multiple methods */}
                    {canShowMultiple && (
                      <div className="flex gap-2">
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
                      <p className="text-xs text-themed-dim">
                        {brandName} pays creators via{" "}
                        <span className="font-semibold text-themed">
                          {onlyMethod === "PAYPAL" ? "PayPal" : "Wise"}
                        </span>
                        .
                      </p>
                    )}

                    {/* Fields */}
                    {method === "PAYPAL" ? (
                      <div className="space-y-2">
                        <label className="text-xs text-themed-dim font-medium">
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
                          <label className="text-xs text-themed-dim font-medium">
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
                        <div className="space-y-2">
                          <label className="text-xs text-themed-dim font-medium">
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
                          <p className="text-xs text-themed-dim">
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
                      <p className="text-xs text-red-400 font-medium">
                        {validationError}
                      </p>
                    )}

                    <div className="flex gap-2 pt-1">
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={handleSave}
                        isLoading={saving}
                        disabled={saving || removing || Boolean(validationError)}
                      >
                        {savedMethod ? "Update" : "Save"}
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
        "flex-1 h-10 rounded-xl border text-sm font-medium transition-all " +
        (selected
          ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
          : "border-themed text-themed-muted hover:text-themed bg-themed-hover")
      }
      aria-pressed={selected}
    >
      {label}
    </button>
  );
}
