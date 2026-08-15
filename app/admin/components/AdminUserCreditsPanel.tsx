"use client";

/**
 * ADMIN — one user's credits: the balance, the ledger, and the audited
 * adjustment form.
 *
 * Credits are the V2 economy and 1 credit = $1, yet an operator had no balance
 * view, no ledger view, no way to grant and no way to refund: every make-good
 * was a hand-written SQL statement against production. This panel is that
 * surface, opened per creator from the Manage tab's existing list (which is
 * already the "find a user" screen, so no second user search was built).
 *
 * ═══ THE BALANCE IS DERIVED, AND THIS SCREEN PROVES IT ═════════════════════
 * The route returns the CACHED balance beside the balance REPLAYED from every
 * ledger entry, plus `inSync`. They are shown together, and a mismatch renders
 * a loud warning rather than being silently reconciled away. Anything that
 * ever wrote `CreditAccount.balanceCredits` directly would show up here.
 *
 * ═══ IDEMPOTENT AGAINST A DOUBLE-CLICK ═════════════════════════════════════
 * `clientRefRef` holds ONE durable token per pending adjustment, minted on the
 * first submit and kept across a confirmation round-trip. Two clicks send the
 * same token, the server acks the second as a replay, and exactly one ledger
 * entry exists. The token is reset when the amount changes (a different amount
 * is a different adjustment, not a retry) and after a post lands.
 *
 * ⚠️ The disabled-while-submitting button is a courtesy, NOT the guard. The
 * guard is the UNIQUE index on `CreditLedgerEntry.idempotencyKey`.
 *
 * ═══ BOUNDED, AND THE CONFIRMATION SAYS THE DOLLARS ════════════════════════
 * At or above the server's threshold the confirmation states the amount in
 * CREDITS AND IN DOLLARS, because an extra typed zero is obvious in dollars
 * and easy to miss in a bare number. The server refuses an unconfirmed request
 * over the line regardless of what this component does.
 *
 * ═══ DESIGN (docs/design/ripple-v2-visual-spec.md) ═════════════════════════
 * Radius 0 (2px only on the sub-24px marks), structural depth via borders and
 * an inset accent edge, never a lift or a glass blur. Figures are mono with
 * `tabular-nums`. The confirmation is an inline bordered step rather than the
 * shared `Modal`, which still carries the old rounded/blur idiom. Both themes,
 * and it reflows at 390px. `animate-spin` is banned; `RippleLoader` instead.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  CreditLedgerTable,
  formatLedgerCredits,
  formatLedgerDollars,
  type CreditLedgerRow,
} from "@/components/credits/CreditLedgerTable";

interface AdminCreditsResponse {
  user: { id: string; email: string; name: string | null };
  plan: string | null;
  creditMeteredPlan: boolean;
  hasAccount: boolean;
  balanceCredits: number;
  derivedBalanceCredits: number;
  inSync: boolean;
  lifetimeGrantedCredits: number;
  lifetimeSpentCredits: number;
  status: "ACTIVE" | "FROZEN";
  currentCycleKey: string | null;
  entryCount: number;
  entries: CreditLedgerRow[];
  hasMore: boolean;
  confirmThresholdCredits: number;
  maxAdjustmentCredits: number;
}

const FIELD_CLASS =
  "w-full border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1.5 text-sm text-themed " +
  "placeholder:text-themed-dim focus:outline-none focus:border-[var(--link)]";

function Figure({
  label,
  value,
  sub,
  testId,
}: {
  label: string;
  value: string;
  sub?: string;
  testId?: string;
}) {
  return (
    <div className="min-w-0">
      <p className="font-mono text-micro uppercase text-themed-dim">{label}</p>
      <p
        className="mt-1 font-mono text-lg leading-none tabular-nums text-themed"
        data-testid={testId}
      >
        {value}
      </p>
      {sub ? <p className="mt-1 text-xs text-themed-muted">{sub}</p> : null}
    </div>
  );
}

export function AdminUserCreditsPanel({ userId }: { userId: string }) {
  const [data, setData] = useState<AdminCreditsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [amountInput, setAmountInput] = useState("");
  const [reason, setReason] = useState("");
  const [pendingConfirm, setPendingConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "bad"; text: string } | null>(
    null,
  );

  /**
   * ONE durable reference per pending adjustment — the whole double-click
   * guard. Minted lazily so a panel that is opened and closed mints nothing.
   */
  const clientRefRef = useRef<string | null>(null);
  function currentClientRef(): string {
    if (!clientRefRef.current) {
      clientRefRef.current =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}-${userId}`;
    }
    return clientRefRef.current;
  }

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/credits/${encodeURIComponent(userId)}`, {
        cache: "no-store",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLoadError(body.error ?? "Could not load this user's credits.");
        return;
      }
      setLoadError(null);
      setData(body as AdminCreditsResponse);
    } catch {
      setLoadError("Could not load this user's credits.");
    }
  }, [userId]);

  useEffect(() => {
    void load();
  }, [load]);

  const amount = Number(amountInput);
  const amountValid =
    amountInput.trim() !== "" &&
    Number.isFinite(amount) &&
    amount !== 0 &&
    Number.isInteger(amount * 2);
  const needsConfirm =
    data !== null && amountValid && Math.abs(amount) >= data.confirmThresholdCredits;

  async function post(confirmed: boolean) {
    if (!amountValid || !reason.trim()) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/admin/credits/${encodeURIComponent(userId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amountCredits: amount,
          reason: reason.trim(),
          // THE SAME REF across a confirm round-trip and across a double-click.
          clientRef: currentClientRef(),
          confirmed,
        }),
      });
      const body = await res.json().catch(() => ({}));

      if (!res.ok) {
        if (body.refusal === "CONFIRMATION_REQUIRED") {
          setPendingConfirm(true);
          setNotice({ tone: "bad", text: body.error ?? "Confirm the amount." });
          return;
        }
        setNotice({ tone: "bad", text: body.error ?? "The adjustment was refused." });
        return;
      }

      setNotice({
        tone: "ok",
        text: body.duplicate
          ? "Already posted. This was the same submission, so nothing was added twice."
          : `Posted. New balance ${formatLedgerCredits(body.balanceCredits)} credits.`,
      });
      // A landed adjustment ends this reference. The next one is a new
      // adjustment and must get a new token.
      clientRefRef.current = null;
      setAmountInput("");
      setReason("");
      setPendingConfirm(false);
      await load();
    } catch {
      setNotice({ tone: "bad", text: "The request failed. Nothing was posted." });
    } finally {
      setSubmitting(false);
    }
  }

  if (loadError) {
    return (
      <div
        className="mt-2 border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3 shadow-[inset_2px_0_0_var(--color-danger)]"
        data-testid="admin-credits-panel-error"
      >
        <p className="text-sm text-themed">{loadError}</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="mt-2 flex items-center gap-2 border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3 text-sm text-themed-muted">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
        Loading credits
      </div>
    );
  }

  return (
    <div
      className="mt-2 border border-[var(--border-strong)] bg-[var(--surface)] p-4 space-y-4"
      data-testid="admin-credits-panel"
    >
      {/* ── The numbers ─────────────────────────────────────────────── */}
      <div className="flex flex-wrap gap-x-8 gap-y-3">
        <Figure
          label="Balance"
          value={formatLedgerCredits(data.balanceCredits)}
          sub={formatLedgerDollars(data.balanceCredits)}
          testId="admin-credits-balance"
        />
        <Figure
          label="Derived"
          value={formatLedgerCredits(data.derivedBalanceCredits)}
          sub={`Replayed from ${data.entryCount} entries`}
          testId="admin-credits-derived"
        />
        <Figure
          label="Granted"
          value={formatLedgerCredits(data.lifetimeGrantedCredits)}
        />
        <Figure label="Spent" value={formatLedgerCredits(data.lifetimeSpentCredits)} />
        <div className="min-w-0">
          <p className="font-mono text-micro uppercase text-themed-dim">Plan</p>
          <p className="mt-1 text-sm text-themed">{data.plan ?? "unknown"}</p>
          <p className="mt-1 text-xs text-themed-muted">
            {data.status === "FROZEN" ? "Account frozen" : "Account active"}
          </p>
        </div>
      </div>

      {!data.inSync && (
        <p
          className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3 text-sm text-themed shadow-[inset_2px_0_0_var(--color-danger)]"
          data-testid="admin-credits-drift"
        >
          The cached balance and the ledger disagree. Do not adjust this account
          until that is explained: something wrote the balance without posting an
          entry.
        </p>
      )}

      {/* ── The adjustment form ─────────────────────────────────────── */}
      {!data.creditMeteredPlan ? (
        <p
          className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3 text-sm text-themed shadow-[inset_2px_0_0_var(--color-warning)]"
          data-testid="admin-credits-not-metered"
        >
          {data.plan} is outside the credit system, so this account cannot hold
          credits. Move it to Pro or Max first, then adjust.
        </p>
      ) : (
        <div className="space-y-2.5">
          <p className="font-mono text-micro uppercase text-themed-dim">
            Post an adjustment
          </p>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <label className="sm:w-40">
              <span className="sr-only">Credits, signed</span>
              <input
                type="number"
                step="0.5"
                inputMode="decimal"
                value={amountInput}
                onChange={(e) => {
                  setAmountInput(e.target.value);
                  // A different amount is a DIFFERENT adjustment. Dropping the
                  // token stops the server rejecting it as a payload mismatch
                  // against the previous attempt.
                  clientRefRef.current = null;
                  setPendingConfirm(false);
                }}
                placeholder="e.g. 25 or -4"
                aria-label="Credits to add or deduct"
                data-testid="admin-credits-amount"
                className={`${FIELD_CLASS} font-mono tabular-nums`}
              />
            </label>
            <label className="flex-1">
              <span className="sr-only">Reason</span>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Reason (required, recorded against your name)"
                aria-label="Reason for this adjustment"
                data-testid="admin-credits-reason"
                className={FIELD_CLASS}
              />
            </label>
          </div>

          {amountValid ? (
            <p className="text-xs text-themed-muted">
              {amount > 0 ? "Adds" : "Deducts"}{" "}
              <span className="font-mono tabular-nums">
                {formatLedgerCredits(amount)}
              </span>{" "}
              credits, which is{" "}
              <span className="font-mono tabular-nums">
                {formatLedgerDollars(amount)}
              </span>
              .
            </p>
          ) : null}

          {pendingConfirm && needsConfirm ? (
            <div
              className="border border-[var(--border-strong)] bg-[var(--surface-secondary)] p-3 space-y-2 shadow-[inset_2px_0_0_var(--color-warning)]"
              data-testid="admin-credits-confirm"
            >
              <p className="text-sm text-themed">
                Confirm: {amount > 0 ? "add" : "deduct"}{" "}
                <span className="font-mono tabular-nums">
                  {formatLedgerCredits(amount)}
                </span>{" "}
                credits, which is{" "}
                <span className="font-mono tabular-nums">
                  {formatLedgerDollars(amount)}
                </span>{" "}
                of real value, to {data.user.email}.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void post(true)}
                  disabled={submitting}
                  data-testid="admin-credits-confirm-post"
                  // `text-[var(--color-primary-foreground)]`, never `text-white`:
                  // the brand colour is themeable, so a hardcoded white label
                  // silently loses contrast the moment it is set to a light
                  // hue. Pinned by lib/__tests__/themed-text-contrast.guard.test.ts.
                  className="flex items-center gap-1.5 border border-[var(--color-primary)] bg-[var(--color-primary)] px-3 py-1 text-xs font-medium text-[var(--color-primary-foreground)] transition-colors disabled:opacity-50"
                >
                  {submitting ? (
                    <RippleLoader
                      variant="inline"
                      hideLabel
                      color="current"
                      label="Posting"
                      size={12}
                    />
                  ) : null}
                  Yes, post it
                </button>
                <button
                  type="button"
                  onClick={() => setPendingConfirm(false)}
                  className="border border-[var(--border-strong)] px-3 py-1 text-xs font-medium text-themed transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void post(false)}
              disabled={submitting || !amountValid || !reason.trim()}
              data-testid="admin-credits-post"
              className="flex items-center gap-1.5 border border-[var(--border-strong)] px-3 py-1 text-xs font-medium text-themed transition-colors disabled:opacity-50"
            >
              {submitting ? (
                <RippleLoader
                  variant="inline"
                  hideLabel
                  color="current"
                  label="Posting"
                  size={12}
                />
              ) : null}
              Post adjustment
            </button>
          )}

          {notice ? (
            <p
              role="status"
              data-testid="admin-credits-notice"
              className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-2.5 text-sm text-themed"
              style={{
                boxShadow: `inset 2px 0 0 ${
                  notice.tone === "ok" ? "var(--color-success)" : "var(--color-danger)"
                }`,
              }}
            >
              {notice.text}
            </p>
          ) : null}
        </div>
      )}

      {/* ── The ledger ──────────────────────────────────────────────── */}
      <div>
        <p className="mb-2 font-mono text-micro uppercase text-themed-dim">
          Ledger
        </p>
        <CreditLedgerTable
          rows={data.entries}
          data-testid="admin-credits-ledger"
          emptyLabel="No credit entries for this account yet."
        />
      </div>
    </div>
  );
}
