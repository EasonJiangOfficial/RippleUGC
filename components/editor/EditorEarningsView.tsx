"use client";

/**
 * components/editor/EditorEarningsView.tsx — WHERE AN EDITOR ASKS TO BE PAID.
 *
 * Owner, 2026-08-09, verbatim: *"dont make it automatically then just have it
 * send a notification to my email, have them input their paypal email though"*.
 * Earlier the same day: *"minimum threshold is 10 credits"*.
 *
 * ═══ ⛔ THE COPY IS PART OF THE SAFETY, NOT DECORATION ═════════════════════
 * This screen must never imply money is on its way. Requesting a withdrawal
 * emails the owner; the owner PayPals the editor by hand, whenever he gets to
 * it. An editor who reads "withdraw" as "the money is sending" will chase a
 * payment that was never scheduled — so every string here says the owner is
 * being ASKED, and the confirmation state says so again.
 *
 * ═══ ⚠️ BOTH UNITS, EVERY TIME ═════════════════════════════════════════════
 * 1 credit = $1.00, so "10.50" is ten dollars fifty — but an editor earns 3.5
 * CREDITS per edit and thinks in credits, while the payment arrives in dollars.
 * A bare number is read in whichever unit the reader already had in mind. Every
 * amount below is rendered `$10.50` with `10.50 credits` beside it.
 *
 * ═══ THE ADDRESS IS SHOWN MASKED, INCLUDING TO ITS OWNER ═══════════════════
 * The server only ever returns `ed****@example.com` (the ciphertext is not even
 * selected). The domain survives so an editor can tell WHICH of their addresses
 * is on file — the thing they actually need to check — without the full address
 * sitting in a screenshot, a screen-share, or a support thread.
 */
import { useCallback, useEffect, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

export interface EditorWithdrawalSummaryDto {
  availableCents: number;
  availableCredits: string;
  recordedCents: number;
  committedCents: number;
  minimumCents: number;
  shortfallCents: number;
  canRequest: boolean;
  hasDestination: boolean;
  /** MASKED — the server never returns the real address. */
  paypalEmailMasked: string | null;
  openRequest: {
    id: string;
    amountCents: number;
    amountCredits: string;
    status: string;
    paypalEmailMasked: string;
    requestedAt: string;
  } | null;
}

/** `1050 -> "10.50"`. Integer arithmetic — never `/100` into a float. */
function credits(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const fraction = abs % 100;
  const whole = (abs - fraction) / 100;
  return `${negative ? "-" : ""}${whole}.${String(fraction).padStart(2, "0")}`;
}

export function EditorEarningsView() {
  const [summary, setSummary] = useState<EditorWithdrawalSummaryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [emailInput, setEmailInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [requesting, setRequesting] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/editor/withdrawals", { cache: "no-store" });
      if (res.ok) setSummary((await res.json()) as EditorWithdrawalSummaryDto);
    } catch {
      // leave whatever was there (or the loading state) in place
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function showBanner(message: string) {
    setBanner(message);
    setTimeout(() => setBanner(null), 8000);
  }

  async function saveDestination(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/editor/payout-account", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paypalEmail: emailInput.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showBanner(`Error: ${data.error ?? "Could not save that address"}`);
        return;
      }
      showBanner(`Saved. Payments will be sent to ${data.paypalEmailMasked}.`);
      setEditing(false);
      setEmailInput("");
      await load();
    } catch {
      showBanner("Error: network problem — nothing was saved.");
    } finally {
      setSaving(false);
    }
  }

  async function requestWithdrawal() {
    if (requesting) return;
    setRequesting(true);
    try {
      const res = await fetch("/api/editor/withdrawals", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showBanner(`Error: ${data.error ?? "Could not send that request"}`);
        await load();
        return;
      }
      // ⚠️ NOT "your money is on its way". Nothing has been sent.
      showBanner(
        `Requested $${data.request.amountCredits}. Ripple has been asked to pay ` +
          `you — you will be paid to ${data.request.paypalEmailMasked} by hand, ` +
          `so it is not instant.`,
      );
      await load();
    } catch {
      showBanner("Error: network problem — nothing was requested.");
    } finally {
      setRequesting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <RippleLoader variant="inline" label="Loading your earnings" size={22} />
      </div>
    );
  }

  if (!summary) {
    return (
      <Card className="p-6">
        <p className="text-sm text-themed-muted">
          Could not load your earnings. Refresh to try again.
        </p>
      </Card>
    );
  }

  const masked = summary.paypalEmailMasked;

  return (
    <div className="space-y-6">
      {banner && (
        <div
          role="alert"
          className={`px-4 py-3 rounded-xl text-sm font-medium ${
            banner.startsWith("Error")
              ? "bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] text-[var(--color-danger)]"
              : "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]"
          }`}
        >
          {banner}
        </div>
      )}

      <Card className="p-6 space-y-3">
        <h2 className="text-lg font-semibold text-themed">Available to withdraw</h2>
        <div>
          {/* BOTH units, always. */}
          <p className="text-3xl font-semibold text-themed">
            ${summary.availableCredits}
          </p>
          <p className="text-sm text-themed-dim">
            {summary.availableCredits} credits · 1 credit = $1.00
          </p>
        </div>

        {summary.shortfallCents > 0 ? (
          <p className="text-sm text-themed-muted">
            You need <strong>${credits(summary.minimumCents)}</strong> (
            {credits(summary.minimumCents)} credits) to withdraw —{" "}
            <strong>${credits(summary.shortfallCents)}</strong> more to go.
          </p>
        ) : (
          <p className="text-sm text-themed-muted">
            You are over the ${credits(summary.minimumCents)} minimum.
          </p>
        )}

        {summary.openRequest ? (
          <div className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-4">
            <p className="text-sm font-medium text-themed">
              You have asked for ${summary.openRequest.amountCredits}.
            </p>
            <p className="mt-1 text-xs text-themed-dim">
              Requested{" "}
              {new Date(summary.openRequest.requestedAt).toLocaleDateString()} ·
              going to {summary.openRequest.paypalEmailMasked}. Ripple pays this
              by hand, so it is not instant. You can only have one request open
              at a time.
            </p>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void requestWithdrawal()}
            disabled={!summary.canRequest || requesting}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg glass-button-primary px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
          >
            {requesting && (
              <RippleLoader variant="inline" hideLabel color="current" label="Requesting" size={14} />
            )}
            Request ${summary.availableCredits}
          </button>
        )}

        <p className="text-xs text-themed-dim">
          {/* ⚠️ Say it plainly. An editor who reads "withdraw" as "sending"
              will chase a payment that was never scheduled. */}
          Requesting does not send money. It tells Ripple you want paying;
          someone pays your PayPal by hand and marks it done.
        </p>
      </Card>

      <Card className="p-6 space-y-3">
        <h2 className="text-lg font-semibold text-themed">Where you get paid</h2>
        {masked && !editing ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-1.5 text-sm text-themed">
              {masked}
            </span>
            <button
              type="button"
              onClick={() => {
                setEditing(true);
                setEmailInput("");
              }}
              className="rounded-lg border border-themed px-3 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:text-themed"
            >
              Change
            </button>
          </div>
        ) : (
          <form onSubmit={saveDestination} className="flex flex-wrap items-end gap-3">
            <div className="flex-1 min-w-[240px]">
              <label
                htmlFor="editor-paypal-email"
                className="mb-1 block text-xs font-medium text-themed-muted"
              >
                Your PayPal email
              </label>
              <input
                id="editor-paypal-email"
                type="email"
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="you@example.com"
                required
                className="h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed"
              />
            </div>
            <button
              type="submit"
              disabled={saving || !emailInput.trim()}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg glass-button-primary px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving && (
                <RippleLoader variant="inline" hideLabel color="current" label="Saving" size={14} />
              )}
              Save
            </button>
            {masked && (
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="h-10 rounded-lg border border-themed px-3 text-sm font-medium text-themed-muted"
              >
                Cancel
              </button>
            )}
          </form>
        )}
        <p className="text-xs text-themed-dim">
          {/* The mask is shown even to its owner; the domain is what makes it
              recognisable without putting the whole address on screen. */}
          Only ever shown partly hidden, including to you. Make sure it is the
          PayPal address you actually use — payments are sent by hand and a typo
          means somebody else gets your money.
        </p>
      </Card>
    </div>
  );
}
