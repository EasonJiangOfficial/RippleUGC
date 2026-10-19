"use client";

/**
 * BoostCampaignPanel — the creator's view of a campaign's fulfilment rail, and
 * the ONLY control in the product that turns boosting on or off.
 *
 * ═══ WHAT IT HAS TO SAY BEFORE IT ASKS FOR MONEY ═══════════════════════════
 * A boosted campaign is the only RECURRING charge in the product: 30 credits a
 * month, every month, for as long as it is on. So this panel is written to make
 * four facts unmissable BEFORE the creator confirms, because each one is a
 * support ticket if they discover it afterwards:
 *
 *   1. WHETHER THIS ONE IS FREE. Owner, 2026-08-31: *"no for pro it's 1
 *      boosted campaign included, with a ceiling of 3"*. Pro's FIRST is free;
 *      its 2nd and 3rd cost 30 credits a month each. Max includes THREE and
 *      sells every one after that at the same price, with no ceiling (owner,
 *      2026-08-31: *"3 boosted ugc deals are included in the subscription …
 *      theres no cap of how many they can pay for"*). A
 *      creator told "30 credits" when the answer is "included" will not press
 *      the button, and one told "included" when the answer is 30 credits a
 *      month for ever will open a ticket.
 *   2. HOW MUCH OF THE INCLUSION IS LEFT. "1 of 1" is the number that explains
 *      why the next one costs. ⛔ Where the INCLUSION is unlimited it reads
 *      "Unlimited" — that is ADMIN-shaped now, not Max — never
 *      "3 of Infinity" and never "3 of null" (`Infinity` does not survive JSON;
 *      the wire spelling of unlimited is `null`).
 *   3. WHAT HAPPENS AT THE CEILING. Owner: *"Once they meet the three, then
 *      obviously make them upgrade to max"*. A Pro creator at THREE is REFUSED
 *      with a link to Max — never quoted a price, never offered a top-up. That
 *      is the CEILING, two above the inclusion.
 *   4. THAT TURNING IT OFF DOES NOT REFUND THE MONTH. Stated on the OFF
 *      confirmation, where it is actionable, not buried in terms.
 *   5. WHAT THE MONEY BUYS, BEFORE THE NUMBER (added 2026-08-15, owner: "make
 *      sure people understand that a boosted campaign allows them to auto-post
 *      and auto-warm up when they try to upgrade"). This panel used to open the
 *      OFF→ON branch with a price and name no benefit at all, so the only
 *      creator who ever read the word "Boosted" as a capability was one who had
 *      already paid. The copy is the SHARED `BOOSTED_BENEFIT_*` constants, not
 *      a local restatement — see their docblock for why the wording avoids both
 *      "automatic" and the deleted product's "auto warmup".
 *
 * ═══ THE CONFIRM STEP IS NOT DECORATION ════════════════════════════════════
 * A one-click paid boost is a 30-credit charge behind a single stray tap on a
 * card the creator opened to check their post schedule. Every boost is
 * two-step (quote → confirm): the paid ones because of the money, the free
 * ones because boosting is ONE-WAY for a creator.
 *
 * ⚠️ THE PANEL NEVER DECIDES THE PRICE. Every number here comes from
 * `GET /api/campaigns/:id/boost`, which reads the same
 * `quoteCampaignBoost` the charge path uses (lib/plan/boosted-campaigns.ts).
 * A client-side `included - used` would be a second implementation of the
 * pricing rule and would drift from the one that debits.
 *
 * ⚠️ IT RENDERS NOTHING when boosting is unavailable (the `fulfilment` /
 * `boostedAt` migrations are written and deliberately unapplied). It USED to
 * also render nothing on a joined replica; owner 2026-08-26 overruled that
 * (*"you would have to upgrade it on the page"*), so a joined UGC Deal gets
 * the same panel as any other.
 *
 * SEMANTIC TOKENS ONLY. No raw hex; controls sit at `text-control` through the
 * shared Button primitive.
 */

import { notifyCreditsChanged } from "@/components/credits/credits-changed";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  INCLUDED_FOR_ADMINS,
  isUnlimitedCredits,
  useCreditBalance,
} from "@/components/credits/use-credit-balance";
import Link from "next/link";
import { CalendarClock } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { InfoTip } from "@/components/ui/InfoTip";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { BoostedMark } from "@/components/posts/BoostedMark";
import { PARTNER_CALL_PARTNER_MARKS_COPY } from "@/lib/creator/partner-call";
import { PLAN_UPGRADE_ACTION } from "@/lib/plan/refusal-action";
import {
  BOOSTED_BENEFIT_HEADLINE,
  BOOSTED_BENEFIT_POINTS,
  BOOSTED_DEAL_TOP_UP_ACTION,
  boostedDealUncoveredMessage,
  isUnlimitedIncluded,
  planBoostCapMessage,
} from "@/lib/plan/boosted-campaigns";

export interface BoostPreviewWire {
  available: boolean;
  eligible: boolean;
  campaignId: string;
  boosted: boolean;
  boostedAt: string | null;
  activeCount: number;
  /** ⛔ `null` means UNLIMITED (Max), never zero. Never `?? 0` it. */
  entitledCount: number | null;
  remainingIncluded: number | null;
  /** The CEILING (Pro 3), not the inclusion (Pro 1). `null` is unlimited. */
  ceilingCount: number | null;
  chargeCredits: number;
  recurringCredits: number;
  cycleKey: string;
  nextChargeAt: string | null;
  balanceCredits: number | null;
  shortfallCredits: number;
  blockedReason: string | null;
  /**
   * ⛳ SETUP, NOT PURCHASE (owner 2026-08-31). True when this deal's partner
   * call has not been attested. On a BOOSTED deal it means "your accounts
   * cannot be connected yet"; it NEVER means the boost is incomplete.
   */
  partnerCallRequired?: boolean;
  partnerCallBookingUrl?: string | null;
  /** A full admin: never debited. `chargeCredits` is still the real price
   *  (the POST's accepted maximum); the copy says "Included for admins". */
  unlimited?: true;
  /**
   * ⛳ OWNER 2026-10-19. `false` on a BOOSTED deal whose Boosted posting the
   * plan no longer covers: the deal stays boosted, new Boosted posts are
   * blocked, and the creator may switch it to normal posting. `null` on a
   * NORMAL deal. Absent on a stale payload: treated as covered.
   */
  boostedPostingCovered?: boolean | null;
  /** Why it is uncovered: the plan (upgrade) or an unpaid monthly charge (top-up). */
  boostedPostingUncoveredReason?: "PLAN" | "UNPAID" | null;
}

/** UTC date, spelled the way the rest of the creator surfaces spell one. */
function formatDay(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function BoostCampaignPanel({
  campaignId,
  onChanged,
  flush = false,
}: {
  campaignId: string;
  /** Lets the page refresh its own campaign copy after a flip. */
  onChanged?: () => void;
  /**
   * ⛳ COMBINED SECTION (owner, 2026-09-01: *"combine these sections"*). On a
   * partner-rail deal the deal page renders this panel and
   * `BoostedAccountCards` inside ONE card, so the panel drops its own card
   * chrome rather than nesting a card in a card. Everything else is identical.
   */
  flush?: boolean;
}) {
  const [rawPreview, setPreview] = useState<BoostPreviewWire | null>(null);
  // ADMIN is never charged. The server's quote is left alone for the POST
  // (`rawPreview` feeds `maxChargeCredits`), but what is PRINTED reads as
  // included: no price, no renewal line, no shortfall, no disabled button.
  const { balance: creditBalance } = useCreditBalance();
  const adminIncluded = isUnlimitedCredits(creditBalance);
  const preview = useMemo(
    () =>
      rawPreview && adminIncluded
        ? { ...rawPreview, chargeCredits: 0, recurringCredits: 0, shortfallCredits: 0 }
        : rawPreview,
    [rawPreview, adminIncluded],
  );
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  // Only "on" now. The creator has no way OFF (owner 2026-08-26).
  const [confirming, setConfirming] = useState<"on" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [shortfall, setShortfall] = useState<number | null>(null);
  /**
   * ⛳ THE BOOST OFFER IS OPT-IN ON A NORMAL DEAL (owner, 2026-08-26).
   *
   * Owner: *"why is booking showing up on normal campaigns, it should only be
   * on boosted campaigns"*. The card is headed "Normal posting" and then, on a
   * deal that is NOT boosted, printed the BOOSTED benefits — "The Ripple team
   * warms your accounts up and posts for you", "Your connected accounts are
   * warmed up before they post" — and a "book a partner call" CTA. Every one
   * of those sentences is FALSE of a normal deal, which posts through the API
   * with nobody touching it. The card was describing a product the creator had
   * not bought.
   *
   * So the boost material now sits behind an explicit "Boost this UGC Deal".
   * Chosen over deleting it outright (the other option put to the owner)
   * because `PARTNER_CALL_REQUIRED` is a BLOCKER: a creator who cannot boost
   * until they book has to be able to find out why, and the deal page is where
   * they look. Hiding it entirely moves the dead end rather than removing it.
   *
   * Boosted deals are unaffected — `preview.boosted` renders its own section.
   */
  const [boostOfferOpen, setBoostOfferOpen] = useState(false);
  /** Two-step switch to normal posting, only on an uncovered deal. */
  const [confirmingSwitch, setConfirmingSwitch] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/campaigns/${campaignId}/boost`, {
        cache: "no-store",
      });
      if (!res.ok) {
        setPreview(null);
        return;
      }
      setPreview((await res.json()) as BoostPreviewWire);
    } catch {
      setPreview(null);
    } finally {
      setLoading(false);
    }
  }, [campaignId]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = useCallback(
    // POST only. DELETE (unboost) moved behind the BOOSTED_CAMPAIGNS
    // capability and is not reachable from a creator surface.
    async (method: "POST") => {
      setBusy(true);
      setMessage(null);
      setShortfall(null);
      try {
        const res = await fetch(`/api/campaigns/${campaignId}/boost`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ maxChargeCredits: rawPreview?.chargeCredits }) });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          shortfallCredits?: number;
          reason?: string;
        };
        if (!res.ok) {
          if (data.reason === "PRICE_CHANGED") { setConfirming(null); await load(); }
          setMessage(data.error ?? "That did not work. Try again.");
          // A balance refusal carries the number the top-up nudge needs. Kept
          // separate from the message so the client never has to parse prose.
          if (typeof data.shortfallCredits === "number") {
            setShortfall(data.shortfallCredits);
          }
          return;
        }
        notifyCreditsChanged();
        setConfirming(null);
        await load();
        onChanged?.();
      } catch {
        setMessage("That did not work. Try again.");
      } finally {
        setBusy(false);
      }
    },
    [campaignId, load, onChanged, rawPreview?.chargeCredits],
  );


  /**
   * ⛳ THE CREATOR'S WAY OUT ON AN UNCOVERED DEAL (owner, 2026-10-19: *"u
   * cant post more vids unless u switch it back to normal campaign"*). The
   * server allows this DELETE from a creator only while the deal is
   * uncovered; a covered deal stays one-way.
   */
  const switchToNormal = useCallback(async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/campaigns/${campaignId}/boost`, { method: "DELETE" });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setMessage(data.error ?? "That did not work. Try again.");
        return;
      }
      setConfirmingSwitch(false);
      await load();
      onChanged?.();
    } catch {
      setMessage("That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  }, [campaignId, load, onChanged]);

  if (loading) {
    return (
      <div className="surface-card flex items-center gap-3 p-5">
        <RippleLoader variant="inline" hideLabel label="Loading boosting" />
        <span className="text-body-sm text-themed-muted">Checking boosting…</span>
      </div>
    );
  }

  // Nothing renders when the feature cannot work here. See the header.
  if (!preview || !preview.available) return null;
  // ⚠️ THE JOINED-REPLICA SILENCE WAS HERE AND IS GONE (owner 2026-08-26).
  // A joined UGC Deal now gets the same "Boost this UGC Deal" button as any
  // other, which is the "upgrade it on the page" route the owner described.
  if (preview.blockedReason === "NOT_FOUND") return null;

  /**
   * ⛳ ONE BOOKING ACTION, NOT TWO (owner, 2026-08-31: *"this is too much
   * text"*). "Open the booking calendar" was printed TWICE on a boosted deal
   * with no booked call: once as the setup-step CTA and once as the quiet
   * always-on footnote below. Deriving both from one flag means the footnote
   * cannot re-double the CTA. The footnote still stands alone in every state
   * where the CTA is absent, which is the owner's 2026-08-27 rule (*"have the
   * booking button always availble on the page"*) intact.
   */
  /**
   * ⛳⛳ 2026-09-01 — THE BOOKING BUTTON IS NO LONGER GATED ON THE CALL BEING
   * OUTSTANDING. Owner, on a boosted UGC Deal with all four platforms
   * unconnected: *"wheres the book call button on this, its cgone"*.
   *
   * WHAT WAS WRONG, AND IT WAS THE GATE, NOT A MISSING BUTTON. Until today
   * this deal page carried FIVE booking controls: one per platform card, from
   * `BoostedAccountCards`' own `/api/creator/partner-call` fetch, plus this
   * one. The per-platform four went (owner, same day: *"move book meeting
   * button to only one place on the card"*), which left this as the ONLY one
   * — and this one was conditional on `partnerCallRequired`, so any state
   * where that is false had a deal telling the creator to book a call with
   * nothing to press.
   *
   * ⚠️⚠️ THE GENERAL LESSON, WORTH MORE THAN THIS FIX: FOUR REDUNDANT BUTTONS
   * WERE HIDING ONE BROKEN CONDITION. The gate had been wrong for as long as
   * both existed; nobody could see it, because whenever it closed there were
   * still four other ways to book. Deleting duplication does not create that
   * class of bug, it REVEALS it. So when consolidating N copies of a control
   * down to one, the survivor's condition is the thing to audit first, and it
   * is almost never the one you were about to change. Check it against the
   * states the deleted copies covered, not against the state you are looking
   * at.
   *
   * ⛔ SO THE BUTTON NOW ASKS ONLY "IS THERE SOMEWHERE TO BOOK": a boosted
   * deal with a configured URL always shows it. `partnerCallRequired` still
   * governs the SENTENCE beside it ("Last step: connect your accounts"),
   * which is genuinely about an outstanding call — but never the control.
   * A creator whose call is already marked can still need another one, and
   * that was already the owner's rule on 2026-08-27: *"have the booking
   * button always availble on the page"*.
   *
   * ⛔ AND A DEAL WITH NOTHING CONNECTED IS THE STATE THAT MATTERS MOST. It is
   * exactly when the call is the only way forward, so nothing here may read
   * the account count. Pinned by the zero-accounts case in this component's
   * test file.
   */
  const showBookingButton = Boolean(
    preview.eligible && preview.boosted && preview.partnerCallBookingUrl,
  );
  const showPartnerCall =
    preview.eligible && preview.boosted && Boolean(preview.partnerCallRequired);
  /**
   * ⛔ `null` IS UNLIMITED ON THIS WIRE, NOT UNKNOWN AND NOT ZERO. MAX includes
   * `Infinity` boosted UGC Deals since 2026-08-31, `JSON.stringify(Infinity)`
   * is `null`, and the server maps it deliberately (`includedCountForWire`).
   * Reading it as 0 here would tell a MAX subscriber they include nothing.
   */
  const unlimitedIncluded = isUnlimitedIncluded(preview.entitledCount);
  const uncovered = preview.boosted && preview.boostedPostingCovered === false;
  const uncoveredUnpaid = preview.boostedPostingUncoveredReason === "UNPAID";
  const uncoveredAction = uncoveredUnpaid ? BOOSTED_DEAL_TOP_UP_ACTION : PLAN_UPGRADE_ACTION;
  const boostedSince = formatDay(preview.boostedAt);
  const nextCharge = formatDay(preview.nextChargeAt);

  return (
    <div className={flush ? "space-y-4" : "surface-card space-y-4 p-5"}>
      {/* ⛳⛳ ONE LINE, NOT FOUR (owner, 2026-09-01, on a screenshot of this
          block: *"all this could be on one line use up the space better"*).
          The chip, the since-date, both counts and the booking action were
          four stacked rows separated by hairlines, each about a third of the
          card wide, with the whole right-hand side empty. They are one flex
          row now: the rules are gone (they were dividing a single fact into
          four), and the booking group takes `sm:ms-auto` so it lands at the
          right edge instead of leaving that space blank.

          ⚠️ IT WRAPS, IT DOES NOT SQUEEZE. `flex-wrap` on the row and
          `whitespace-nowrap` inside each group means a 390px phone stacks the
          three groups whole; nothing breaks "1 of 1" across two lines. */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <p className="font-mono text-micro uppercase text-themed-muted">
            Fulfilment
          </p>
          {/* ⛳⛳ ONE "BOOSTED", NOT THREE (owner, 2026-08-31, on a screenshot
              of this panel: *"this is too much text, redesign this to express
              it in i icons or ui somewhere or simplify it into a few words"*).

              The header printed the word THREE times in four lines: a
              Zap-prefixed <h2>, the BoostedMark badge beside it, and again in
              "Boosted since ...". The badge IS the heading now, so the
              duplicate cannot come back by drift, and the Zap went with it
              (the mark carries its own rocket, which is the product's glyph
              for boosted).

              ⛳⛳ `boosted` AND NOTHING ELSE — this is `fulfilment`, over the
              wire. Owner, 2026-08-31: *"voice cursor is a boosted campaign
              what do you mean pending"*. This line used to also read
              `boostPending`, so it said "Boosted" with a BOOSTED badge for a
              deal the database recorded as NORMAL. A screen must not assert
              what the database denies. */}
          <h2
            className={
              preview.boosted
                ? "flex min-w-0 items-center"
                : "text-heading-3 text-themed"
            }
          >
            {preview.boosted ? <BoostedMark /> : "Normal posting"}
          </h2>
          {preview.boosted && boostedSince && (
            <span className="font-mono text-micro tabular-nums text-themed-muted">
              Since {boostedSince}
            </span>
          )}
          {/* ⛳⛳ WHERE THE IRREVERSIBILITY LINE WENT, AND WHY HERE.
              *"Boosting stays on ... cannot be switched back to normal from
              here"* used to be a standalone paragraph at the foot of the card.
              It is now in TWO places, each chosen for when the creator needs
              it:

                · BEFORE the act, VISIBLY, in `boost-confirm-copy` below —
                  the one screen where the consequence is still avoidable.
                · AFTER the act, HERE, on the status badge's own `i` — the
                  thing a creator looks at to ask "what is this deal?". It is
                  informational by then: the irreversible step is behind them.

              ⛔ It is deliberately NOT parked on an icon nobody visits. This
              tip sits on the line that answers "is this deal boosted", which
              is the line they are already reading. */}
          <InfoTip
            side="bottom"
            label={preview.boosted ? "About boosting" : "About normal posting"}
            testId={
              preview.boosted ? "boost-one-way-copy" : "normal-posting-info"
            }
          >
            {uncovered ? (
              <>
                {BOOSTED_BENEFIT_HEADLINE} This UGC Deal is still boosted, but
                {uncoveredUnpaid
                  ? " Boosted posting on it is paused until its monthly charge goes through."
                  : " your plan no longer includes Boosted posting for it."}
              </>
            ) : preview.boosted ? (
              <>
                {BOOSTED_BENEFIT_HEADLINE} Boosting stays on for this UGC Deal.
                It cannot be switched back to normal from here. If you need it
                changed, contact the team.
              </>
            ) : (
              "Non-phone posting. Free on every plan, and unlimited. It needs an account that is already warmed up."
            )}
          </InfoTip>
        </div>

        {/* ── The inclusion counter. Fact (2): how much is left before it costs. ── */}
      {/* ⛳ NO CREDIT BALANCE HERE (owner, 2026-09-01: *"combine these
          sections, dont mention credit balance"*). The stat was deleted from
          the VIEW only: `balanceCredits` still crosses the wire, because the
          same payload's `shortfallCredits` is what prints "you are N credits
          short" on the confirm step, and the ledger is untouched. Two stats
          left, and they are INLINE now — label then number on one line each,
          instead of a stacked label over a number. Two lines of height became
          one, which is what let the whole block collapse to a single row.

          ⛔ AND THEY STAY TWO STATS, EACH WITH ITS OWN LABEL. They both read
          "1 of 1" on a Pro deal with one boost, which is exactly the moment a
          reader assumes the label is duplicated — so each label sits directly
          against its own number rather than in a header row that could be read
          as belonging to either. They answer different questions: how much of
          the PLAN'S ALLOWANCE is spent, and how many are LIVE against the
          ceiling. Merging them would delete the fact that explains why the
          next boost costs. */}
        {preview.eligible && (
          <dl className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
            <div className="flex items-baseline gap-2 whitespace-nowrap">
              <dt className="font-mono text-micro uppercase text-themed-muted">
                Included used
              </dt>
              <dd
                data-testid="boost-included-used"
                className="font-mono text-mono-data tabular-nums text-themed"
              >
                {unlimitedIncluded
                  ? "Unlimited"
                  : `${Math.min(preview.activeCount, preview.entitledCount ?? 0)} of ${preview.entitledCount ?? 0}`}
              </dd>
            </div>
            <div className="flex items-baseline gap-2 whitespace-nowrap">
              <dt className="font-mono text-micro uppercase text-themed-muted">
                Boosted now
              </dt>
              {/* ⛳ THE CEILING, ON SCREEN. "2 of 3" is the fact that explains
                  why a 4th is refused, and it is a DIFFERENT number from
                  "Included used" beside it (Pro: 1 free, 3 allowed). Max has
                  no denominator to print. */}
              <dd
                data-testid="boost-active-of-ceiling"
                className="font-mono text-mono-data tabular-nums text-themed"
              >
                {isUnlimitedIncluded(preview.ceilingCount)
                  ? preview.activeCount
                  : `${preview.activeCount} of ${preview.ceilingCount ?? 0}`}
              </dd>
            </div>
          </dl>
        )}

        {/* ── ⛳⛳ THE CALL, AFTER THE BOOST — A NEXT STEP, NOT A BLOCKER ────
            Owner, 2026-08-31: *"yeah require a booked meeting to get social
            media accounts set up for boosted campaigns but dont make it make the
            boosted account pending"*.

            ⚠️ THE CONDITION IS `preview.boosted`, THE EXACT OPPOSITE OF WHAT IT
            WAS. This block used to render INSTEAD of the boost button and gated
            the purchase; it now renders only ONCE THE DEAL IS BOOSTED AND PAID,
            because that is when connecting accounts becomes the next thing to
            do. A creator whose call has not happened has still bought exactly
            what they bought.

            ⛔ THE COPY CARRIES THAT DIFFERENCE AND MUST KEEP CARRYING IT. Not
            "book before boosting" (their purchase is done), not "waiting" or
            "pending" (nothing is). It names the ONE thing the call unlocks:
            getting their handles connected.

            ⛳⛳ FOUR SENTENCES BECAME FIVE WORDS AND A BUTTON (owner,
            2026-08-31: *"this is too much text ... simplify it into a few
            words"*). Three separate paragraphs explained the same call: a
            heading, a 41-word "why", and a 26-word "who ticks it off". The
            ACTION is what has to be unmissable, so the action leads and the
            three paragraphs collapsed into the one `i` beside it. The
            "there is nothing to tick off here" half is still the SHARED
            `PARTNER_CALL_PARTNER_MARKS_COPY`, not a local restatement, so this
            panel, the wizard step and the creator card cannot drift apart. */}
        {showBookingButton && (
          <div
            data-testid="boost-partner-call"
            className="flex flex-wrap items-center gap-x-3 gap-y-2 sm:ms-auto"
          >
            {preview.partnerCallBookingUrl && (
              <a
                href={preview.partnerCallBookingUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="boost-partner-call-book"
                className="inline-flex h-9 shrink-0 items-center gap-1.5 border border-[var(--border-strong)] px-3.5 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
              >
                <CalendarClock className="h-4 w-4" aria-hidden="true" />
                Book the setup call
              </a>
            )}
            {/* ⛳ THE SENTENCE IS THE PART THAT IS ABOUT AN OUTSTANDING CALL,
                so it keeps the `partnerCallRequired` gate the BUTTON gave up.
                Once the partner has marked the call, "Last step" is no longer
                true, but the way to book another one still has to be here. */}
            {showPartnerCall && (
              <p className="min-w-0 text-body-sm text-themed-muted">
                Last step: connect your accounts.
              </p>
            )}
            {/* ⛔ NO ATTEST BUTTON (owner 2026-08-26): "on the creator side you
                cant mark the call as booked from creator side, the admin partner
                can only do that". The booking link stays; the tick moved to
                POST /api/admin/partner-calls behind the PARTNER_CALLS
                capability. */}
            <InfoTip
              side="top"
              label="About the setup call"
              testId="boost-partner-call-partner-marks"
            >
              This UGC Deal is boosted and live. On the call a Ripple partner logs
              into your social accounts and connects them on that call, the one
              part of setup that cannot be done self serve on a boosted deal.{" "}
              {PARTNER_CALL_PARTNER_MARKS_COPY}
            </InfoTip>
          </div>
        )}
      </div>

      {/* ── ⛳ UNCOVERED: the deal stays boosted, Boosted posting is paused.
          Owner, 2026-10-19: *"naw it'll just be there but u cant post more
          vids unless u switch it back to normal campaign"*. The sentence is the
          SERVER's own refusal (BOOSTED_DEAL_UNCOVERED_MESSAGE), so this screen
          and every 403 say the same thing, and both ways out are buttons. ── */}
      {uncovered && (
        <div data-testid="boost-uncovered" className="space-y-3 border-t border-[var(--hairline)] pt-4">
          <p className="text-body-sm text-themed">{boostedDealUncoveredMessage(preview.boostedPostingUncoveredReason)}</p>
          {confirmingSwitch ? (
            <div className="space-y-3">
              <p data-testid="boost-switch-confirm-copy" className="text-body-sm text-themed-muted">
                Switch this UGC Deal to normal posting? Boosted posts the posting
                partner already holds still go out, including held ones once you
                approve them. The accounts the posting partner runs are removed
                from this deal; your own accounts stay.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => void switchToNormal()} isLoading={busy} data-testid="boost-switch-confirm">
                  Switch to normal posting
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmingSwitch(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Button
                size="sm"
                variant="secondary"
                data-testid="boost-switch-to-normal"
                onClick={() => setConfirmingSwitch(true)}
              >
                Switch to normal posting
              </Button>
              <Link
                href={uncoveredAction.href}
                data-testid="boost-uncovered-upgrade"
                className="text-body-sm font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]"
              >
                {uncoveredAction.label}
              </Link>
            </div>
          )}
        </div>
      )}

      {/* ── Not on a plan that can boost at all. Say what would change it. ── */}
      {!preview.eligible && !preview.boosted && (
        <div className="border-t border-[var(--hairline)] pt-4">
          <p
            data-testid="boost-ineligible"
            className="text-body-sm text-themed-muted"
          >
            {BOOSTED_BENEFIT_HEADLINE} Your plan does not include it. Pro
            includes one boosted UGC Deal and allows up to three. Max includes
            three and has no limit on how many more you can buy.
          </p>
          {/* ⚠️ THE LINK THAT WAS NEVER HERE. This panel named the two plans
              that would fix the refusal and shipped nothing to press — the
              file did not import `next/link` at all. Reference pattern:
              components/posts/composer/BatchMaterialScreen.tsx (reason on the
              page, real <Link> beneath it, same classes). Href and label come
              from the SHARED `PLAN_UPGRADE_ACTION`, so this panel, the
              wizard's FulfilmentChoice and the boosted picker cannot drift to
              three different destinations. */}
          <Link
            href={PLAN_UPGRADE_ACTION.href}
            data-testid="boost-ineligible-upgrade"
            className="mt-1.5 inline-block text-body-sm font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]"
          >
            {PLAN_UPGRADE_ACTION.label}
          </Link>
        </div>
      )}

      {preview.eligible && preview.blockedReason === "ARCHIVED" && (
        <p className="text-body-sm text-themed-muted">
          This UGC Deal is archived. Restore it to boost it.
        </p>
      )}

      {/* Trial-funded account beyond its 1-campaign cap (owner, 2026-08-14).
          Same reason server-side: TRIAL_BOOST_CAP. */}
      {preview.eligible && preview.blockedReason === "TRIAL_BOOST_CAP" && (
        <div>
          <p data-testid="boost-trial-cap" className="text-body-sm text-themed-muted">
            Your trial includes 1 boosted UGC Deal. Upgrade to Pro or Max to
            boost more.
          </p>
          {/* Same refusal class as PLAN_NOT_ELIGIBLE above — a plan change is
              what resolves it (the server agrees: TRIAL_BOOST_CAP is one of the
              two reasons `REFUSAL_IS_UPGRADEABLE` marks true in
              app/api/campaigns/[id]/boost/route.ts), so it earns the same exit
              rather than being the one upsell left inert. */}
          <Link
            href={PLAN_UPGRADE_ACTION.href}
            data-testid="boost-trial-cap-upgrade"
            className="mt-1.5 inline-block text-body-sm font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]"
          >
            {PLAN_UPGRADE_ACTION.label}
          </Link>
        </div>
      )}

      {/* ⛳ AT THE CAP, THE WAY OUT IS MAX — owner, 2026-08-31: *"Once they
          meet the three, then obviously make them upgrade to max, which is
          unlimited boosted campaigns"*. Only PRO can reach this: MAX includes
          unlimited. The sentence is the SERVER's own refusal
          (`planBoostCapMessage`), so the screen and the 403 cannot drift. */}
      {preview.eligible && preview.blockedReason === "PLAN_BOOST_CAP" && (
        <div className="border-t border-[var(--hairline)] pt-4">
          <p data-testid="boost-plan-cap" className="text-body-sm text-themed-muted">
            {planBoostCapMessage(preview.ceilingCount ?? 0)}
          </p>
          <Link
            href={PLAN_UPGRADE_ACTION.href}
            data-testid="boost-plan-cap-upgrade"
            className="mt-1.5 inline-block text-body-sm font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]"
          >
            {PLAN_UPGRADE_ACTION.label}
          </Link>
        </div>
      )}

      {/* ── THE OPT-IN. Nothing about boosting shows until this is clicked. ── */}
      {/* ⛔ AND NOT WHEN THE ANSWER IS ALREADY "NO". A refusal is on screen
          (PLAN_BOOST_CAP, TRIAL_BOOST_CAP, ARCHIVED) and the offer below only
          renders for `blockedReason === null` — so without this the panel
          printed the reason they cannot boost and then a button that does
          nothing at all when pressed. */}
      {preview.eligible &&
        !preview.boosted &&
        !boostOfferOpen &&
        preview.blockedReason === null && (
        <div className="border-t border-[var(--hairline)] pt-4">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="boost-offer-open"
            onClick={() => setBoostOfferOpen(true)}
          >
            {preview.chargeCredits > 0 ? `Boost this UGC Deal: ${preview.chargeCredits} credits` : `Boost this UGC Deal: ${adminIncluded ? INCLUDED_FOR_ADMINS.toLowerCase() : "included"}`}
          </Button>
          {preview.chargeCredits > 0 && <p className="mt-2 text-body-sm text-themed-muted">Renews at {preview.recurringCredits} credits each billing period.</p>}
        </div>
      )}

      {/* ── OFF → ON ─────────────────────────────────────────────────────── */}
      {preview.eligible &&
        !preview.boosted &&
        boostOfferOpen &&
        preview.blockedReason === null && (
        <div className="space-y-3 border-t border-[var(--hairline)] pt-4">
          {/* ⛳ WHAT THEY GET, BEFORE WHAT IT COSTS (owner, 2026-08-14: "make
              sure people understand that a boosted campaign allows them to
              auto-post and auto-warm up when they try to upgrade"). Until now
              this branch opened with a PRICE and never named a single benefit
              — a price with no benefit next to it reads as a tax, and the word
              "Boosted" only appeared once the creator had already paid. The
              strings are the SHARED ones (components/posts/BoostedMark.tsx),
              so this screen, the fulfilment choice and the boosted picker say
              one thing rather than three. */}
          <div data-testid="boost-benefits" className="space-y-1.5">
            <p className="text-body-sm font-medium text-themed">
              {BOOSTED_BENEFIT_HEADLINE}
            </p>
            <ul className="space-y-1">
              {BOOSTED_BENEFIT_POINTS.map((point) => (
                <li
                  key={point}
                  className="flex items-start gap-2 text-body-sm text-themed-muted"
                >
                  <span
                    aria-hidden="true"
                    className="mt-[7px] h-[7px] w-[7px] shrink-0 bg-[var(--color-primary)]"
                  />
                  <span>{point}</span>
                </li>
              ))}
            </ul>
          </div>

          {/* ⛳ TWO BRANCHES, BECAUSE THERE ARE TWO ANSWERS. Inside the
              inclusion it is free; in the PAID band above it (Pro's 2nd and
              3rd) it is 30 credits now and 30 every month it stays on. The
              third case — past the CEILING — never reaches here: it is refused
              above with a link to Max. */}
          <p data-testid="boost-quote" className="text-body-sm text-themed">
            {adminIncluded ? (
              <>Boosting this UGC Deal: {INCLUDED_FOR_ADMINS}.</>
            ) : preview.chargeCredits === 0 ? (
              <>
                Boosting this UGC Deal is{" "}
                <span className="font-mono tabular-nums">included</span> in your
                plan
                {/* ⛳ THE UNLIMITED BRANCH IS ABOUT THE **INCLUSION**, and
                    since 2026-08-31 that is ADMIN-shaped, not Max: Max
                    includes a finite 3 and reads the counted branch. Saying
                    "Max includes unlimited" here would now be false copy. */}
                {unlimitedIncluded
                  ? ", and your plan includes unlimited boosted UGC Deals."
                  : `, ${preview.remainingIncluded ?? 0} of ${preview.entitledCount ?? 0} still free.`}
              </>
            ) : (
              <>
                You have used every boosted UGC Deal your plan includes, so this
                one costs{" "}
                <span className="font-mono tabular-nums">
                  {preview.chargeCredits}
                </span>{" "}
                credits now and{" "}
                <span className="font-mono tabular-nums">
                  {preview.recurringCredits}
                </span>{" "}
                credits every month it stays on
                {nextCharge ? `, next on ${nextCharge}` : ""}.
              </>
            )}
          </p>

          {preview.shortfallCredits > 0 && (
            <p data-testid="boost-shortfall" className="text-body-sm text-[var(--color-danger)]">
              You are{" "}
              <span className="font-mono tabular-nums">
                {preview.shortfallCredits}
              </span>{" "}
              credits short. Top up to boost this campaign.
            </p>
          )}

          {confirming === "on" ? (
            <div className="space-y-3">
              <p data-testid="boost-confirm-copy" className="text-body-sm text-themed">
                {preview.chargeCredits === 0
                  ? "This UGC Deal is included in your plan, so nothing is charged."
                  : `${preview.chargeCredits} credits will be charged now, and ${preview.recurringCredits} credits again each billing period. Boosting cannot be switched back to normal yourself. Contact the team for changes; the current period is not refunded.`}
                {/* ⛳ THE ONE PLACE THE ONE-WAY RULE IS A DECISION AND NOT A
                    FACT: after this button there is no creator-side way back,
                    so it is printed here rather than hidden. */}{" "}
                Boosting cannot be switched back to normal from here.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  onClick={() => void act("POST")}
                  isLoading={busy}
                  disabled={preview.shortfallCredits > 0}
                >
                  {preview.chargeCredits > 0
                    ? `Charge ${preview.chargeCredits} credits and boost`
                    : "Boost this UGC Deal"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            /* ⛳ ALWAYS TWO-STEP, FOR TWO REASONS NOW. A paid boost is a
               recurring 30-credit charge behind one stray tap; a free one is
               still ONE-WAY for a creator (owner, 2026-08-26: *"for the
               boosted campaigns you shouldnt be able to revert it to
               normal"*), and an irreversible flip must not happen on a single
               stray tap on a card somebody opened to check their schedule. */
            <Button
              size="sm"
              onClick={() => setConfirming("on")}
              isLoading={busy}
              disabled={preview.shortfallCredits > 0}
            >
              {preview.chargeCredits > 0
                ? `Boost this UGC Deal: ${preview.chargeCredits} credits a month`
                : `Boost this UGC Deal: ${adminIncluded ? INCLUDED_FOR_ADMINS.toLowerCase() : "included"}`}
            </Button>
          )}
        </div>
      )}

      {/* ── THE BOOKING LINK, ALWAYS ────────────────────────────────────────
          Owner 2026-08-27: *"have the booking button always availble on the
          page"* (of the UGC Deal page).

          ⚠️ THIS DOES NOT UNDO THE OPT-IN, AND THE DISTINCTION IS THE POINT.
          The earlier complaint (*"why is booking showing up on normal
          campaigns, it should only be on boosted campaigns"*) was about a
          NORMAL deal advertising a product it does not have: the benefit
          bullets, the pricing and the charge button. All of that still sits
          behind "Boost this UGC Deal" and none of it is repeated here. What
          stands outside the opt-in is ONE quiet destination — a calendar link
          — deliberately styled as a footnote rather than a second call to
          action, and carrying no boosted claim of any kind.

          Its own testid, NOT `boost-partner-call-book`: that one lives inside
          the call-gated block and a test asserts it is absent before the
          offer is opened. Two ids keep both properties assertable.

          No URL configured ⇒ nothing rendered, never a dead link. */}
      {/* ⛳ `!preview.boosted` (2026-09-01), NOT `!showPartnerCall`. A boosted
          deal now always renders the real button above, so this footnote would
          be a SECOND booking control on it — the duplication the owner removed
          today. It stays exactly where it always was for a NORMAL deal, which
          has no button and still owes the creator a destination (owner
          2026-08-27: *"have the booking button always availble on the page"*).*/}
      {preview.partnerCallBookingUrl && !preview.boosted && (
        <div className="border-t border-[var(--hairline)] pt-3">
          <a
            href={preview.partnerCallBookingUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="boost-booking-link"
            className="inline-flex items-center gap-1.5 text-control text-themed-dim transition-colors duration-state ease-state hover:text-themed"
          >
            <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
            Open the booking calendar
          </a>
        </div>
      )}

      {message && (
        <p data-testid="boost-error" className="text-body-sm text-[var(--color-danger)]">
          {message}
          {shortfall !== null && shortfall > 0
            ? ` Top up ${shortfall} credits and try again.`
            : ""}
        </p>
      )}
    </div>
  );
}
