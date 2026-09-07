"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertCircle,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,

  Send,
  Settings,
  UserX,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { useUnmountSafeTimeout } from "@/lib/hooks/useUnmountSafeTimeout";

// ─── Types ──────────────────────────────────────────────────────────────────

export interface PayNowPaymentRecord {
  id: string;
  creatorId: string;
  amount: number;
  currency: string;
  method: string;
  status: string;
  // NULL on a detached payment (the creator/campaign was deleted → FK SET NULL).
  // A deleted creator's identity survives in the deleted*Snapshot fields.
  creator: {
    id: string;
    name: string | null;
    email: string;
  } | null;
  deletedCreatorName: string | null;
  deletedCreatorEmail: string | null;
  campaign: {
    id: string;
    name: string;
  } | null;
}

/** Which payout rail this modal drives. A PAYMENT posts to the per-Payment
 * payout routes; a MATURITY_PAYMENT posts to the dedicated maturity-window
 * payout routes (app/api/brand/maturity-payments/[id]/payout/*). The load flow
 * (creator payout-info + integrations) is identical for both. */
export type PayNowKind = "PAYMENT" | "MATURITY_PAYMENT";

interface PayNowModalProps {
  payment: PayNowPaymentRecord | null;
  onClose: () => void;
  onPaid: () => void;
  /** Defaults to PAYMENT for existing callers. */
  kind?: PayNowKind;
}

interface CreatorPayoutInfo {
  method: "PAYPAL" | "WISE";
  paypalEmail?: string;
  wiseEmail?: string;
  wisePaymentLink?: string;
}

interface ProviderStatus {
  connected: boolean;
  live: boolean;
  accountEmail?: string;
  profileName?: string;
  lastTestedAt: string | null;
  lastError: string | null;
}

interface IntegrationsResponse {
  paypal: ProviderStatus | null;
  wise: ProviderStatus | null;
}

type ModalState =
  | { kind: "loading" }
  | { kind: "load-error"; message: string }
  | { kind: "no-creator-info" }
  | { kind: "missing-integration"; method: "PAYPAL" | "WISE" }
  | {
      kind: "ready";
      method: "PAYPAL" | "WISE";
      payoutInfo: CreatorPayoutInfo;
    }
  | { kind: "sending"; method: "PAYPAL" | "WISE" }
  | { kind: "send-error"; method: "PAYPAL" | "WISE"; message: string; payoutInfo: CreatorPayoutInfo }
  | { kind: "success" }
  // Codex G15: a payout lane returned 202 reconciling:true — the provider was asked
  // to move the money but the outcome is not yet confirmed. A distinct,
  // non-"success" outcome.
  //
  // `method` is carried because BOTH rails can now land here and they must not
  // name each other: Wise via its AMBIGUOUS funding outcome, and PayPal via an
  // INDETERMINATE/DUPLICATE send outcome (lib/payout/paypal-send-outcome.ts).
  | { kind: "reconciling"; method: "PAYPAL" | "WISE" };

// ─── Helpers ────────────────────────────────────────────────────────────────

function formatCurrency(amount: number, currency: string = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

function methodLabel(method: "PAYPAL" | "WISE"): string {
  return method === "PAYPAL" ? "PayPal" : "Wise";
}

function MethodIcon({ method, className }: { method: "PAYPAL" | "WISE"; className?: string }) {
  if (method === "PAYPAL") {
    return <CreditCard className={className} />;
  }
  return <ArrowRightLeft className={className} />;
}

function maskEmail(email: string | undefined): string {
  if (!email) return "";
  const [local, domain] = email.split("@");
  if (!domain) return email;
  if (local.length <= 2) return `${local[0] ?? "*"}***@${domain}`;
  return `${local.slice(0, 2)}***@${domain}`;
}

function recipientDetails(info: CreatorPayoutInfo): string {
  if (info.method === "PAYPAL") {
    return maskEmail(info.paypalEmail);
  }
  if (info.wiseEmail) return maskEmail(info.wiseEmail);
  if (info.wisePaymentLink) return "Wise payment link";
  return "Wise account";
}

// ─── Component ──────────────────────────────────────────────────────────────

export const PayNowModal = ({ payment, onClose, onPaid, kind = "PAYMENT" }: PayNowModalProps) => {
  const toast = useToast();
  const [state, setState] = useState<ModalState>({ kind: "loading" });
  const [remindLoading, setRemindLoading] = useState(false);
  // Guards the double-click: `remindLoading` is state, so a second click in the
  // same tick still reads the stale `false`. A ref flips synchronously.
  const remindInFlightRef = useRef(false);
  const armTimeout = useUnmountSafeTimeout();

  const loadData = useCallback(async (target: PayNowPaymentRecord) => {
    setState({ kind: "loading" });
    try {
      const [payoutRes, integrationsRes] = await Promise.all([
        fetch(`/api/brand/creators/${target.creatorId}/payout-info`),
        fetch("/api/brand/integrations"),
      ]);

      if (payoutRes.status === 404) {
        setState({ kind: "no-creator-info" });
        return;
      }
      if (!payoutRes.ok) {
        const body = await payoutRes.json().catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `Failed to load payout info (${payoutRes.status})`);
      }
      if (!integrationsRes.ok) {
        const body = await integrationsRes
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `Failed to load integrations (${integrationsRes.status})`);
      }

      const payoutInfo = (await payoutRes.json()) as CreatorPayoutInfo | null;
      const integrations = (await integrationsRes.json()) as IntegrationsResponse;

      if (!payoutInfo || !payoutInfo.method) {
        setState({ kind: "no-creator-info" });
        return;
      }

      const method = payoutInfo.method;
      const providerConnected =
        method === "PAYPAL"
          ? integrations.paypal?.connected === true
          : integrations.wise?.connected === true;

      if (!providerConnected) {
        setState({ kind: "missing-integration", method });
        return;
      }

      setState({ kind: "ready", method, payoutInfo });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to load payout details";
      setState({ kind: "load-error", message });
    }
  }, []);

  useEffect(() => {
    if (payment) {
      loadData(payment);
    }
  }, [payment, loadData]);

  // Prevent background scroll
  useEffect(() => {
    if (payment) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "unset";
    }
    return () => {
      document.body.style.overflow = "unset";
    };
  }, [payment]);

  // Close on Escape — only when not sending
  useEffect(() => {
    if (!payment) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape" && state.kind !== "sending") {
        onClose();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [payment, state.kind, onClose]);

  const handleClose = () => {
    if (state.kind === "sending") return;
    onClose();
  };

  /**
   * A REAL send, not a 400ms fake. This button used to be a `setTimeout` that
   * toasted "Reminder sent" and posted nothing — the creator was never
   * reminded, and the brand had no way to tell. It POSTs
   * `/api/brand/payments/:id/remind` (which dedupes server-side and reports it
   * back), and refuses up-front in the two cases the route cannot serve:
   * a detached payment with no creator, and one that is already paid.
   */
  const handleRemindCreator = async () => {
    if (!payment || remindInFlightRef.current) return;
    if (!payment.creatorId || !payment.creator) {
      toast.error("This payment has no creator to remind.");
      return;
    }
    if (payment.status === "SENT" || payment.status === "CONFIRMED") {
      toast.error("This payment is already paid.");
      return;
    }
    remindInFlightRef.current = true;
    setRemindLoading(true);
    try {
      const res = await fetch(`/api/brand/payments/${payment.id}/remind`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind }),
      });
      const body = (await res.json().catch(() => null)) as
        | { error?: string; deduped?: boolean }
        | null;
      if (!res.ok) {
        throw new Error(body?.error ?? "Couldn't send reminder");
      }
      toast.success(body?.deduped ? "Reminder already sent" : "Reminder sent");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Couldn't send reminder");
    } finally {
      remindInFlightRef.current = false;
      setRemindLoading(false);
    }
  };

  const handleSend = async () => {
    if (!payment) return;
    if (state.kind !== "ready" && state.kind !== "send-error") return;

    const method = state.method;
    const payoutInfo = state.kind === "ready" ? state.payoutInfo : state.payoutInfo;
    setState({ kind: "sending", method });
    try {
      // Route to the per-Payment or the dedicated maturity-window payout routes.
      const base =
        kind === "MATURITY_PAYMENT"
          ? `/api/brand/maturity-payments/${payment.id}/payout`
          : `/api/brand/payments/${payment.id}/payout`;
      const path = method === "PAYPAL" ? `${base}/paypal` : `${base}/wise`;
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const body = (await res.json().catch(() => null)) as
        | { error?: string; reconciling?: boolean }
        | null;
      if (!res.ok) {
        throw new Error(body?.error ?? `Payout failed (${res.status})`);
      }
      // Codex G15: a payout lane returns 202 { ok:true, status:"SENT",
      // reconciling:true } when the money MAY be on its way but is not confirmed —
      // Wise for an AMBIGUOUS funding outcome (a network error/timeout AFTER the
      // transfer was created), PayPal for an INDETERMINATE/DUPLICATE send outcome.
      // Surface a distinct informational outcome, NOT the plain "sent!" success.
      // Normal success (no reconciling flag) is unchanged.
      if (body?.reconciling === true) {
        setState({ kind: "reconciling", method });
        toast.info(
          `Sent to ${method === "PAYPAL" ? "PayPal" : "Wise"}, confirming payout`,
        );
        armTimeout(() => {
          onPaid();
          onClose();
        }, 2200);
        return;
      }
      setState({ kind: "success" });
      toast.success("Payout sent!");
      armTimeout(() => {
        onPaid();
        onClose();
      }, 1500);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Payout failed";
      setState({ kind: "send-error", method, message, payoutInfo });
    }
  };

  if (!payment) return null;

  return (
    <AnimatePresence>
      <motion.div
        key="overlay"
        className="fixed inset-0 z-50 bg-[var(--scrim)] backdrop-blur-sm"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
        onClick={handleClose}
      />
      <div
        key="container"
        className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none"
      >
        <motion.div
          className="glass-panel w-full max-w-md p-6 shadow-2xl pointer-events-auto"
          initial={{ opacity: 0, scale: 0.95, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 20 }}
          transition={{ type: "spring", damping: 25, stiffness: 400 }}
        >
          <ModalBody
            payment={payment}
            state={state}
            kind={kind}
            remindLoading={remindLoading}
            onClose={handleClose}
            onSend={handleSend}
            onRemindCreator={handleRemindCreator}
            onRetryLoad={() => loadData(payment)}
          />
        </motion.div>
      </div>
    </AnimatePresence>
  );
};

// ─── Body (switches on modal state) ─────────────────────────────────────────

interface ModalBodyProps {
  payment: PayNowPaymentRecord;
  state: ModalState;
  kind: PayNowKind;
  remindLoading: boolean;
  onClose: () => void;
  onSend: () => void;
  onRemindCreator: () => void;
  onRetryLoad: () => void;
}

function ModalBody({
  payment,
  state,
  kind,
  remindLoading,
  onClose,
  onSend,
  onRemindCreator,
  onRetryLoad,
}: ModalBodyProps) {
  const creatorName =
    payment.creator?.name ??
    payment.creator?.email ??
    payment.deletedCreatorName ??
    payment.deletedCreatorEmail ??
    "Deleted creator";
  const initial = (creatorName[0] ?? "?").toUpperCase();

  return (
    <div>
      {/* Header */}
      <div className="flex items-start justify-between mb-5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-10 w-10 rounded-full bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)] flex items-center justify-center font-semibold">
            {initial}
          </div>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-themed truncate">
              {creatorName}
            </h2>
            <p className="text-xs text-themed-muted truncate">
              {payment.campaign?.name ?? "Deleted UGC deal"}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={state.kind === "sending"}
          className="p-1 rounded-lg text-themed-dim hover:bg-themed-hover hover:text-themed transition-colors disabled:opacity-50"
          aria-label="Close"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Amount — always visible */}
      <div className="mb-5 flex items-baseline gap-2">
        <span className="text-3xl font-bold tabular-nums text-themed">
          {formatCurrency(payment.amount, payment.currency)}
        </span>
        <span className="text-xs uppercase tracking-wide text-themed-dim">
          {payment.currency}
        </span>
      </div>

      {/* State-specific body */}
      {state.kind === "loading" && <LoadingBody />}
      {state.kind === "load-error" && (
        <ErrorBody message={state.message} onRetry={onRetryLoad} onClose={onClose} />
      )}
      {state.kind === "no-creator-info" && (
        <NoCreatorInfoBody
          onRemind={onRemindCreator}
          remindLoading={remindLoading}
          onClose={onClose}
        />
      )}
      {state.kind === "missing-integration" && (
        <MissingIntegrationBody method={state.method} onClose={onClose} />
      )}
      {state.kind === "ready" && (
        <ReadyBody
          method={state.method}
          kind={kind}
          payoutInfo={state.payoutInfo}
          amount={payment.amount}
          currency={payment.currency}
          isSending={false}
          onSend={onSend}
          onClose={onClose}
        />
      )}
      {state.kind === "sending" && (
        <ReadyBody
          method={state.method}
          kind={kind}
          payoutInfo={null}
          amount={payment.amount}
          currency={payment.currency}
          isSending
          onSend={onSend}
          onClose={onClose}
        />
      )}
      {state.kind === "send-error" && (
        <>
          <div className="mb-3 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--color-danger)] flex items-start gap-2">
            <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
            <span>{state.message}</span>
          </div>
          <ReadyBody
            method={state.method}
            kind={kind}
            payoutInfo={state.payoutInfo}
            amount={payment.amount}
            currency={payment.currency}
            isSending={false}
            onSend={onSend}
            onClose={onClose}
            retryLabel
          />
        </>
      )}
      {state.kind === "success" && <SuccessBody />}
      {state.kind === "reconciling" && <ReconcilingBody method={state.method} />}
    </div>
  );
}

// ─── State-specific subcomponents ───────────────────────────────────────────

function LoadingBody() {
  return (
    <div className="flex items-center justify-center py-8 text-themed-muted">
      <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={20} className="mr-2" />
      <span className="text-sm">Checking payout details…</span>
    </div>
  );
}

function ErrorBody({
  message,
  onRetry,
  onClose,
}: {
  message: string;
  onRetry: () => void;
  onClose: () => void;
}) {
  return (
    <div>
      <div className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--color-danger)] flex items-start gap-2">
        <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
        <span>{message}</span>
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
        <Button variant="secondary" onClick={onRetry}>
          Retry
        </Button>
      </div>
    </div>
  );
}

function NoCreatorInfoBody({
  onRemind,
  remindLoading,
  onClose,
}: {
  onRemind: () => void;
  remindLoading: boolean;
  onClose: () => void;
}) {
  return (
    <div>
      <div className="mb-4 rounded-xl border border-themed p-4 bg-themed-hover">
        <div className="flex items-start gap-3">
          <UserX className="h-5 w-5 text-[var(--color-warning)] flex-shrink-0 mt-0.5" />
          <div>
            <h3 className="text-sm font-medium text-themed">
              Creator hasn&apos;t saved payout info
            </h3>
            <p className="mt-1 text-xs text-themed-muted leading-relaxed">
              This creator needs to add their PayPal or Wise details on their
              UGC deal page before you can send a payout.
            </p>
          </div>
        </div>
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
        <Button
          variant="secondary"
          onClick={onRemind}
          isLoading={remindLoading}
        >
          <Send className="h-4 w-4 mr-1.5" />
          Remind creator
        </Button>
      </div>
    </div>
  );
}

/**
 * Shown when the creator's chosen rail has no usable provider on the brand side.
 *
 * The two rails get DIFFERENT answers, because only one of them has somewhere
 * to send the brand:
 *
 *  - WISE — the Wise connect row lives in PaymentIntegrationsCard, which is only
 *    mounted by BrandFundingSection on `/brand/payments` (anchor
 *    `#brand-funding-source`). The CTA used to point at
 *    `/brand/settings#integrations`, but that route is a server redirect to
 *    `/settings` (which drops the fragment) and no `#integrations` anchor exists
 *    anywhere — so this "real, actionable CTA" was another dead end. Now it
 *    deep-links to the page that actually renders the control.
 *  - PAYPAL — there is NO PayPal connect control anywhere in the app. The row
 *    and its modal were commented out of `PaymentIntegrationsCard` on
 *    2026-07-22 (owner request: provider not working). The old code offered a
 *    "Connect PayPal" button here anyway, pointing at that same dead settings
 *    anchor — a button whose entire purpose was to reach a control that is not
 *    on the page it opens. Brands clicked it, found Wise and Stripe, and had no
 *    way to act. So this branch now states the situation plainly and names the
 *    only resolution that actually exists (the creator switches rails), instead
 *    of routing to a dead end.
 *
 * Note the PayPal copy is scoped to "this brand can't", NOT "Ripple can't":
 * escrow-enabled brands are paid out of Ripple's own PayPal account by
 * `lib/escrow/disburse.ts` with no brand connection involved, so a blanket
 * "PayPal is unavailable" would be false.
 */
function MissingIntegrationBody({
  method,
  onClose,
}: {
  method: "PAYPAL" | "WISE";
  onClose: () => void;
}) {
  const isPaypal = method === "PAYPAL";
  return (
    <div>
      <div className="mb-4 rounded-xl border border-themed p-4 bg-themed-hover">
        <div className="flex items-start gap-3">
          <MethodIcon
            method={method}
            className="h-5 w-5 text-[var(--color-primary)] flex-shrink-0 mt-0.5"
          />
          <div>
            <h3 className="text-sm font-medium text-themed">
              {isPaypal
                ? "PayPal payouts aren't available"
                : "Wise not connected"}
            </h3>
            <p className="mt-1 text-xs text-themed-muted leading-relaxed">
              {isPaypal ? (
                <>
                  This creator is set up to receive payouts via PayPal, but
                  PayPal isn&apos;t available for your account: there&apos;s no
                  PayPal connection to set up in your settings. Ask them to
                  switch their payout method to Wise, then pay this one again.
                </>
              ) : (
                <>
                  This creator is set up to receive payouts via Wise. Connect
                  Wise in your brand settings to enable automatic payouts.
                </>
              )}
            </p>
          </div>
        </div>
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
        {!isPaypal && (
          /* ⚠️ IT CLOSES THE MODAL FIRST, AND IT IS NOT A LINK.
             This was `<Link href="/brand/payments#brand-funding-source">`,
             which is the page the modal is ALREADY mounted on
             (app/brand/payments/page.tsx is its only mount site). Navigating
             to the route you are on left this full-viewport overlay open —
             `fixed inset-0 z-50` plus `body { overflow: hidden }` — over the
             card it was sending the brand to, so the original dead end
             survived the fix with a different cause. Closing and scrolling is
             the same idiom the page's own `revealStripeConnect` uses for the
             same anchor. */
          <Button
            variant="primary"
            onClick={() => {
              onClose();
              if (typeof document !== "undefined") {
                document
                  .getElementById("brand-funding-source")
                  ?.scrollIntoView({ behavior: "smooth", block: "start" });
              }
            }}
          >
            <Settings className="h-4 w-4 mr-1.5" />
            Connect Wise
          </Button>
        )}
      </div>
    </div>
  );
}

function ReadyBody({
  method,
  kind,
  payoutInfo,
  amount,
  currency,
  isSending,
  onSend,
  onClose,
  retryLabel,
}: {
  method: "PAYPAL" | "WISE";
  kind: PayNowKind;
  payoutInfo: CreatorPayoutInfo | null;
  amount: number;
  currency: string;
  isSending: boolean;
  onSend: () => void;
  onClose: () => void;
  retryLabel?: boolean;
}) {
  return (
    <div>
      <div className="mb-4 rounded-xl border border-themed p-4 bg-themed-hover">
        <div className="flex items-center justify-between">
          <span className="text-xs text-themed-dim uppercase tracking-wide">
            Method
          </span>
          <div className="flex items-center gap-1.5 text-sm font-medium text-themed">
            <MethodIcon method={method} className="h-4 w-4" />
            <span>{methodLabel(method)}</span>
          </div>
        </div>
        {payoutInfo && (
          <div className="mt-2 flex items-center justify-between">
            <span className="text-xs text-themed-dim uppercase tracking-wide">
              Recipient
            </span>
            <span className="text-sm text-themed-muted tabular-nums">
              {recipientDetails(payoutInfo)}
            </span>
          </div>
        )}
      </div>

      <p className="mb-4 text-xs text-themed-dim leading-relaxed">
        {kind === "MATURITY_PAYMENT"
          ? `Maturity-window top-up for a closed pay cycle, paid via ${methodLabel(method)}. Escrow-backed cycles are funded from Ripple's treasury; otherwise funds come from your ${methodLabel(method)} account.`
          : `Funds come from your ${methodLabel(method)} account. Ripple never holds funds.`}
      </p>

      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" onClick={onClose} disabled={isSending}>
          Cancel
        </Button>
        <Button variant="primary" onClick={onSend} isLoading={isSending}>
          <Send className="h-4 w-4 mr-1.5" />
          {retryLabel ? "Retry" : `Send ${formatCurrency(amount, currency)} via ${methodLabel(method)}`}
        </Button>
      </div>
    </div>
  );
}

function SuccessBody() {
  return (
    <div className="flex flex-col items-center justify-center py-6">
      <motion.div
        initial={{ scale: 0.6, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: "spring", damping: 15, stiffness: 300 }}
        className="h-14 w-14 rounded-full bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)] flex items-center justify-center mb-3"
      >
        <Check className="h-7 w-7" />
      </motion.div>
      <p className="text-sm font-medium text-themed">Payout sent!</p>
      <p className="text-xs text-themed-muted mt-1 flex items-center gap-1">
        <CheckCircle2 className="h-3 w-3" />
        Recorded on your payment ledger
      </p>
    </div>
  );
}

// Codex G15: a payout lane came back reconciling (202) — the provider was asked to
// move the money but the result isn't confirmed yet. Distinct from SuccessBody:
// amber "confirming", not green "sent!".
//
// Named by rail rather than hardcoded to Wise: PayPal reaches this state too, via
// an INDETERMINATE or DUPLICATE send outcome, and telling a brand its PayPal payout
// was "sent to Wise" would be worse than saying nothing.
function ReconcilingBody({ method }: { method: "PAYPAL" | "WISE" }) {
  const rail = method === "PAYPAL" ? "PayPal" : "Wise";
  return (
    <div className="flex flex-col items-center justify-center py-6">
      <motion.div
        initial={{ scale: 0.6, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: "spring", damping: 15, stiffness: 300 }}
        className="mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]"
      >
        <Clock className="h-7 w-7" />
      </motion.div>
      <p className="text-sm font-medium text-themed">
        Sent to {rail}, confirming
      </p>
      <p className="mt-1 max-w-xs text-center text-xs text-themed-muted">
        This payout is being reconciled. We&apos;ll confirm it once {rail} reports the
        transfer, no need to send it again.
      </p>
    </div>
  );
}
