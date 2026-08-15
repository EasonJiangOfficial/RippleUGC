"use client";

/**
 * BoostCampaignPanel — the creator's view of a campaign's fulfilment rail, and
 * the ONLY control in the product that turns boosting on or off.
 *
 * ═══ WHAT IT HAS TO SAY BEFORE IT ASKS FOR MONEY ═══════════════════════════
 * A boosted campaign is the only RECURRING charge in the product: 50 credits a
 * month, every month, for as long as it is on. So this panel is written to make
 * four facts unmissable BEFORE the creator confirms, because each one is a
 * support ticket if they discover it afterwards:
 *
 *   1. WHETHER THIS ONE IS FREE. Pro includes one boosted campaign and Max
 *      includes three, so the first N cost nothing — and a creator who is told
 *      "50 credits" when the answer is "included" will not press the button.
 *   2. HOW MUCH OF THE INCLUSION IS LEFT. "1 of 1 included in Pro used" is the
 *      number that explains why the next one costs.
 *   3. THAT IT RECURS. "50 credits now, and 50 every month it stays on" — the
 *      single fact most likely to be missed, stated in the confirm step rather
 *      than in a tooltip.
 *   4. THAT TURNING IT OFF DOES NOT REFUND THE MONTH. Stated on the OFF
 *      confirmation, where it is actionable, not buried in terms.
 *
 * ═══ THE CONFIRM STEP IS NOT DECORATION ════════════════════════════════════
 * A one-click paid boost is a 50-credit charge behind a single stray tap on a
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
 * `boostedAt` migrations are written and deliberately unapplied) or when the
 * campaign is a joined replica — an affordance that cannot work is worse than
 * no affordance.
 *
 * SEMANTIC TOKENS ONLY. No raw hex; controls sit at `text-control` through the
 * shared Button primitive.
 */

import { useCallback, useEffect, useState } from "react";
import { Zap } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

export interface BoostPreviewWire {
  available: boolean;
  eligible: boolean;
  campaignId: string;
  boosted: boolean;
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
  const [confirming, setConfirming] = useState<"on" | "off" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [shortfall, setShortfall] = useState<number | null>(null);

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
    async (method: "POST" | "DELETE") => {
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
  if (preview.blockedReason === "JOINED_REPLICA") return null;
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
              {preview.boosted ? "Boosted" : "Normal posting"}
            </h2>
            {preview.boosted && (
              <span
                data-testid="boost-badge"
                className="shrink-0 rounded-sm border border-current px-1.5 py-0.5 font-mono text-micro uppercase text-[var(--link)]"
              >
                Boosted
              </span>
            )}
          </div>
          <p className="mt-1.5 text-body-sm text-themed-muted">
            {preview.boosted
              ? "Your accounts are warmed up and posted by hand on the partner rail." +
                (boostedSince ? ` Boosted since ${boostedSince}.` : "")
              : "Posts go out through the API. Free on every plan, and unlimited."}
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
        <p
          data-testid="boost-ineligible"
          className="border-t border-[var(--hairline)] pt-4 text-body-sm text-themed-muted"
        >
          Boosting runs on the partner rail, which your plan does not include.
          Pro includes one boosted campaign and Max includes three.
        </p>
      )}

      {preview.eligible && preview.blockedReason === "ARCHIVED" && (
        <p className="text-body-sm text-themed-muted">
          This campaign is archived. Restore it to boost it.
        </p>
      )}

      {/* Trial-funded account beyond its 1-campaign cap (owner, 2026-08-14).
          Same reason server-side: TRIAL_BOOST_CAP. */}
      {preview.eligible && preview.blockedReason === "TRIAL_BOOST_CAP" && (
        <p data-testid="boost-trial-cap" className="text-body-sm text-themed-muted">
          Your trial includes 1 boosted campaign. Upgrade to Pro or Max to boost
          more.
        </p>
      )}

      {/* ── OFF → ON ─────────────────────────────────────────────────────── */}
      {preview.eligible && !preview.boosted && preview.blockedReason === null && (
        <div className="space-y-3 border-t border-[var(--hairline)] pt-4">
          <p data-testid="boost-quote" className="text-body-sm text-themed">
            {preview.chargeCredits === 0 ? (
              <>
                Boosting this campaign is{" "}
                <span className="font-mono tabular-nums">included</span> in your
                plan, {preview.remainingIncluded} of {preview.entitledCount} still
                free.
              </>
            ) : (
              <>
                You have used every boosted campaign your plan includes, so this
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

      {/* ── ON → OFF ─────────────────────────────────────────────────────── */}
      {preview.eligible && preview.boosted && (
        <div className="space-y-3 border-t border-[var(--hairline)] pt-4">
          {confirming === "off" ? (
            <div className="space-y-3">
              <p data-testid="unboost-confirm-copy" className="text-body-sm text-themed">
                Turning boosting off stops every future charge. The month you have
                already paid for is not refunded, and this campaign keeps running
                on the partner rail until it ends.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => void act("DELETE")}
                  isLoading={busy}
                >
                  Turn boosting off
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                  Keep it on
                </Button>
              </div>
            </div>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => setConfirming("off")}>
              Turn boosting off
            </Button>
          )}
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
