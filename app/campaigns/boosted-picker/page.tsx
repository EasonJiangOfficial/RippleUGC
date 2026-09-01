"use client";

/**
 * /campaigns/boosted-picker — the one-time "you have free boosted campaign
 * slots, pick which campaigns get them" screen.
 *
 * Reached from the notification `lib/plan/boosted-slot-picker.ts` writes the
 * moment an account's boosted-campaign entitlement is real (a legacy upgrade,
 * a legacy trial grant, or a new trial signup) — see that module's header.
 * This page is NEVER a blocking gate: there is no redirect that forces a
 * visit here, and "Skip for now" leaves every campaign exactly as it was
 * (NORMAL, by the `Campaign.fulfilment` column's own default — nothing to
 * write). The page stays reachable by direct navigation at any time
 * afterward; only the ONE-TIME notification nudge does not repeat.
 *
 * Every number here is a courtesy copy of what `GET /api/campaigns/boosted-picker`
 * says — the SERVER re-derives the real entitlement and refuses a selection
 * beyond it, so this page cannot itself grant anything by being wrong.
 *
 * Selecting a campaign here does NOT put it on the partner rail immediately
 * in the sense of accounts being connected: boosted campaigns are
 * ADMIN-CONNECTED (`lib/creator/partner-call.ts`), so the real next step is
 * booking the partner call, which is what the confirmation state below says.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Zap, Check, ArrowRight } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { PARTNER_CALL_SURFACE_PATH } from "@/lib/creator/partner-call";
import { PLAN_UPGRADE_ACTION } from "@/lib/plan/refusal-action";
import {
  BOOSTED_BENEFIT_HEADLINE,
  BOOSTED_BENEFIT_POINTS,
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  isUnlimitedIncluded,
  planBoostCapMessage,
} from "@/lib/plan/boosted-campaigns";

/**
 * ⚠️ EVERY TERMINAL STATE ON THIS PAGE GETS AN EXIT, STRUCTURALLY.
 *
 * This route is reached from a NOTIFICATION, never from nav, so a creator
 * arrives here with no back-stack and no sidebar context. Three of its
 * branches — not entitled, not switched on, inclusion already spent — rendered
 * one centred paragraph and nothing else: a full-page dead end whose only
 * escape was the browser's back button. The upsell branch was the worst of
 * them, naming Pro and Max while this file did not import `next/link` at all.
 *
 * Routing the branches through ONE component is what stops a FOURTH terminal
 * state shipping without a way out; a fix applied three times independently is
 * a fix that lasts until the next branch.
 */
function DeadEnd({
  children,
  upgrade = false,
  testId,
}: {
  children: React.ReactNode;
  /** Show the plan link — only for a refusal a plan change actually resolves. */
  upgrade?: boolean;
  testId?: string;
}) {
  return (
    <div className="mx-auto max-w-xl px-4 py-16 text-center" data-testid={testId}>
      <p className="text-body-sm text-themed-muted">{children}</p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-4">
        {upgrade && (
          <Link
            href={PLAN_UPGRADE_ACTION.href}
            data-testid="picker-upgrade"
            className="text-body-sm font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]"
          >
            {PLAN_UPGRADE_ACTION.label}
          </Link>
        )}
        <Link
          href="/campaigns"
          data-testid="picker-back"
          className="text-body-sm text-themed-muted underline hover:text-themed"
        >
          Go to UGC Deals
        </Link>
      </div>
    </div>
  );
}

interface PickerCampaign {
  id: string;
  name: string;
  color: string | null;
  boosted: boolean;
}

interface PickerData {
  available: boolean;
  eligible: boolean;
  /** ⛔ `null` is UNLIMITED (Max), never zero — see BoostPreview.entitledCount. */
  entitledCount: number | null;
  /** The CEILING (Pro 3), not the inclusion (Pro 1). `null` is unlimited. */
  ceilingCount?: number | null;
  campaigns: PickerCampaign[];
}

const CARD = "surface-card";
const MICRO = "font-mono text-micro uppercase text-themed-muted";

export default function BoostedSlotPickerPage() {
  const router = useRouter();
  const [data, setData] = useState<PickerData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmedCount, setConfirmedCount] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/campaigns/boosted-picker", { cache: "no-store" });
      if (!res.ok) throw new Error(`status ${res.status}`);
      const body: PickerData = await res.json();
      setData(body);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load your UGC Deals.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // ⛔ NOT `data?.entitledCount ?? 0`. `null` on this wire means UNLIMITED
  // (Max, since 2026-08-31), and `?? 0` would tell a Max subscriber their plan
  // includes nothing — the exact inversion `includedCountForWire` exists to
  // prevent. Absent DATA is 0; a null COUNT is Infinity.
  const totalIncluded = !data
    ? 0
    : isUnlimitedIncluded(data.entitledCount)
      ? Infinity
      : (data.entitledCount ?? 0);
  const unlimited = totalIncluded === Infinity;
  // ⛳ THE SECOND LIMIT. Absent or null means unlimited — never 0, for exactly
  // the reason `?? 0` is banned on the inclusion.
  const ceiling =
    !data || data.ceilingCount === undefined || isUnlimitedIncluded(data.ceilingCount)
      ? Infinity
      : (data.ceilingCount ?? 0);
  const normalCampaigns = (data?.campaigns ?? []).filter((c) => !c.boosted);
  const alreadyBoosted = (data?.campaigns ?? []).filter((c) => c.boosted);
  // ⛔ REGRESSION (the 150-credit bug): this used to be `data?.entitledCount`
  // directly — the TOTAL allowance, not what's actually left. A campaign
  // already boosted (from a previous visit here, or from BoostCampaignPanel)
  // already spent part of the allowance; capping selection at the TOTAL let a
  // creator pick more "free" campaigns than were really free, and the server
  // (app/api/campaigns/boosted-picker/route.ts) had the identical bug, so
  // nothing caught it before the charge landed. `limit` is now what the
  // header/cap copy below actually promises: REMAINING, never negative.
  const limit = Math.max(0, totalIncluded - alreadyBoosted.length);

  const toggle = useCallback(
    (id: string) => {
      setSubmitError(null);
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(id)) {
          next.delete(id);
        } else {
          if (next.size >= limit) return prev; // capped at the real allowance
          next.add(id);
        }
        return next;
      });
    },
    [limit],
  );

  const submit = useCallback(
    async (ids: string[]) => {
      setSubmitting(true);
      setSubmitError(null);
      try {
        const res = await fetch("/api/campaigns/boosted-picker", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ boostIds: ids }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          setSubmitError(body?.error || "Could not save your choice. Please try again.");
          return;
        }
        const results = Array.isArray(body.results) ? body.results : [];
        const failed = results.filter((r: { ok?: boolean }) => r.ok === false);
        if (failed.length > 0) {
          const callBlocked = failed.every(
            (r: { reason?: string }) => r.reason === "PARTNER_CALL_REQUIRED",
          );
          setSubmitError(
            callBlocked
              ? "Book a partner call for each selected campaign before boosting. Open a campaign to book, then come back."
              : body?.error || "Could not boost every selected campaign. Please try again.",
          );
          return;
        }
        setConfirmedCount(ids.length);
      } catch {
        setSubmitError("Could not save your choice. Please try again.");
      } finally {
        setSubmitting(false);
      }
    },
    [],
  );

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" />
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4 px-4 text-center">
        <p className="text-body-sm text-themed-muted">
          We couldn&apos;t load your UGC Deals. {loadError}
        </p>
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          Try again
        </Button>
      </div>
    );
  }

  // The confirmation state — always says the honest next step (the partner
  // call), never implies accounts are connected yet.
  if (confirmedCount !== null) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16">
        <div className={`${CARD} space-y-4 p-6 text-center`}>
          <Check className="mx-auto h-6 w-6 text-[var(--color-primary)]" aria-hidden="true" />
          <h1 className="text-heading-3 text-themed">
            {confirmedCount === 0
              ? "No changes made"
              : `${confirmedCount} UGC Deal${confirmedCount === 1 ? "" : "s"} boosted`}
          </h1>
          <p className="text-body-sm text-themed-muted">
            {confirmedCount === 0 ? (
              "Every UGC Deal is still on normal API posting. You can boost a UGC Deal any time from its own page."
            ) : (
              <>
                Boosted UGC Deals are posted by a Ripple partner. You booked the
                call for these UGC Deals. The partner attaches the accounts on
                that call. Nothing posts on that rail until the accounts are
                attached.
              </>
            )}
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-2">
            {confirmedCount > 0 && (
              <Button size="sm" onClick={() => router.push(PARTNER_CALL_SURFACE_PATH)}>
                See your partner call
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => router.push("/campaigns")}>
              Go to UGC Deals
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!data.available) {
    return (
      <DeadEnd testId="picker-unavailable">
        Boosted UGC Deals are not switched on for this environment yet.
      </DeadEnd>
    );
  }

  if (!data.eligible) {
    return (
      <DeadEnd upgrade testId="picker-ineligible">
        Your plan doesn&apos;t include any free boosted UGC Deals. Upgrade to
        Pro for one included (up to three), or to Max for unlimited.
      </DeadEnd>
    );
  }

  // ⛔ REGRESSION: this used to share the `!data.eligible` branch above via
  // `|| limit === 0`, so it rendered "your plan doesn't include any free
  // boosted campaigns" for a PRO/MAX creator who DOES have an inclusion and
  // has simply used all of it — a lie next to the truth (they have 3, they
  // used 3, extra costs credits — not "you have none").
  if (limit === 0) {
    // ⚠️ THE `{" "}` BELOW ARE LOAD-BEARING, and this was already wrong before
    // the dead end got its exit — the first screenshot of this branch read
    // "used all 2of your plan's" and "for 50credits a month". Next compiles JSX
    // with SWC, and SWC drops the LEADING space of a text node that follows an
    // expression when that text node wraps onto a second source line. vitest
    // compiles the same file with esbuild, which keeps it — so the DOM is
    // correct under test and wrong in the browser, and no unit test can see
    // this. Make the space explicit rather than reflowing the lines to hide it;
    // a later `prettier --write` would silently re-break an implicit one.
    return (
      <DeadEnd
        upgrade={alreadyBoosted.length >= ceiling}
        testId="picker-inclusion-spent"
      >
        {/* ⛳ TWO LIMITS, TWO SENTENCES. Out of FREE slots but under the
            ceiling, there is still a deal to buy (Pro's 2nd and 3rd, 30
            credits a month). AT the ceiling there is not, and the answer is
            Max — the shared sentence the server refuses with, so this screen
            and the 400 cannot disagree. */}
        {alreadyBoosted.length >= ceiling ? (
          planBoostCapMessage(ceiling)
        ) : (
          <>
            You&apos;ve already used all {totalIncluded}{" "}
            of your plan&apos;s included boosted{" "}
            {totalIncluded === 1 ? "UGC Deal" : "UGC Deals"}. Boost another for{" "}
            {BOOSTED_CAMPAIGN_CREDITS_PER_MONTH}{" "}
            credits a month from that UGC Deal&apos;s own page.
          </>
        )}
      </DeadEnd>
    );
  }

  const keepCount = selected.size;

  return (
    <div className="mx-auto max-w-2xl px-4 py-10">
      <div className="mb-6">
        <p className={MICRO}>Included with your plan</p>
        <h1 className="mt-1 flex items-center gap-2 text-heading-2 text-themed">
          <Zap className="h-5 w-5 text-[var(--color-primary)]" aria-hidden="true" />
          {unlimited
            ? "Unlimited free boosted UGC Deals"
            : `${limit} free boosted ${limit === 1 ? "UGC Deal" : "UGC Deals"}`}
        </h1>
        <p className="mt-2 text-body-sm text-themed">{BOOSTED_BENEFIT_HEADLINE}</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-body-sm text-themed-muted">
          {BOOSTED_BENEFIT_POINTS.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
        <p className="mt-2 text-body-sm text-themed-muted">
          {unlimited
            ? "At no extra cost. Pick as many of your UGC Deals below as you like, or skip this and decide later from any UGC Deal's own page."
            : `At no extra cost up to your plan's included count. Pick up to ${limit} of your UGC Deals below, or skip this and decide later from any UGC Deal's own page.`}
        </p>
      </div>

      {submitError && (
        <p className="mb-4 border border-[var(--color-danger)] p-3 text-body-sm text-[var(--color-danger)]">
          {submitError}
        </p>
      )}

      {normalCampaigns.length === 0 ? (
        <div className={`${CARD} p-5 text-body-sm text-themed-muted`}>
          {alreadyBoosted.length > 0
            ? "Every one of your UGC Deals is already boosted."
            : "You don't have any UGC Deals yet. Create one, then come back here to make it boosted, or boost it directly from its own page once it exists."}
        </div>
      ) : (
        <div className="mb-6 flex flex-col gap-2">
          {normalCampaigns.map((c) => {
            const isSelected = selected.has(c.id);
            const atCap = !isSelected && keepCount >= limit;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => toggle(c.id)}
                disabled={atCap}
                aria-pressed={isSelected}
                className={[
                  CARD,
                  "flex w-full items-center gap-3 p-4 text-left transition-colors duration-state ease-state",
                  isSelected
                    ? "border-[var(--color-primary)] shadow-[inset_2px_0_0_var(--color-primary)]"
                    : atCap
                      ? "opacity-40"
                      : "hover:bg-[var(--surface-hover)]",
                ].join(" ")}
              >
                <span
                  aria-hidden="true"
                  className={[
                    "flex h-5 w-5 shrink-0 items-center justify-center border",
                    isSelected
                      ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--surface)]"
                      : "border-[var(--border-strong)]",
                  ].join(" ")}
                >
                  {isSelected && <Check className="h-3.5 w-3.5" />}
                </span>
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 shrink-0"
                  style={{ backgroundColor: c.color ?? "var(--color-primary)" }}
                />
                <span className="min-w-0 flex-1 truncate text-body-sm text-themed">
                  {c.name}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {alreadyBoosted.length > 0 && (
        <p className="mb-6 text-body-sm text-themed-muted">
          {alreadyBoosted.length} campaign{alreadyBoosted.length === 1 ? "" : "s"} already
          boosted: {alreadyBoosted.map((c) => c.name).join(", ")}.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className={MICRO}>
          {/* ⛔ never "2 of Infinity" — an unlimited allowance has no
              denominator to print. */}
          {unlimited ? `${keepCount} selected` : `${keepCount} of ${limit} selected`}
        </span>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void submit([])}
            isLoading={submitting}
          >
            Skip for now
          </Button>
          <Button
            size="sm"
            onClick={() => void submit(Array.from(selected))}
            isLoading={submitting}
            disabled={keepCount === 0}
          >
            Boost {keepCount || ""} and continue
          </Button>
        </div>
      </div>
    </div>
  );
}
