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
 * an inset accent edge, never a lift or a glass blur. Figures are Inter with
 * `nums` (tabular numerals); mono is for technical strings only. The confirmation is an inline bordered step rather than the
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
  canHoldCredits: boolean;
  cannotHoldReason: string | null;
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
  "w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1.5 text-control text-themed " +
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
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">{label}</p>
      <p
        className="mt-1 text-lg leading-none nums text-themed"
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
   * ⚠️ SET WHEN A SUBMIT'S OUTCOME IS UNKNOWN — a network throw, an unparseable
   * body, a 5xx. The request may well have COMMITTED.
   *
   * This used to be reported as "The request failed. Nothing was posted.",
   * which is a claim the client is in no position to make, and the form stayed
   * editable underneath it. An admin who then corrected the number and
   * resubmitted got a fresh reference and a SECOND real grant on top of the one
   * that had already landed. So an unknown outcome now LOCKS the form: the only
   * way forward is to look at the reloaded ledger and explicitly start a new
   * adjustment.
   */
  const [unconfirmed, setUnconfirmed] = useState(false);

  /**
   * ONE durable reference per FORM SESSION — the whole double-click guard.
   * Minted lazily so a panel that is opened and closed mints nothing.
   *
   * ⚠️ IT IS NEVER RE-MINTED ON AN AMOUNT CHANGE. That reset was the defect: it
   * severed the only link between a committed adjustment and the corrected
   * resubmit of the same form. The server now binds the amount into the
   * idempotency key AND refuses a reference that has already posted a different
   * amount, so keeping one reference for the whole session is what lets it tell
   * a retry from a new intent.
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
      const body = await res.json().catch(() => null);

      // ⚠️ NO PARSEABLE BODY, or a server error. The write may have committed;
      // we simply do not know. Treat it as unknown, never as "nothing posted".
      if (body === null || res.status >= 500) {
        setUnconfirmed(true);
        await load();
        return;
      }

      if (!res.ok) {
        if (body.refusal === "CONFIRMATION_REQUIRED") {
          setPendingConfirm(true);
          setNotice({ tone: "bad", text: body.error ?? "Confirm the amount." });
          return;
        }
        if (body.refusal === "CLIENT_REF_ALREADY_USED") {
          // This form already moved money. The server said exactly how much.
          // Lock it: the admin must read the ledger before deciding again.
          setUnconfirmed(true);
          setNotice({ tone: "bad", text: body.error });
          await load();
          return;
        }
        // Every other refusal is a CLEAN one: the server decided before it
        // wrote anything, so the form stays editable and keeps its reference.
        setNotice({ tone: "bad", text: body.error ?? "The adjustment was refused." });
        return;
      }

      setNotice({
        tone: "ok",
        text: body.duplicate
          ? // The RECORDED amount, not a bare OK. A replay ack that only says
            // "already done" leaves the admin unable to tell what actually
            // landed, which is the whole question they are asking by retrying.
            `Already recorded: ${body.entry.amountCredits > 0 ? "+" : ""}` +
            `${formatLedgerCredits(body.entry.amountCredits)} credits ` +
            `(${formatLedgerDollars(body.entry.amountCredits)}). This was the same ` +
            `submission, so nothing was added twice.`
          : `Posted. New balance ${formatLedgerCredits(body.balanceCredits)} credits.`,
      });
      // A landed adjustment ends this form session. The next one is a new
      // adjustment and must get a new reference.
      clientRefRef.current = null;
      setAmountInput("");
      setReason("");
      setPendingConfirm(false);
      await load();
    } catch {
      // Network-level throw. Same rule: unknown, not "nothing posted".
      setUnconfirmed(true);
      await load();
    } finally {
      setSubmitting(false);
    }
  }

  /** The only way out of an unknown outcome: look at the ledger, then start
   *  over with a fresh reference. */
  function startNewAdjustment() {
    clientRefRef.current = null;
    setUnconfirmed(false);
    setNotice(null);
    setAmountInput("");
    setReason("");
    setPendingConfirm(false);
  }

  if (loadError) {
    return (
      <div
        className="mt-2 rounded-lg border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3 shadow-[inset_2px_0_0_var(--color-danger)]"
        data-testid="admin-credits-panel-error"
      >
        <p className="text-sm text-themed">{loadError}</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="mt-2 flex items-center gap-2 rounded-lg border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3 text-body-sm text-themed-muted">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
        Loading credits
      </div>
    );
  }

  return (
    <div
      className="mt-2 rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] p-4 space-y-4"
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
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">Plan</p>
          <p className="mt-1 text-sm text-themed">{data.plan ?? "unknown"}</p>
          <p className="mt-1 text-xs text-themed-muted">
            {data.status === "FROZEN" ? "Account frozen" : "Account active"}
          </p>
        </div>
      </div>

      {!data.inSync && (
        <p
          className="rounded-lg border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3 text-body-sm text-themed shadow-[inset_2px_0_0_var(--color-danger)]"
          data-testid="admin-credits-drift"
        >
          The cached balance and the ledger disagree. Do not adjust this account
          until that is explained: something wrote the balance without posting an
          entry.
        </p>
      )}

      {/* ── STRANDED MONEY ──────────────────────────────────────────────
          An account that cannot hold credits but HOLDS them: a creator who
          bought credits on PRO and moved to LITE. Nothing deletes the balance
          on a downgrade, and `debitCredits` never spends it, so it is real
          money the creator paid for and cannot use.

          The figure above was always on screen; what was missing was any
          statement that it is STUCK, and any way to act on it. Both, here —
          and the adjustment form below stays available for this case, because
          an audited deduction is the only way to resolve it. The server
          refuses a POSITIVE amount, so offering the form is not a hole in
          "LITE can never hold credits". */}
      {!data.canHoldCredits && data.balanceCredits > 0 && (
        <p
          className="rounded-lg border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3 text-body-sm text-themed shadow-[inset_2px_0_0_var(--color-danger)]"
          data-testid="admin-credits-stranded"
        >
          STRANDED: this account holds{" "}
          <span className="nums">
            {formatLedgerCredits(data.balanceCredits)}
          </span>{" "}
          credits ({formatLedgerDollars(data.balanceCredits)}) that it cannot
          spend, because {data.plan ?? "this plan"} is outside the credit
          system. The creator paid for these. Refund them, then post a NEGATIVE
          adjustment below with the refund reference as the reason. A positive
          adjustment will be refused.
        </p>
      )}

      {/* ── The adjustment form ─────────────────────────────────────── */}
      {!data.canHoldCredits && data.balanceCredits <= 0 ? (
        // The SERVER's reason, verbatim. A trial-funded account and a LITE
        // account both land here for different reasons that need different
        // operator actions, and the write path is the thing that knows which.
        <p
          className="rounded-lg border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3 text-body-sm text-themed shadow-[inset_2px_0_0_var(--color-warning)]"
          data-testid="admin-credits-not-metered"
        >
          {data.cannotHoldReason ??
            "This account cannot hold credits, so no adjustment can be posted."}
        </p>
      ) : unconfirmed ? (
        // ⛔ THE FORM IS GONE, not merely disabled. An admin cannot edit the
        // number and resubmit their way into a second grant, because there is
        // nothing left to submit until they have looked at the ledger below and
        // explicitly started over.
        <div
          className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-secondary)] p-3 space-y-2 shadow-[inset_2px_0_0_var(--color-warning)]"
          data-testid="admin-credits-unconfirmed"
        >
          <p className="text-sm text-themed">
            {notice?.text ??
              "We could not confirm whether that adjustment was recorded. It may have posted."}
          </p>
          <p className="text-sm text-themed-muted">
            Check the ledger below before doing anything else. The balance and
            entries above have been reloaded.
          </p>
          <button
            type="button"
            onClick={startNewAdjustment}
            data-testid="admin-credits-start-new"
            className="rounded-md border border-[var(--border-strong)] px-3 py-1 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
          >
            Start a new adjustment
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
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
                  // ⚠️ THE REFERENCE IS DELIBERATELY NOT RESET HERE. Re-minting
                  // it on every keystroke is what allowed a corrected amount to
                  // post a second grant on top of one that had already
                  // committed. Keeping it is what lets the server refuse that.
                  setPendingConfirm(false);
                }}
                placeholder="e.g. 25 or -4"
                aria-label="Credits to add or deduct"
                data-testid="admin-credits-amount"
                className={`${FIELD_CLASS} nums`}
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
              <span className="nums">
                {formatLedgerCredits(amount)}
              </span>{" "}
              credits, which is{" "}
              <span className="nums">
                {formatLedgerDollars(amount)}
              </span>
              .
            </p>
          ) : null}

          {pendingConfirm && needsConfirm ? (
            <div
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-secondary)] p-3 space-y-2 shadow-[inset_2px_0_0_var(--color-warning)]"
              data-testid="admin-credits-confirm"
            >
              <p className="text-sm text-themed">
                Confirm: {amount > 0 ? "add" : "deduct"}{" "}
                <span className="nums">
                  {formatLedgerCredits(amount)}
                </span>{" "}
                credits, which is{" "}
                <span className="nums">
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
                  className="flex items-center gap-1.5 rounded-md border border-[var(--color-primary)] bg-[var(--color-primary)] px-3 py-1 text-control font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:border-[var(--color-primary-hover)] hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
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
                  className="rounded-md border border-[var(--border-strong)] px-3 py-1 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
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
              className="flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] px-3 py-1 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] disabled:opacity-50"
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
              className="rounded-lg border border-[var(--hairline)] bg-[var(--surface-secondary)] p-2.5 text-body-sm text-themed"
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
        <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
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
