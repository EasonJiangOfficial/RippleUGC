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
 *   1. WHETHER THIS ONE IS FREE. Pro includes one boosted campaign and Max
 *      includes three, so the first N cost nothing — and a creator who is told
 *      "30 credits" when the answer is "included" will not press the button.
 *   2. HOW MUCH OF THE INCLUSION IS LEFT. "1 of 1 included in Pro used" is the
 *      number that explains why the next one costs.
 *   3. THAT IT RECURS. "30 credits now, and 30 every month it stays on" — the
 *      single fact most likely to be missed, stated in the confirm step rather
 *      than in a tooltip.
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
 * card the creator opened to check their post schedule. So a PAID boost is
 * two-step (quote → confirm) and a FREE one is one-step: the friction is
 * attached to the charge, not to the feature.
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

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CalendarClock, Zap } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { BoostedMark } from "@/components/posts/BoostedMark";
import { PARTNER_CALL_PARTNER_MARKS_COPY } from "@/lib/creator/partner-call";
import { PLAN_UPGRADE_ACTION } from "@/lib/plan/refusal-action";
import {
  BOOSTED_BENEFIT_HEADLINE,
  BOOSTED_BENEFIT_POINTS,
} from "@/lib/plan/boosted-campaigns";

export interface BoostPreviewWire {
  available: boolean;
  eligible: boolean;
  campaignId: string;
  boosted: boolean;
  /** Picked as Boosted, awaiting the partner call. `fulfilment` is still NORMAL. */
  boostPending?: boolean;
  boostedAt: string | null;
  activeCount: number;
  entitledCount: number;
  remainingIncluded: number;
  chargeCredits: number;
  recurringCredits: number;
  cycleKey: string;
  nextChargeAt: string | null;
  balanceCredits: number | null;
  shortfallCredits: number;
  blockedReason: string | null;
  partnerCallRequired?: boolean;
  partnerCallBookingUrl?: string | null;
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
}: {
  campaignId: string;
  /** Lets the page refresh its own campaign copy after a flip. */
  onChanged?: () => void;
}) {
  const [preview, setPreview] = useState<BoostPreviewWire | null>(null);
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
        const res = await fetch(`/api/campaigns/${campaignId}/boost`, { method });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          shortfallCredits?: number;
        };
        if (!res.ok) {
          setMessage(data.error ?? "That did not work. Try again.");
          // A balance refusal carries the number the top-up nudge needs. Kept
          // separate from the message so the client never has to parse prose.
          if (typeof data.shortfallCredits === "number") {
            setShortfall(data.shortfallCredits);
          }
          return;
        }
        setConfirming(null);
        await load();
        onChanged?.();
      } catch {
        setMessage("That did not work. Try again.");
      } finally {
        setBusy(false);
      }
    },
    [campaignId, load, onChanged],
  );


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

  const nextCharge = formatDay(preview.nextChargeAt);
  const boostedSince = formatDay(preview.boostedAt);

  return (
    <div className="surface-card space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-mono text-micro uppercase text-themed-muted">
            Fulfilment
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <Zap className="h-4 w-4 shrink-0 text-themed-dim" aria-hidden="true" />
            <h2 className="text-heading-3 text-themed">
              {/* ⛳ A PENDING BOOST READS AS BOOSTED, NOT AS NORMAL. Owner,
                  2026-08-27, on seeing both on one screen: *"this is a boosted
                  campaign yet it says normal posting"*. The page's banner and
                  its partner-run cards already said Boosted; this panel read
                  only `boosted` (which stays false until the charge lands) and
                  so contradicted them, and offered to boost a deal that was
                  already on its way. */}
              {preview.boosted || preview.boostPending ? "Boosted" : "Normal posting"}
            </h2>
            {(preview.boosted || preview.boostPending) && <BoostedMark />}
          </div>
          <p className="mt-1.5 text-body-sm text-themed-muted">
            {preview.boostPending && !preview.boosted
              ? // Says WHAT IS OUTSTANDING, not what they bought: the money has
                // not moved yet, and the creator cannot do the outstanding
                // thing themselves — only a partner can mark the call.
                "A Ripple partner runs the call, connects your accounts on it, and boosting starts from then."
              : preview.boosted
              ? // ⛳ THE SHARED BENEFIT HEADLINE, not a local restatement. The
                // sentence that used to sit here said "warmed up and posted by
                // hand on the partner rail" — "partner rail" is OUR word for
                // our supplier, not the customer's word for what they bought.
                `${BOOSTED_BENEFIT_HEADLINE}${boostedSince ? ` Boosted since ${boostedSince}.` : ""}`
              : "Posts go out through the API, automatically. Free on every plan, and unlimited."}
          </p>
        </div>
      </div>

      {/* ── The inclusion counter. Fact (2): how much is left before it costs. ── */}
      {preview.eligible && (
        <dl className="grid grid-cols-2 gap-3 border-t border-[var(--hairline)] pt-4 sm:grid-cols-3">
          <div>
            <dt className="font-mono text-micro uppercase text-themed-muted">
              Included used
            </dt>
            <dd className="mt-1 font-mono text-mono-data tabular-nums text-themed">
              {Math.min(preview.activeCount, preview.entitledCount)} of{" "}
              {preview.entitledCount}
            </dd>
          </div>
          <div>
            <dt className="font-mono text-micro uppercase text-themed-muted">
              Boosted now
            </dt>
            <dd className="mt-1 font-mono text-mono-data tabular-nums text-themed">
              {preview.activeCount}
            </dd>
          </div>
          {preview.balanceCredits !== null && (
            <div>
              <dt className="font-mono text-micro uppercase text-themed-muted">
                Credit balance
              </dt>
              <dd className="mt-1 font-mono text-mono-data tabular-nums text-themed">
                {preview.balanceCredits}
              </dd>
            </div>
          )}
        </dl>
      )}

      {/* ── Not on a plan that can boost at all. Say what would change it. ── */}
      {!preview.eligible && (
        <div className="border-t border-[var(--hairline)] pt-4">
          <p
            data-testid="boost-ineligible"
            className="text-body-sm text-themed-muted"
          >
            {BOOSTED_BENEFIT_HEADLINE} Your plan does not include it. Pro
            includes one boosted campaign and Max includes three.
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

      {/* ── THE OPT-IN. Nothing about boosting shows until this is clicked. ── */}
      {preview.eligible && !preview.boosted && !preview.boostPending && !boostOfferOpen && (
        <div className="border-t border-[var(--hairline)] pt-4">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="boost-offer-open"
            onClick={() => setBoostOfferOpen(true)}
          >
            Boost this UGC Deal
          </Button>
        </div>
      )}

      {/* ── THE CALL GATE, BEFORE THE CHARGE (owner 2026-08-15) ─────────── */}
      {preview.eligible &&
        !preview.boosted &&
        !preview.boostPending &&
        boostOfferOpen &&
        preview.blockedReason === "PARTNER_CALL_REQUIRED" && (
        <div
          data-testid="boost-partner-call"
          className="space-y-3 border-t border-[var(--hairline)] pt-4"
        >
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
          <p className="text-body-sm text-themed">
            Book a partner call for this UGC Deal before boosting. The partner
            connects the accounts on that call.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {preview.partnerCallBookingUrl && (
              <a
                href={preview.partnerCallBookingUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="boost-partner-call-book"
                className="inline-flex h-9 items-center gap-1.5 border border-[var(--border-strong)] px-3.5 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
              >
                <CalendarClock className="h-4 w-4" aria-hidden="true" />
                Open the booking calendar
              </a>
            )}
          </div>
          {/* ⛔ NO ATTEST BUTTON (owner 2026-08-26): "on the creator side you
              cant mark the call as booked from creator side, the admin partner
              can only do that". The booking link stays; the tick moved to
              POST /api/admin/partner-calls behind the PARTNER_CALLS
              capability. */}
          <p
            data-testid="boost-partner-call-partner-marks"
            className="text-control text-themed-dim"
          >
            {PARTNER_CALL_PARTNER_MARKS_COPY}
          </p>
        </div>
      )}

      {/* ── OFF → ON ─────────────────────────────────────────────────────── */}
      {preview.eligible &&
        !preview.boosted &&
        !preview.boostPending &&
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

          <p data-testid="boost-quote" className="text-body-sm text-themed">
            {preview.chargeCredits === 0 ? (
              <>
                Boosting this UGC Deal is{" "}
                <span className="font-mono tabular-nums">included</span> in your
                plan, {preview.remainingIncluded} of {preview.entitledCount} still
                free.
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
                {preview.chargeCredits} credits will be charged now, and{" "}
                {preview.recurringCredits} credits again every month until you turn
                boosting off. Turning it off later does not refund the month you
                are in.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  onClick={() => void act("POST")}
                  isLoading={busy}
                  disabled={preview.shortfallCredits > 0}
                >
                  Charge {preview.chargeCredits} credits and boost
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button
              size="sm"
              onClick={() =>
                preview.chargeCredits > 0 ? setConfirming("on") : void act("POST")
              }
              isLoading={busy}
              disabled={preview.shortfallCredits > 0}
            >
              {preview.chargeCredits > 0
                ? `Boost this campaign: ${preview.chargeCredits} credits a month`
                : "Boost this campaign: included"}
            </Button>
          )}
        </div>
      )}

      {/* ── ON, AND IT STAYS ON ──────────────────────────────────────────
          Owner 2026-08-26, verbatim: *"and for the boosted campaigns you
          shouldnt be able to revert it to normal"*. The creator's turn-off
          button lived here and is gone. DELETE /api/campaigns/[id]/boost now
          answers only to a full admin or one holding BOOSTED_CAMPAIGNS
          (lib/admin/capabilities.ts), so there is still an operational way
          back when a partner engagement ends. What there is not is a
          self-serve one. */}
      {preview.eligible && preview.boosted && (
        <div className="space-y-3 border-t border-[var(--hairline)] pt-4">
          <p data-testid="boost-one-way-copy" className="text-body-sm text-themed-muted">
            Boosting stays on for this UGC Deal. It cannot be switched back to
            normal from here. If you need it changed, contact the team.
          </p>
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
      {preview.partnerCallBookingUrl && (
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
