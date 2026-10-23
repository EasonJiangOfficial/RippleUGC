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
 * ═══ THE LAYOUT (owner 2026-08-27) ════════════════════════════════════════
 * *"redo the design and layout of the earnings page on eidtor sdie to be more
 * compact, theres unnessary text, theres some components tha tcan be in the
 * same row, also bring over the finance earnign claendar from creator side"*.
 *   1. balance + the ask   |  where you get paid   (equal height, see below)
 *   2. the earnings calendar (the SHARED creator component, editor variant)
 *   3. withdrawal history   (full width)
 *   4. your tax form        (full width)
 *
 * ⛔ ONLY PAIR CARDS WHOSE HEIGHTS ARE RELATED. Rows 3 and 4 were ONE row —
 * a one-sentence history card beside a nine-block tax form — and the owner's
 * reply was *"fix these weird gaps on the earnings page"*: the column under
 * history was empty for the whole height of the tax form. Row 1 survives as a
 * pair because both cards are short and it now stretches to a single bottom
 * edge; rows 3 and 4 do not, because history GROWS and the tax form does not.
 * A short card gets the full width instead of a partner it cannot match.
 *
 * ⚠️ WHAT WAS CUT WAS PADDING, NEVER A FACT. The $10 floor, the shortfall, the
 * "requesting does not send money" sentence, the masking warning and the
 * "signed form BEFORE the first payment" rule all still render — each of them
 * is the thing that stops a support ticket or a payment to the wrong PayPal.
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
import { gateActionHref } from "@/components/discord/AutoEditGateNotice";
import {
  EDITOR_WITHDRAWAL_STATUS_LABELS,
  EDITOR_WITHDRAWAL_OPEN_STATUS,
  EDITOR_WITHDRAWAL_SETTLED_STATUS,
  EDITOR_WITHDRAWAL_CANCELLED_STATUS,
} from "@/lib/editor/withdrawal-status";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { MessageKey, Translator } from "@/lib/i18n/catalogue";
import { EditorEarningsCalendar } from "./EditorEarningsCalendar";
import { EditorPayoutDestinationCard } from "./EditorPayoutDestinationCard";
import { EditorOrgChargeCard } from "./EditorOrgChargeCard";
import {
  EditorTaxFormCard,
  type EditorTaxFormStatusDto,
} from "./EditorTaxFormCard";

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
  payoutMethod?: "PAYPAL" | "WISE";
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
    payoutMethod?: "PAYPAL" | "WISE";
    paypalEmailMasked: string;
    requestedAt: string;
  } | null;
  /** EVERY request this editor has raised, newest first. Never another editor's. */
  history: ReadonlyArray<{
    id: string;
    amountCents: number;
    amountCredits: string;
    status: string;
    statusLabel: string;
    requestedAt: string;
    settledAt: string | null;
    cancelledAt: string | null;
    /** Set only on a CANCELLED row. */
    cancelReason: string | null;
  }>;
}

/**
 * Status color, by the STORED value — see `docs/design/ripple-v2-visual-spec.md`:
 * "Status is TYPOGRAPHIC: 7px square dot + micro mono label in the status
 * color. Never a filled pill." Full class strings per status (not composed
 * from a template) so Tailwind's JIT scanner can see them statically.
 */
const HISTORY_STATUS_TAG_CLASS: Record<string, string> = {
  REQUESTED: "border-[var(--color-warning)] text-[var(--color-warning)]",
  SETTLED: "border-[var(--color-success)] text-[var(--color-success)]",
  CANCELLED: "border-[var(--color-danger)] text-[var(--color-danger)]",
};
const HISTORY_STATUS_DOT_CLASS: Record<string, string> = {
  REQUESTED: "bg-[var(--color-warning)]",
  SETTLED: "bg-[var(--color-success)]",
  CANCELLED: "bg-[var(--color-danger)]",
};

/**
 * Re-exported so existing importers of `EditorTaxFormStatusDto` FROM THIS
 * FILE (the component test, mainly) keep resolving — the type itself now
 * lives with the card it describes (`EditorTaxFormCard.tsx`), which the
 * editor onboarding roadmap also imports directly.
 */
export type { EditorTaxFormStatusDto } from "./EditorTaxFormCard";

/** `1050 -> "10.50"`. Integer arithmetic — never `/100` into a float. */
function credits(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const fraction = abs % 100;
  const whole = (abs - fraction) / 100;
  return `${negative ? "-" : ""}${whole}.${String(fraction).padStart(2, "0")}`;
}


/**
 * ⚠️ THE SERVER STILL NAMES THE ROW, AND IT KEEPS NAMING IT.
 * `components/editor/__tests__/editor-earnings-view.component.test.tsx` proves
 * this view does NOT map `REQUESTED` to a word of its own: change only the
 * server's `statusLabel` and the screen follows. That contract is why the
 * lookup below is keyed by the ENGLISH LABEL and not by the stored status.
 *
 * So a label the shared helper (lib/editor/withdrawal.ts) actually produces
 * gets the reader's language, and a label it does NOT produce — a fourth
 * status, or a word somebody deliberately changed server-side — is rendered
 * exactly as it arrived. The server remains the authority on WHAT the row is
 * called; this only translates the three words it is known to say.
 */
const WITHDRAWAL_STATUS_KEYS: Record<string, MessageKey<"earnings">> = {
  [EDITOR_WITHDRAWAL_STATUS_LABELS[EDITOR_WITHDRAWAL_OPEN_STATUS]]:
    "withdraw.status.REQUESTED",
  [EDITOR_WITHDRAWAL_STATUS_LABELS[EDITOR_WITHDRAWAL_SETTLED_STATUS]]:
    "withdraw.status.SETTLED",
  [EDITOR_WITHDRAWAL_STATUS_LABELS[EDITOR_WITHDRAWAL_CANCELLED_STATUS]]:
    "withdraw.status.CANCELLED",
};

function withdrawalStatusWord(
  serverLabel: string,
  t: Translator<"earnings">,
): string {
  const key = WITHDRAWAL_STATUS_KEYS[serverLabel];
  return key ? t(key) : serverLabel;
}

export function EditorEarningsView() {
  const t = useEditorT("earnings");
  const [summary, setSummary] = useState<EditorWithdrawalSummaryDto | null>(null);
  const [tax, setTax] = useState<EditorTaxFormStatusDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<string | null>(null);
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
        // ⚠️ `Error: ` IS THE COLOUR MARKER, NOT COPY — see `banner.startsWith`
        // below. What follows it is the server's own English sentence; only the
        // fallback is translated.
        showBanner(`Error: ${data.error ?? t("withdraw.error.requestFailed")}`);
        await load();
        return;
      }
      // ⚠️ NOT "your money is on its way". Nothing has been sent.
      showBanner(
        t("withdraw.banner.requested", {
          amount: data.request.amountCredits,
          masked: `${data.request.payoutMethod === "WISE" ? "Wise" : "PayPal"} · ${data.request.paypalEmailMasked}`,
        }),
      );
      // Back to "the whole balance", which is now smaller by what was asked.
      setAmountInput(null);
      await load();
    } catch {
      showBanner(`Error: ${t("withdraw.error.network")}`);
    } finally {
      setRequesting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <RippleLoader
          variant="inline"
          label={t("withdraw.loading")}
          size={22}
        />
      </div>
    );
  }

  if (!summary) {
    return (
      <Card className="p-6">
        <p className="text-sm text-themed-muted">{t("withdraw.loadFailed")}</p>
      </Card>
    );
  }

  const masked = summary.paypalEmailMasked;
  // Untouched input = the whole balance. The old all-or-nothing behaviour is
  // therefore still exactly one click, which is what most editors will do.
  const amount = amountInput ?? summary.availableCredits;

  return (
    <div className="space-y-4">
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

      {/* ═══ ROW 1: the balance + the ask, beside where the money goes ══════
          Owner, 2026-08-27: *"theres unnessary text, theres some components
          tha tcan be in the same row"*. The destination is one masked address
          and a Change button — a whole full-width card for that was the
          padding. It sits beside the balance because the two are read
          together: how much, and to where. */}
      {/* ⚠️ NO `lg:items-start` (removed 2026-08-27). Owner: *"fix these weird
          gaps on the earnings page"*. Start-aligning let the short destination
          card keep its natural height and leave dead space beneath it to the
          bottom of the taller balance card. The grid default (stretch) makes
          the two columns the same height, so the row ends in one clean line. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card className="p-5 space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h2 className="text-lg font-semibold text-themed">
              {t("withdraw.available.title")}
            </h2>
            {/* ⚠️ THE $10 FLOOR AND THE SHORTFALL SURVIVE THE TRIM. They are
                the two facts that stop an editor pressing a button that
                cannot work. Only the restatement of the floor in credits went
                — the credits rate is on the line directly below. */}
            <p className="text-xs text-themed-muted">
              {summary.shortfallCents > 0
                ? t("withdraw.minimum.shortfall", {
                    minimum: credits(summary.minimumCents),
                    shortfall: credits(summary.shortfallCents),
                  })
                : t("withdraw.minimum.met", {
                    minimum: credits(summary.minimumCents),
                  })}
            </p>
          </div>

          {/* BOTH units, always. Mono tabular figures for money. */}
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <p className="font-mono text-3xl font-semibold tabular-nums text-themed">
              ${summary.availableCredits}
            </p>
            <p className="text-sm text-themed-dim">
              {t("withdraw.available.rate", {
                credits: summary.availableCredits,
              })}
            </p>
          </div>

          {/* ⚠️ THE DISCORD GATE. Rendered whenever it is CLOSED, above the
              button it disables, using the server's own sentence — see the
              header. `userActionable` is the ONLY thing decided here: when the
              block is our bot token or a Discord outage there is nothing for the
              editor to click, and offering "Join the Discord" to somebody who is
              already in it is the accusation this whole design avoids.

              ⛔ `not_configured` IS SHOWN AGAIN, AND THAT IS THE FIX
              (owner, 2026-08-29). It was suppressed here on 2026-08-28 because
              the server ALSO waived it: `editorDiscordRequirement` answered
              "not_required", `canRequest` stayed TRUE and the roadmap skipped
              the step, so an outage notice really did sit above a live Request
              button. The server was the half that was wrong. A misconfigured
              Discord meant the owner's payout rule ("only if theyre on the
              discord they should be able to be paid out") was silently waived
              for every editor — which was production's real state. The gate now
              answers `indeterminate`, `canRequest` is FALSE, and the honest
              "this is on our side, your balance is untouched" sentence belongs
              directly above the button it explains. Every closed gate renders,
              with no reason-specific exception, which is also why there is no
              longer a second copy of the verdict to drift from — the one this
              file needed was the only reason the inline check existed. */}
          {!summary.discord.allowed && (
            <div
              data-testid="editor-withdrawal-discord-gate"
              data-discord-reason={summary.discord.reason}
              data-user-actionable={summary.discord.userActionable ? "true" : "false"}
              className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-3"
            >
              <p className="text-sm text-themed">{summary.discord.message}</p>
              {/* ⛔ THE HREF IS NOT ALWAYS joinUrl (fixed 2026-08-14).
                  The server sends `joinUrl` (the guild invite) on EVERY outcome,
                  including `not_linked`, whose actionLabel is "Connect Discord".
                  Wiring the label straight to the url sent an editor who needs to
                  LINK to an invite for a server they may already be in — where
                  nothing they do changes the answer, so the button looked broken
                  and the withdrawal stayed shut. `gateActionHref` is the same
                  branch AutoEditGateNotice.tsx already had right; it is imported
                  rather than re-derived so the two cannot drift again. */}
              {summary.discord.userActionable && (
                <a
                  href={gateActionHref(summary.discord)}
                  // The invite is off-site. The link route is OUR redirect and
                  // must stay in this tab, or the callback's redirect lands in a
                  // popup the editor never looks at again.
                  {...(summary.discord.reason === "not_linked"
                    ? {}
                    : { target: "_blank", rel: "noopener noreferrer" })}
                  className="mt-2 inline-flex h-9 items-center rounded-lg glass-button-primary px-3 text-sm font-medium"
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
              className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-[color-mix(in_srgb,var(--color-warning)_18%,transparent)] px-2 py-0.5 text-xs font-medium text-[var(--color-warning)]">
                  {withdrawalStatusWord(summary.openRequest.statusLabel, t)}
                </span>
                <p className="text-sm font-medium text-themed">
                  {t("withdraw.open.asked", {
                    amount: summary.openRequest.amountCredits,
                  })}
                </p>
              </div>
              <p className="mt-1 text-xs text-themed-dim">
                {t("withdraw.open.requestedOn", {
                  date: new Date(
                    summary.openRequest.requestedAt,
                  ).toLocaleDateString(),
                  masked: `${summary.openRequest.payoutMethod === "WISE" ? "Wise" : "PayPal"} · ${summary.openRequest.paypalEmailMasked}`,
                })}
              </p>
              <p className="mt-1 text-xs text-themed-dim">
                {/* ⚠️ THE BALANCE IS NOT REDUCED — owner 2026-08-28. `available`
                    is the FULL balance and `held` is the slice of it awaiting
                    the owner's approval, so the two figures OVERLAP and the copy
                    must never read as though they add up. The wording is
                    asserted by the component test for exactly that reason. */}
                {t("withdraw.open.held", {
                  held: summary.openRequest.amountCredits,
                  available: summary.availableCredits,
                })}
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[140px]">
                <label
                  htmlFor="editor-withdrawal-amount"
                  className="mb-1 block text-xs font-medium text-themed-muted"
                >
                  {t("withdraw.amount.label")}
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
                  className="h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 font-mono text-sm tabular-nums text-themed disabled:cursor-not-allowed disabled:opacity-50"
                />
              </div>
              <button
                type="button"
                onClick={() => void requestWithdrawal(amount)}
                disabled={!summary.canRequest || requesting || amount.trim() === ""}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg glass-button-primary px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
              >
                {requesting && (
                  <RippleLoader
                    variant="inline"
                    hideLabel
                    color="current"
                    label={t("withdraw.requesting")}
                    size={14}
                  />
                )}
                {/* The label FOLLOWS the input. A button that says one number
                    while the box says another is how somebody asks for the wrong
                    amount. */}
                {t("withdraw.cta", { amount: amount.trim() || "0.00" })}
              </button>
              {/* The bounds and the precision, on the same line the input sits
                  on rather than a paragraph of its own. */}
              <p
                id="editor-withdrawal-amount-hint"
                className="pb-2.5 text-xs text-themed-dim"
              >
                {/* ⚠️ NOT A RANGE WHEN THE BALANCE IS UNDER THE FLOOR.
                    "$10.00 to $0.00" reads as a broken product; below the
                    minimum the only true statement is the floor itself. */}
                {summary.shortfallCents > 0
                  ? t("withdraw.amount.hint.floor", {
                      minimum: credits(summary.minimumCents),
                    })
                  : t("withdraw.amount.hint.range", {
                      minimum: credits(summary.minimumCents),
                      available: summary.availableCredits,
                    })}
              </p>
            </div>
          )}

          <p className="text-xs text-themed-dim">
            {/* ⚠️ Say it plainly, and never trim this one away. An editor who
                reads "withdraw" as "sending" will chase a payment that was
                never scheduled. */}
            {t("withdraw.notInstant")}
          </p>
        </Card>

        <EditorPayoutDestinationCard
          masked={masked}
          payoutMethod={summary.payoutMethod}
          onChanged={load}
          onBanner={showBanner}
        />
      </div>

      {/* ═══ ROW 2: the month of pay ════════════════════════════════════════
          Owner, 2026-08-27: *"bring over the finance earnign claendar from
          creator side and adapt it to editors side earnings"*. It is the
          SHARED creator component in its editor variant — see
          components/editor/EditorEarningsCalendar.tsx. */}
      <EditorEarningsCalendar />

      <EditorOrgChargeCard onBanner={showBanner} />

      {/* ═══ ROW 3: your withdrawal requests ═════════════════════════════════
          ⛔ THIS USED TO SHARE A ROW WITH THE TAX FORM, AND THAT WAS THE WORST
          GAP ON THE PAGE (owner, 2026-08-27: *"fix these weird gaps"*). A card
          that is usually one sentence — "No withdrawal requests yet." — was
          pinned beside a nine-block tax form, so the column under it was empty
          for the whole height of the taller card. No column split can fix that:
          the two cards have no relationship between their heights, and history
          GROWS while the tax form does not.
          So they are two full-width rows now. A full-width card cannot leave a
          hole beside it, whatever it contains, and the ledger shape (status and
          date left, amount right) is what a growing list wants anyway. */}
      {/* ⚠️ Radius 0, structural depth, no filled pill — see
          docs/design/ripple-v2-visual-spec.md. Status is the dot+label recipe
          (components/posts/BoostedMark.tsx), never colour alone: the word is
          the signal, colour is the reinforcement. */}
      <Card className="p-5 space-y-3">
        <h2 className="text-lg font-semibold text-themed">
          {t("history.title")}
        </h2>
        {summary.history.length === 0 ? (
          <p className="text-sm text-themed-muted">{t("history.empty")}</p>
        ) : (
          <div className="space-y-3">
            {summary.history.map((row, i) => (
              <div
                key={row.id}
                data-testid="editor-withdrawal-history-row"
                data-status={row.status}
                className={`flex flex-wrap items-start justify-between gap-2 ${
                  i > 0 ? "border-t border-themed pt-3" : ""
                }`}
              >
                <div className="flex flex-col gap-1">
                  <span
                    className={`inline-flex w-fit items-center gap-1 rounded-sm border px-1.5 py-0.5 text-micro font-mono uppercase ${
                      HISTORY_STATUS_TAG_CLASS[row.status] ??
                      "border-themed text-themed-dim"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`h-[7px] w-[7px] shrink-0 ${
                        HISTORY_STATUS_DOT_CLASS[row.status] ?? "bg-themed-dim"
                      }`}
                    />
                    {withdrawalStatusWord(row.statusLabel, t)}
                  </span>
                  {/* ⚠️ ONE WHOLE SENTENCE PER OUTCOME, never a stem plus a
                      glued-on tail: the date and the verb swap places in
                      several of the languages this ships to, and a
                      concatenation would freeze English word order. */}
                  <p className="text-xs text-themed-dim">
                    {row.status === "SETTLED" && row.settledAt
                      ? t("history.requestedAndPaid", {
                          date: new Date(row.requestedAt).toLocaleDateString(),
                          settled: new Date(row.settledAt).toLocaleDateString(),
                        })
                      : row.status === "CANCELLED" && row.cancelledAt
                        ? t("history.requestedAndCancelled", {
                            date: new Date(row.requestedAt).toLocaleDateString(),
                            cancelled: new Date(
                              row.cancelledAt,
                            ).toLocaleDateString(),
                          })
                        : t("history.requestedOn", {
                            date: new Date(row.requestedAt).toLocaleDateString(),
                          })}
                  </p>
                  {row.status === "CANCELLED" && row.cancelReason && (
                    <p className="text-xs text-themed-dim">
                      {t("history.reason", { reason: row.cancelReason })}
                    </p>
                  )}
                </div>
                <p className="font-mono tabular-nums text-sm text-themed">
                  ${row.amountCredits}
                </p>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* ═══ ROW 4: the one-time setup, full width ═══════════════════════════
          The tax form is the tallest thing on this page and the only one an
          editor finishes once and never opens again, so it goes last and takes
          the whole width. Full width is also what let it be COMPACTED (owner:
          *"compact the tax form compoentn"*): at 20rem the "get the form" and
          "send it back" steps could only stack, and stacked is what made it
          tall. See EditorTaxFormCard.tsx. */}
      <EditorTaxFormCard
        tax={tax}
        hasDestination={summary.hasDestination}
        onChanged={load}
        onBanner={showBanner}
      />
    </div>
  );
}
