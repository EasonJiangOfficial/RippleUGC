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
 * ═══ THE DISCORD GATE IS SHOWN, NOT HIDDEN (owner 2026-08-14) ══════════════
 * *"the editor should be forced to join the discord … only if theyre on the
 * discord they should be able to be paid out"*. So when the gate is closed the
 * button is DISABLED and the reason sits above it with the action that fixes
 * it — never a disabled button with no explanation, which reads as a bug.
 *
 * ⚠️ AND THE REASON IS THE SERVER'S SENTENCE, RENDERED VERBATIM. This component
 * does NOT compose its own copy from `discord.reason`, because "you have not
 * joined" and "we could not check" are the two cases that must never be
 * confused, and the honest wording for each already exists once in
 * `lib/discord/payout-gate.ts`. `userActionable` only decides whether the CTA
 * button is shown at all — there is nothing for an editor to click when the
 * problem is our bot token.
 *
 * ═══ THE EDITOR CHOOSES THE AMOUNT (owner 2026-08-14) ══════════════════════
 * *"also allow them to choose the amount the editor can withdrawl"*. The input
 * DEFAULTS to the whole available balance — the old all-or-nothing behaviour is
 * still one click — and the button label follows the input, so what you press
 * always says what you are about to ask for.
 *
 * ⚠️ THE INPUT IS A CONVENIENCE, NOT THE RULE. The floor, the ceiling and the
 * two-decimal-place limit are all re-checked on the server
 * (`requestEditorWithdrawal`) against a balance re-read from the database. This
 * file deliberately does no clamping and no rounding: a client that silently
 * "fixed" the number would hide the server's refusal message, which is the only
 * place the real reason is written.
 *
 * ═══ THE ADDRESS IS SHOWN MASKED, INCLUDING TO ITS OWNER ═══════════════════
 * The server only ever returns `ed****@example.com` (the ciphertext is not even
 * selected). The domain survives so an editor can tell WHICH of their addresses
 * is on file — the thing they actually need to check — without the full address
 * sitting in a screenshot, a screen-share, or a support thread.
 */
import { useCallback, useEffect, useRef, useState } from "react";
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
  /** `null` = the US-person question has not been answered yet. */
  usPerson: boolean | null;
  hasTaxForm: boolean;
  taxFormLabel: string | null;
  taxFormFiledAt: string | null;
  /** The Discord payout gate, as `lib/discord/payout-gate.ts` decided it. */
  discord: {
    allowed: boolean;
    reason: string;
    /** Already written to be true in every case. Rendered verbatim. */
    message: string;
    joinUrl: string;
    actionLabel: string;
    /** False = WE could not check. Do not offer a "join" button for that. */
    userActionable: boolean;
  };
  openRequest: {
    id: string;
    amountCents: number;
    amountCredits: string;
    /** The STORED value — "REQUESTED". Not shown to anyone. */
    status: string;
    /**
     * The word to SHOW — "Pending" (owner 2026-08-14). Derived on the server by
     * the one shared helper, so this card and the admin queue cannot call the
     * same row two different things. Never re-derived here.
     */
    statusLabel: string;
    paypalEmailMasked: string;
    requestedAt: string;
  } | null;
}

/**
 * As `GET /api/editor/tax-form` serialises it (`EditorTaxFormStatusDto`).
 * Re-declared here rather than imported because a Next route module is not a
 * shared type home — the same reason `EditorWithdrawalSummaryDto` above is a
 * local shape. The route annotates its response with the real type, so a shape
 * change fails THERE.
 *
 * ⚠️ NOTE WHAT IS ABSENT: no storage key, no download URL, no filename. The
 * editor is told THAT their form is on file, never handed it back.
 */
export interface EditorTaxFormStatusDto {
  usPerson: boolean | null;
  requiredFormType: string | null;
  allowedFormTypes: string[];
  forms: {
    formType: string;
    label: string;
    blankFormUrl: string;
    instructionsUrl: string;
    aboutUrl: string;
    who: string;
  }[];
  onFile: boolean;
  filedFormType: string | null;
  filedLabel: string | null;
  filedAt: string | null;
  satisfied: boolean;
  filedFormMismatch: boolean;
  maxBytes: number;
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
  const [tax, setTax] = useState<EditorTaxFormStatusDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [emailInput, setEmailInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [requesting, setRequesting] = useState(false);
  /**
   * What the editor typed, in CREDITS. `null` = untouched, which renders as the
   * whole available balance. Kept as the STRING they typed — not a number —
   * because a float round-trip is exactly what the server refuses to accept.
   */
  const [amountInput, setAmountInput] = useState<string | null>(null);

  /**
   * ⛳ Same unmount hazard as the editor dashboard's loader, and reachable the
   * same way: `requestWithdrawal` awaits `load()` AFTER its POST, so an editor
   * who asks to be paid and immediately navigates away leaves this refetch in
   * flight. Nothing here is keyed on a changing input, so a plain mounted flag
   * is enough — no token is needed, because there is no newer request to lose
   * a race to, only a dead component to avoid writing into.
   */
  /**
   * ⛳ A MONOTONIC TOKEN, NOT A BOOLEAN. Three attempts got this wrong, so the
   * reasoning is written down.
   *
   *   - teardown-only flag  -> Strict Mode's simulated unmount latches it FALSE
   *                            and nothing restores it; the page never loads.
   *   - flag re-armed on mount -> fixes that, but REVIVES the abandoned first
   *                            request: load#1 was dropped at the simulated
   *                            unmount, the remount sets the flag true again,
   *                            and load#1 then commits. A boolean cannot tell
   *                            "this component is mounted" apart from "MY
   *                            request is still the current one".
   *
   * A token answers the second question, which is the one that matters. Every
   * invocation takes a fresh number; unmount bumps it so nothing outstanding
   * is current. It never needs re-arming, because it is never restored to a
   * previous value — which is exactly why the dashboard's identical guard was
   * immune to the Strict Mode trap this component fell into.
   */
  const loadToken = useRef(0);
  useEffect(
    () => () => {
      loadToken.current += 1;
    },
    [],
  );

  const load = useCallback(async () => {
    const token = ++loadToken.current;
    const isStale = () => token !== loadToken.current;
    try {
      const [wRes, tRes] = await Promise.all([
        fetch("/api/editor/withdrawals", { cache: "no-store" }),
        fetch("/api/editor/tax-form", { cache: "no-store" }),
      ]);
      const [w, t] = await Promise.all([
        wRes.ok ? (wRes.json() as Promise<EditorWithdrawalSummaryDto>) : null,
        tRes.ok ? (tRes.json() as Promise<EditorTaxFormStatusDto>) : null,
      ]);
      if (isStale()) return;
      if (w) setSummary(w);
      if (t) setTax(t);
    } catch {
      // leave whatever was there (or the loading state) in place
    } finally {
      if (!isStale()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * ⛳ The 8s auto-dismiss timer used to be fire-and-forget. Two defects:
   *   1. it fired `setBanner` after unmount — and the most likely moment to
   *      leave this page is right after requesting a withdrawal, which is
   *      exactly when a banner is showing;
   *   2. banners STACKED their timers, so an older one could clear a NEWER
   *      message early. On a money screen that means the confirmation of a
   *      real request can vanish a second after it appears.
   * One ref holds the live timer: a new banner cancels the previous one, and
   * the effect below cancels whatever is outstanding on unmount.
   */
  const bannerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (bannerTimer.current) clearTimeout(bannerTimer.current);
    },
    [],
  );

  function showBanner(message: string) {
    if (bannerTimer.current) clearTimeout(bannerTimer.current);
    setBanner(message);
    bannerTimer.current = setTimeout(() => {
      bannerTimer.current = null;
      setBanner(null);
    }, 8000);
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
      showBanner("Error: network problem, nothing was saved.");
    } finally {
      setSaving(false);
    }
  }

  async function requestWithdrawal(amountCredits: string) {
    if (requesting) return;
    setRequesting(true);
    try {
      const res = await fetch("/api/editor/withdrawals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // A STRING, always. `JSON.stringify({ amountCredits: 15.5 })` would put
        // a float on the wire and the server refuses those on purpose.
        body: JSON.stringify({ amountCredits }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showBanner(`Error: ${data.error ?? "Could not send that request"}`);
        await load();
        return;
      }
      // ⚠️ NOT "your money is on its way". Nothing has been sent.
      showBanner(
        `Requested $${data.request.amountCredits}. Ripple has been asked to pay ` +
          `you. You will be paid to ${data.request.paypalEmailMasked} by hand, ` +
          `so it is not instant.`,
      );
      // Back to "the whole balance", which is now smaller by what was asked.
      setAmountInput(null);
      await load();
    } catch {
      showBanner("Error: network problem, nothing was requested.");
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
  // Untouched input = the whole balance. The old all-or-nothing behaviour is
  // therefore still exactly one click, which is what most editors will do.
  const amount = amountInput ?? summary.availableCredits;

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
            {credits(summary.minimumCents)} credits) to withdraw,{" "}
            <strong>${credits(summary.shortfallCents)}</strong> more to go.
          </p>
        ) : (
          <p className="text-sm text-themed-muted">
            You are over the ${credits(summary.minimumCents)} minimum.
          </p>
        )}

        {/* ⚠️ THE DISCORD GATE. Rendered whenever it is CLOSED, above the
            button it disables, using the server's own sentence — see the
            header. `userActionable` is the ONLY thing decided here: when the
            block is our bot token or a Discord outage there is nothing for the
            editor to click, and offering "Join the Discord" to somebody who is
            already in it is the accusation this whole design avoids. */}
        {!summary.discord.allowed && (
          <div
            data-testid="editor-withdrawal-discord-gate"
            data-discord-reason={summary.discord.reason}
            data-user-actionable={summary.discord.userActionable ? "true" : "false"}
            className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-4"
          >
            <p className="text-sm text-themed">{summary.discord.message}</p>
            {summary.discord.userActionable && (
              <a
                href={summary.discord.joinUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-3 inline-flex h-9 items-center rounded-lg glass-button-primary px-3 text-sm font-medium"
              >
                {summary.discord.actionLabel}
              </a>
            )}
          </div>
        )}

        {summary.openRequest ? (
          /* ⚠️ THE OPEN REQUEST REPLACES THE FORM ENTIRELY — it is not a
             disabled button next to it. One request at a time is the rule
             (owner 2026-08-14, "yeah do 1 withdrawal at a time"), and a dead
             button with no explanation reads as a broken product. The editor
             sees THAT one is open, for HOW MUCH, and WHY they cannot raise a
             second. */
          <div
            data-testid="editor-withdrawal-open-request"
            className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-4"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-[color-mix(in_srgb,var(--color-warning)_18%,transparent)] px-2 py-0.5 text-xs font-medium text-[var(--color-warning)]">
                {summary.openRequest.statusLabel}
              </span>
              <p className="text-sm font-medium text-themed">
                You have asked for ${summary.openRequest.amountCredits}.
              </p>
            </div>
            <p className="mt-1 text-xs text-themed-dim">
              Requested{" "}
              {new Date(summary.openRequest.requestedAt).toLocaleDateString()} ·
              going to {summary.openRequest.paypalEmailMasked}. Ripple pays this
              by hand, so it is not instant. It stays{" "}
              {summary.openRequest.statusLabel.toLowerCase()} until someone marks
              it paid.
            </p>
            <p className="mt-2 text-xs text-themed-dim">
              {/* The honest arithmetic: what is held back, and what is left. */}
              ${summary.openRequest.amountCredits} of your balance is held for
              this request, so ${summary.availableCredits} is available. You can
              only have one request open at a time: once this one is paid or
              cancelled you can ask for the rest.
            </p>
          </div>
        ) : (
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[160px]">
              <label
                htmlFor="editor-withdrawal-amount"
                className="mb-1 block text-xs font-medium text-themed-muted"
              >
                How much (credits)
              </label>
              {/* `inputMode="decimal"` gives a phone the right keypad without
                  making this a `type="number"`, whose browser-normalised value
                  would hand the server a figure the editor never typed. */}
              <input
                id="editor-withdrawal-amount"
                type="text"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmountInput(e.target.value)}
                disabled={!summary.canRequest || requesting}
                aria-describedby="editor-withdrawal-amount-hint"
                className="h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>
            <button
              type="button"
              onClick={() => void requestWithdrawal(amount)}
              disabled={!summary.canRequest || requesting || amount.trim() === ""}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg glass-button-primary px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              {requesting && (
                <RippleLoader variant="inline" hideLabel color="current" label="Requesting" size={14} />
              )}
              {/* The label FOLLOWS the input. A button that says one number
                  while the box says another is how somebody asks for the wrong
                  amount. */}
              Request ${amount.trim() || "0.00"}
            </button>
            <p
              id="editor-withdrawal-amount-hint"
              className="w-full text-xs text-themed-dim"
            >
              Up to ${summary.availableCredits}, at least $
              {credits(summary.minimumCents)}. Two decimal places, no more.
            </p>
          </div>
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
          PayPal address you actually use: payments are sent by hand and a typo
          means somebody else gets your money.
        </p>
      </Card>

      <EditorTaxFormCard
        tax={tax}
        hasDestination={summary.hasDestination}
        onChanged={load}
        onBanner={showBanner}
      />
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE TAX CERTIFICATE — one question, one download, one upload.
 *
 * Owner, 2026-08-09, verbatim: *"can I just send them a form through ripple and
 * they have to fill it out and reupload it into ripple and we're good"*. His
 * editors are in the PHILIPPINES.
 *
 * ═══ ⚠️ THE COPY HAS TO EXPLAIN WHY, BECAUSE THE ANSWER IS COUNTERINTUITIVE ═
 * An editor in Manila being asked for an IRS form will reasonably assume it is
 * a mistake, or that they are being asked to pay US tax. Neither is true: a
 * W-8BEN is the form that says *"I am NOT a US person"*, it is never sent to
 * the IRS, and the payer keeps it. Saying that plainly is the difference
 * between a form that comes back and a support thread.
 *
 * ═══ RIPPLE HOSTS NO BLANK FORM, AND THE LINK SAYS SO ══════════════════════
 * "Download from the IRS" opens `irs.gov`. Handing an editor a Ripple-rendered
 * lookalike would mean they sign something that is not the IRS's document.
 *
 * ⚠️ THE UPLOADED FILE IS NEVER SHOWN BACK. The server returns THAT a form is
 * on file, which one, and when — no key, no link, no preview, not even to the
 * person who uploaded it.
 */
function EditorTaxFormCard({
  tax,
  hasDestination,
  onChanged,
  onBanner,
}: {
  tax: EditorTaxFormStatusDto | null;
  hasDestination: boolean;
  onChanged: () => Promise<void>;
  onBanner: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [formType, setFormType] = useState<string | null>(null);

  if (!tax) {
    return (
      <Card className="p-6">
        <p className="text-sm text-themed-muted">
          Could not load your tax form status. Refresh to try again.
        </p>
      </Card>
    );
  }

  const chosen = formType ?? tax.requiredFormType;

  async function answer(usPerson: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/editor/tax-form", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ usPerson }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onBanner(`Error: ${data.error ?? "Could not save that answer"}`);
        return;
      }
      await onChanged();
    } catch {
      onBanner("Error: network problem, nothing was saved.");
    } finally {
      setBusy(false);
    }
  }

  async function upload(file: File) {
    if (busy) return;
    setBusy(true);
    try {
      const presign = await fetch("/api/editor/tax-form/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          formType: chosen,
          contentType: file.type,
          sizeBytes: file.size,
        }),
      });
      const minted = await presign.json().catch(() => ({}));
      if (!presign.ok) {
        onBanner(`Error: ${minted.error ?? "Could not start that upload"}`);
        return;
      }

      // Straight to storage, exactly as every other uploader in this app does.
      const put = await fetch(minted.uploadUrl, {
        method: "PUT",
        body: file,
        headers: { "Content-Type": minted.contentType },
      });
      if (!put.ok) {
        onBanner("Error: the upload did not finish. Try again.");
        return;
      }

      // ⚠️ The confirm carries the opaque uploadId, never a storage key.
      const confirm = await fetch("/api/editor/tax-form", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uploadId: minted.uploadId }),
      });
      const done = await confirm.json().catch(() => ({}));
      if (!confirm.ok) {
        onBanner(`Error: ${done.error ?? "Could not save that form"}`);
        return;
      }
      onBanner(
        "Got it. Your signed form is on file. You can request a withdrawal " +
          "once you are over the minimum.",
      );
      await onChanged();
    } catch {
      onBanner("Error: network problem, nothing was uploaded.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-6 space-y-4">
      <h2 className="text-lg font-semibold text-themed">Your tax form</h2>

      <p className="text-sm text-themed-muted">
        {/* ⚠️ WHY, before WHAT. See the docblock. */}
        Before Ripple can pay you, we have to keep one signed form on file. If
        you are outside the United States that form is a{" "}
        <strong>W-8BEN</strong>, the form that certifies you are{" "}
        <em>not</em> a US person. It is never sent to the IRS; Ripple just keeps
        it. It has to be on file <strong>before</strong> your first payment, not
        after.
      </p>

      {!hasDestination && (
        <p className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-4 text-sm text-themed-muted">
          Add your PayPal email above first: the tax question is part of
          setting up where you get paid.
        </p>
      )}

      {/* ── STEP 1: the ONE question ── */}
      <div className="space-y-2">
        <p className="text-sm font-medium text-themed">
          Are you a US person? (a US citizen, a US resident, or a US company)
        </p>
        {/* ONE selector, in every state. It used to render two DIFFERENT UIs:
            two buttons while unanswered, then a read-only pill plus an
            "Update answer" button once answered. Owner: "This button is
            confusing. Just have a selector: yes U.S. person or non-U.S.
            person."

            The old answered-state made you click "Update answer" to reveal
            the very choices that had just been on screen — an extra step that
            showed nothing new — and the pill LOOKED like a disabled button
            next to a live one, so the current answer read as the thing you
            could not pick. A segmented control says the same thing in one
            control: both options always visible, the current one marked. */}
        <div
          role="radiogroup"
          aria-label="Are you a US person?"
          className="inline-flex flex-wrap gap-2"
        >
          {(
            [
              { value: true, label: "US person" },
              { value: false, label: "Non-US person" },
            ] as const
          ).map((opt) => {
            const selected = tax.usPerson === opt.value;
            return (
              <button
                key={opt.label}
                type="button"
                role="radio"
                aria-checked={selected}
                // Re-picking the current answer is a no-op, not a write: it
                // would otherwise re-issue the same answer and churn the form
                // state for nothing.
                disabled={busy || !hasDestination || selected}
                onClick={() => void answer(opt.value)}
                className={`inline-flex h-10 items-center rounded-lg border px-4 text-sm font-medium transition-colors disabled:cursor-not-allowed ${
                  selected
                    ? // Selected stays FULLY opaque even though it is disabled —
                      // the generic disabled:opacity-50 would fade the chosen
                      // answer and re-create the "which one is live?" confusion.
                      "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-themed"
                    : "border-themed text-themed hover:bg-[var(--surface-secondary)] disabled:opacity-50"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── STEP 2: the blank form, FROM THE IRS ── */}
      {tax.forms.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium text-themed">
            Download the blank form, print it, sign it
          </p>
          <ul className="space-y-2">
            {tax.forms.map((f) => (
              <li
                key={f.formType}
                className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={f.blankFormUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm font-medium text-[var(--color-primary)] underline"
                  >
                    Form {f.label} (PDF, from the IRS)
                  </a>
                  <a
                    href={f.instructionsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-themed-muted underline"
                  >
                    Instructions
                  </a>
                </div>
                <p className="mt-1 text-xs text-themed-dim">{f.who}</p>
              </li>
            ))}
          </ul>
          <p className="text-xs text-themed-dim">
            {/* Honest about what these links are. */}
            These open the IRS&apos;s own website. Ripple does not host or fill
            in tax forms, and cannot give you tax advice. If you are unsure how
            to complete it, the IRS instructions above are the right place to
            look.
          </p>
        </div>
      )}

      {/* ── STEP 3: send it back ── */}
      {tax.usPerson !== null && (
        <div className="space-y-2">
          <p className="text-sm font-medium text-themed">
            Upload your signed copy
          </p>
          {tax.allowedFormTypes.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {tax.allowedFormTypes.map((t) => {
                const link = tax.forms.find((f) => f.formType === t);
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setFormType(t)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                      chosen === t
                        ? "border-[var(--color-primary)] text-[var(--color-primary)]"
                        : "border-themed text-themed-muted hover:text-themed"
                    }`}
                  >
                    I am filing {link?.label ?? t}
                  </button>
                );
              })}
            </div>
          )}
          <input
            type="file"
            aria-label="Upload your signed tax form"
            accept="application/pdf,image/jpeg,image/png,image/heic"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              // Reset so re-picking the same file fires onChange again.
              e.target.value = "";
              if (file) void upload(file);
            }}
            className="block w-full text-sm text-themed file:mr-3 file:rounded-lg file:border file:border-themed file:bg-[var(--surface-secondary)] file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-themed disabled:cursor-not-allowed disabled:opacity-50"
          />
          <p className="text-xs text-themed-dim">
            A PDF, or a clear photo of the signed page (JPEG, PNG or HEIC).
          </p>
        </div>
      )}

      {busy && (
        <div className="flex items-center gap-2">
          <RippleLoader
            variant="inline"
            hideLabel
            color="current"
            label="Working"
            size={14}
          />
          <span className="text-xs text-themed-dim">Working…</span>
        </div>
      )}

      {/* ── STATUS ── */}
      {tax.onFile ? (
        <div className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-4">
          <p className="text-sm font-medium text-themed">
            {tax.filedLabel} on file
            {tax.filedAt ? ` since ${new Date(tax.filedAt).toLocaleDateString()}` : ""}
            .
          </p>
          <p className="mt-1 text-xs text-themed-dim">
            {/* Say why they cannot see it again. */}
            Ripple keeps this form private and does not show it back to you:
            only Ripple staff can open it, and every time one does it is
            recorded. Uploading a new one replaces it.
          </p>
          {tax.filedFormMismatch && (
            <p className="mt-2 text-xs text-[var(--color-warning)]">
              You changed your answer to the US-person question since filing
              this. Please upload the form that matches your new answer. The
              old one stays on file for payments already made.
            </p>
          )}
        </div>
      ) : (
        <p className="text-xs text-themed-dim">
          No form on file yet. You can keep earning, but withdrawals stay
          blocked until it is.
        </p>
      )}
    </Card>
  );
}
