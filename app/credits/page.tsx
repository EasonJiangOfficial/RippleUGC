"use client";

/**
 * `/credits` — see what you have, see what it costs, buy more.
 *
 * Owner: *"The 'Get more credits' button should lead you to a page that has the
 * different credit packages and then a slider for usability. The person should
 * choose a package based on how many videos they need edited and auto-posted
 * and auto-warmed up."*
 *
 * ═══ THE 2026-08-31 REDESIGN ═══════════════════════════════════════════════
 * Owner, on a screenshot of the previous layout: *"this page looks awful do a
 * redesign with the new images of the credits and buy buttons"*. Four concrete
 * faults were visible in that shot and each has an answer here:
 *
 *  1. THE PACKS WERE LAST. A heading, an estimator card and a "Packs" heading
 *     read as three unrelated blocks, and the thing the page exists to sell was
 *     below the fold. The packs are now the first section after the balance,
 *     and each carries its own render (`public/credits/pack-*.webp`) so the
 *     ladder — loose coins, a heap, a mound, an overflowing chest — is legible
 *     before a single number is read.
 *  2. THE ESTIMATOR OUT-SHOUTED EVERYTHING. `595 credits / month` in large
 *     mono was the loudest thing on a page whose job is a purchase. It is a
 *     SIZING AID, so it now sits under the packs, sized like the rest of the
 *     page, and its only output is which card wears the badge.
 *  3. IT OPENED AT 386 VIDEOS A MONTH. Not a default — a dragged slider. On a
 *     0-1000 track the range creators live in is the first 3%, so any drag
 *     lands somewhere absurd. The TRACK now stops at `SLIDER_MAX_VIDEOS`
 *     while the number field still accepts the full range, so the drag is
 *     usable and the ceiling is still reachable by typing.
 *  4. AN ADMIN SAW NO PACKS AT ALL. See below.
 *
 * ═══ AN ADMIN CAN BUY (2026-08-31) ════════════════════════════════════════
 * The owner walked here from the sidebar's "Get more credits" link — which is
 * shown to ADMIN on purpose — and was told *"there is nothing here to buy on
 * yours"*. `GET /api/credits/packs` and `POST /api/credits/topup` now admit
 * ADMIN; their docblocks carry the reasoning. This page keeps the honest half:
 * an admin is never charged for posting or editing, and the note says so rather
 * than implying they need credits.
 *
 * ═══ WHY THE SLIDERS ASK FOR VIDEOS, NOT CREDITS ═══════════════════════════
 * A creator knows how many videos a month they publish. Nobody has intuition
 * for what a credit buys. So the input is videos + how many need editing, and
 * `estimateCredits` converts through the SAME frozen rate table the ledger
 * charges against (lib/credits/packs.ts explains why that matters).
 *
 * ═══ WARMUP HAS NO SLIDER, DELIBERATELY ════════════════════════════════════
 * The ask names three things — edited, auto-posted, auto-warmed. Only two are
 * priced: `PREMIUM_POST` is ONE coupled action ("posting + autowarmup … cost 2
 * in total"). A third slider would imply a charge that does not exist and quote
 * everyone high, so warmup is stated as included instead.
 *
 * ═══ EVERY NUMBER ON THIS PAGE IS READ, NEVER TYPED (2026-08-08) ═══════════
 * The header used to say, in prose, *"1 credit is one post plus its warmup …
 * Editing is 4 credits."* Both figures were literals, and the first one was
 * ALREADY WRONG: the v2 rate table prices `PREMIUM_POST` at 2. A page that
 * sells credits was quoting half the real price of the thing credits buy, and
 * nothing could fail — a string does not participate in arithmetic. Prices now
 * come from `priceCredits`, the same versioned table the meter charges from, so
 * appending a rate version moves this copy with it.
 *
 * ═══ IT SHOWS ONLY PACKS THIS RUNTIME CAN CHARGE FOR ══════════════════════
 * `sellablePacks()` is server-side by nature (it reads `process.env`), so this
 * client page could not ask and rendered all four packs unconditionally — three
 * of whose Buy buttons led to a pack with no Stripe price. `GET
 * /api/credits/packs` is the answer to that; an empty list is a legitimate
 * reply and gets an honest panel instead of a button that 503s.
 */
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Check } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { cn } from "@/lib/utils";
import { useToast } from "@/lib/toast-context";
import { priceCredits } from "@/lib/credits/rates";
import {
  DEFAULT_PLATFORM_COUNT,
  MAX_VIDEOS_PER_MONTH,
  centsPerCredit,
  estimateCredits,
  packSavingPercent,
  recommendPack,
  type CreditPack,
  type PublicCreditPack,
} from "@/lib/credits/packs";
import {
  INCLUDED_FOR_ADMINS,
  credits,
  isUnlimitedCredits,
  useCreditBalance,
} from "@/components/credits/use-credit-balance";
import { premiumPostTotalCredits } from "@/components/credits/ActionCostNote";
import { CreditStatement } from "@/components/credits/CreditStatement";
import { rememberTopup } from "@/components/credits/topup-return";
import type { CreditPacksRefusal } from "@/app/api/credits/packs/route";
import { TRIAL_UPGRADE_HREF } from "@/app/trial-copy";

const SLIDER = "w-full accent-[var(--link)] cursor-pointer";

/**
 * Where the DRAG stops. `MAX_VIDEOS_PER_MONTH` is 2000 and stays the real
 * ceiling — the number field beside the slider accepts it — but a 0-1000 track
 * puts every realistic value in its first 3%, which is how the owner's
 * screenshot ended up reading 386 videos a month. A track a creator can
 * actually aim with is worth more than a track that reaches a value nobody
 * drags to on purpose.
 *
 * ⬅️ RAISED 60 -> 300 (2026-09-01). Owner: *"I don't think you understand the
 * scale of how many videos UGC creators post. Some posts like 300 videos a
 * month … make sure the sliders go up to 300."* A track that stopped at 60 could
 * not express the heaviest real customer at all: they hit the end of it and had
 * to know to type. 300 is the owner's stated ceiling for the DRAG;
 * `MAX_VIDEOS_PER_MONTH` (2000) is still the real one and the number field
 * beside the slider still accepts it.
 */
const SLIDER_MAX_VIDEOS = 300;

/**
 * The pack art. Keyed by the pack token the server owns, so a pack this runtime
 * cannot sell simply never looks one up.
 *
 * ⚠️ PARTIAL ON PURPOSE, AND THE LADDER SHIFTED UP ONE RUNG (2026-09-01). The
 * Agency pack made the ladder five long, and five cards do not fit this page at
 * any width. Refill left the grid for the "just topping up?" row under it (see
 * `cardPacks` below), so it needs no art: hence `Partial`, and a card draws a
 * plate only when there is one.
 *
 * The four cards that remain keep the ESCALATION the art exists to show — loose
 * coins, a heap, a mound, an overflowing chest — so each file moved one rung up.
 * The FILENAMES therefore no longer match the pack that renders them; the `alt`
 * text describes the picture actually shown, which is the half that has to be
 * true. Renaming four webp files would be churn for a decoration.
 */
const PACK_ART: Partial<Record<CreditPack["id"], { src: string; alt: string }>> = {
  starter: {
    src: "/credits/pack-refill.webp",
    alt: "Three Ripple credit coins lying loose",
  },
  creator: {
    src: "/credits/pack-starter.webp",
    alt: "A low heap of Ripple credit coins",
  },
  studio: {
    src: "/credits/pack-creator.webp",
    alt: "A tall mound of Ripple credit coins",
  },
  agency: {
    src: "/credits/pack-studio.webp",
    alt: "An open blue chest overflowing with Ripple credit coins",
  },
};

/** Rendered size. The files are 280px, i.e. 2x, so they stay crisp on retina. */
const ART_PX = 140;

/**
 * Where Stripe returns the buyer. A TOKEN validated against a closed set — the
 * server owns the URL (`RETURN_PATHS` in app/api/credits/topup/route.ts) and an
 * unknown token falls back there too, so this is belt-and-braces rather than
 * the security boundary. `startCreditTopup` puts it on the URL when a refusal
 * state sends someone here, so a creator blocked in the planner is returned to
 * the planner rather than to a generic page.
 */
const ORIGINS = new Set(["create", "editing"]);

/**
 * "$0.80" from 80 cents. ALWAYS two decimals: the per-credit rate is the number
 * a heavy buyer compares rungs with, and $1 vs $0.95 is the entire comparison.
 */
function perCreditLabel(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/**
 * "$1,400" / "$637" from cents. Whole dollars stay whole (every pack price is
 * a round dollar today) and a stray cent is still shown rather than hidden,
 * because this is the figure the checkout is about to charge.
 */
function priceLabel(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", {
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * The volume-discount line: what a credit costs on this rung, and how much
 * cheaper that is than the entry rung.
 *
 * ⚠️ NOTHING HERE IS TYPED IN. Owner, 2026-09-01: *"As the credit packages
 * increase add some discounts"*. Both figures are derived from the Stripe
 * amount the packs route sends with each pack (`priceCents`), so:
 *   • a pack whose price this runtime could not read renders NOTHING, rather
 *     than a made-up saving;
 *   • the baseline pack, and a ladder that is still flat $1/credit, render no
 *     BADGE at all — never "0% off" — because `packSavingPercent` returns 0
 *     for all three cases;
 *   • the day the remaining discounted Stripe prices exist, these badges
 *     become correct with no code change, whatever numbers were chosen.
 */
function PerCreditNote({
  pack,
  packs,
  className,
}: {
  pack: PublicCreditPack;
  packs: readonly PublicCreditPack[];
  className?: string;
}) {
  const rate = centsPerCredit(pack);
  if (rate === null || pack.priceCents === undefined) return null;
  const saving = packSavingPercent(pack, packs);
  return (
    <p className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 text-label", className)}>
      <span className="font-mono nums text-themed">{priceLabel(pack.priceCents)}</span>
      {saving > 0 && (
        <span
          data-testid={`credit-pack-saving-${pack.id}`}
          className="border border-[var(--link)] px-1.5 py-0.5 font-mono text-micro uppercase text-[var(--link)]"
        >
          Save {saving}%
        </span>
      )}
      <span className="text-themed-muted">{perCreditLabel(rate)} per credit</span>
    </p>
  );
}

function Row({
  label,
  value,
  max,
  sliderMax,
  onChange,
  hint,
}: {
  label: string;
  value: number;
  max: number;
  sliderMax: number;
  onChange: (n: number) => void;
  hint: string;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <label className="text-body-sm font-medium text-themed">{label}</label>
        {/* A TYPEABLE number, not a read-only span. The slider track is capped
            at a range you can aim with (see SLIDER_MAX_VIDEOS); typing is how
            the full range stays reachable. */}
        <input
          type="number"
          min={0}
          max={max}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          aria-label={`${label} (exact)`}
          className="glass-input w-20 px-2 py-1 text-right font-mono text-mono-data nums text-themed"
        />
      </div>
      <input
        type="range"
        min={0}
        max={sliderMax}
        // step=1, deliberately. A coarser step was tried and was worse: at
        // step 5 the page's own default of 8 is not on the grid, so arrow keys
        // jump 5 -> 10 and the value the page loads with cannot be returned to.
        // Precision comes from the number field above, not from the step.
        step={1}
        value={Math.min(value, sliderMax)}
        onChange={(e) => onChange(Number(e.target.value))}
        className={SLIDER}
        aria-label={label}
      />
      <p className="mt-1.5 text-label text-themed-muted">{hint}</p>
    </div>
  );
}

/** One figure in the balance strip. Label above, number below, nothing else. */
function Stat({
  label,
  children,
  testId,
}: {
  label: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <div className="min-w-0 px-5 py-4">
      <p className="font-mono text-micro uppercase text-themed-dim">{label}</p>
      <div className="mt-2" data-testid={testId}>
        {children}
      </div>
    </div>
  );
}

function CreditsPageInner() {
  const toast = useToast();
  const searchParams = useSearchParams();
  const { balance } = useCreditBalance();
  const [videos, setVideos] = useState(8);
  const [edited, setEdited] = useState(4);
  const [busyPack, setBusyPack] = useState<CreditPack["id"] | null>(null);

  /**
   * What this runtime can actually sell. `null` while loading — deliberately
   * distinct from `[]`, which MEANS "nothing is sellable here" and gets its own
   * honest panel. Collapsing the two would flash "credits aren't available" at
   * every creator for one render.
   */
  const [packs, setPacks] = useState<PublicCreditPack[] | null>(null);
  const [purchasable, setPurchasable] = useState<boolean | null>(null);
  /**
   * WHY the packs route said no, when it did. `"TRIAL"` is the cohort this
   * page was lying to: credit-metered, holding a real balance shown on this
   * very screen, and refused because of the trial — not because "your plan
   * doesn't use credits". It is also the only trial signal this page has:
   * `useCreditBalance`'s view carries no trial flag, and `trialFunded` is
   * exactly the condition the route answers `"TRIAL"` on.
   */
  const [refusal, setRefusal] = useState<CreditPacksRefusal | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/credits/packs");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as {
          purchasable: boolean;
          reason?: CreditPacksRefusal;
          packs: PublicCreditPack[];
        };
        if (!live) return;
        setPacks(body.packs ?? []);
        setPurchasable(Boolean(body.purchasable));
        setRefusal(body.reason ?? null);
      } catch {
        // FAIL QUIET, not fail-invent: an empty list is the honest reading of
        // "we could not find out", and it renders the same panel as a runtime
        // with no Stripe prices. What it must never do is render packs it was
        // never told about.
        if (live) {
          setPacks([]);
          setPurchasable(null);
          setRefusal(null);
        }
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const estimate = useMemo(() => estimateCredits(videos, edited), [videos, edited]);
  // Recommend from the packs that can actually be BOUGHT, never from the full
  // declared table: recommending a pack whose Buy button 503s is worse than
  // recommending nothing.
  const recommended = useMemo(
    () => (packs?.length ? recommendPack(estimate.totalCredits, packs) : null),
    [estimate.totalCredits, packs],
  );

  /**
   * ═══ FOUR CARDS, NOT FIVE (2026-09-01) ═══════════════════════════════════
   * The Agency pack makes the ladder five rungs long, and five cards do not fit
   * this page at any width: the container is `max-w-5xl` (1024px), so five
   * across leaves ~180px per card for a 140px render, a heading, a figure, a
   * blurb and a 44px button, and at 375 it is five stacked screens before the
   * estimator is even reached.
   *
   * Refill is the rung that earns demotion rather than a smaller card. It is
   * not a size anyone SHOPS for: it exists for "I am 2 credits short of the
   * edit in front of me" (see lib/credits/packs.ts). So it becomes a single
   * "just topping up?" row under the grid, and the four sizes a creator
   * actually chooses between keep full cards.
   *
   * ⚠️ THE BADGE FOLLOWS IT. `recommendPack` still runs over EVERY sellable
   * pack, Refill included, so a small month (16 videos = 24 credits) still
   * recommends Refill — and that row therefore renders the same "covers your
   * month" marker a card does. Dropping Refill from the recommendation instead
   * would up-sell a 100-credit pack for a 24-credit month.
   */
  const cardPacks = useMemo(() => packs?.filter((p) => p.id !== "refill") ?? [], [packs]);
  const refillPack = useMemo(() => packs?.find((p) => p.id === "refill") ?? null, [packs]);

  /**
   * Does this runtime actually give a volume discount? DERIVED, so the sentence
   * that promises one cannot outlive the prices that back it: while the ladder
   * is still flat $1/credit this is false and the line is not rendered.
   */
  const hasVolumeDiscount = useMemo(
    () => (packs ?? []).some((p) => packSavingPercent(p, packs ?? []) > 0),
    [packs],
  );

  // ONE source for both figures — the versioned table the ledger charges
  // against. See the header: these used to be prose literals and one was wrong.
  const postCost = priceCredits("PREMIUM_POST");
  const editCost = priceCredits("EDIT");

  // The slider is the source of truth for `edited`; clamping here as well as in
  // estimateCredits keeps the DISPLAYED number honest when videos drops below
  // it, rather than showing "edit 9 of 3 videos" until the next render.
  const setVideosClamped = (n: number) => {
    setVideos(n);
    if (edited > n) setEdited(n);
  };

  const buy = useCallback(
    async (pack: PublicCreditPack) => {
      if (busyPack) return;
      setBusyPack(pack.id);
      try {
        const raw = searchParams.get("from");
        const res = await fetch("/api/credits/topup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            from: raw && ORIGINS.has(raw) ? raw : "create",
            pack: pack.id,
          }),
        });
        const body = (await res.json().catch(() => null)) as
          | {
              url?: string | null;
              credits?: number;
              error?: string;
              upgradeHref?: string;
            }
          | null;
        // ═══ A TRIAL CREATOR IS SENT TO THE UPGRADE FLOW, NOT STOPPED ════════
        // Owner, 2026-08-31: *"For the trial period allow them to top up if
        // they decide to choose an upgraded plan."* The server still refuses to
        // open Checkout for a trial account, and it names where to go instead
        // (`/pricing/decide`, which runs the typeform or shows the priced plan
        // cards). Rendering that refusal as a toast left the creator on a page
        // whose only button had just failed.
        if (!res.ok && typeof body?.upgradeHref === "string") {
          window.location.href = body.upgradeHref;
          return;
        }
        if (!res.ok || !body?.url) {
          setBusyPack(null);
          toast.error(body?.error ?? "Couldn't start the purchase. Please try again.");
          return;
        }
        // The baseline the RETURN leg compares against. `credits` is the
        // SERVER's pack size off this same response, and the balance is what
        // this page is showing right now, so `TopupReturnCelebration` can tell
        // "the webhook already landed" apart from "it has not landed yet" —
        // which look identical without a pre-purchase number. Grants nothing;
        // see components/credits/topup-return.ts.
        if (typeof body.credits === "number" && balance?.metered) {
          rememberTopup({
            credits: body.credits,
            balanceBefore: balance.balanceCredits,
          });
        }
        window.location.href = body.url;
      } catch {
        setBusyPack(null);
        toast.error("Couldn't reach the checkout. Please try again.");
      }
    },
    [balance, busyPack, searchParams, toast],
  );

  const unlimited = isUnlimitedCredits(balance);
  const metered = balance !== null && balance.metered;
  /** LITE/FREE — outside the credit system, spec Q8. Not "short of credits". */
  const outsideCreditSystem =
    balance !== null && !balance.metered && !unlimited;

  /**
   * WHAT ONE PREMIUM POST COSTS — the total, at this page's own platform
   * assumption. `postCostCredits` is the PER-PLATFORM unit price, so the
   * balance readout must multiply it exactly the way the point of spend does.
   * The `?? postUnitCredits` arm is unreachable: `premiumPostTotalCredits`
   * returns null only for a null platform count, and this one is a constant.
   */
  const postUnitCredits = metered ? balance.postCostCredits : postCost;
  const postTotalCredits =
    premiumPostTotalCredits(postUnitCredits, DEFAULT_PLATFORM_COUNT) ??
    postUnitCredits;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 space-y-8">
      <header>
        <Link
          href="/posts/create"
          className="inline-flex items-center gap-1.5 text-control text-themed-muted transition-colors duration-state ease-state hover:text-themed"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to Auto Poster
        </Link>
        <h1 className="mt-3 text-heading-2 text-themed">Credits</h1>
        <p className="mt-2 max-w-2xl text-body-sm text-themed-muted">
          Credits buy the premium rail. A post plus its auto-warmup costs{" "}
          {credits(postCost)} per platform you publish to, and having an editor
          cut a video costs {credits(editCost)}. Non-phone posting is free
          on every plan.
        </p>
      </header>

      {/* ─── WHAT YOU HAVE, AND WHAT IT BUYS ─────────────────────────────
          A creator standing on the BUY page could not previously see their own
          balance: the page fetched it and used it for one boolean. Buying
          blind is how people buy the wrong size. Q8 keeps this inside the
          metered branch — a LITE creator is never shown a credit figure.

          THREE TILES, ONE FRAME. Divided by hairlines rather than by gaps, so
          the strip reads as one instrument rather than three cards competing
          with the pack cards below it. */}
      {metered && (
        <section
          className="surface-card overflow-hidden"
          data-testid="credits-page-balance"
          aria-label="Your credit balance"
        >
          <div className="grid divide-y divide-[var(--hairline)] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            <Stat label="Your balance">
              <p
                className="font-mono text-[32px] leading-none nums text-themed"
                data-testid="credits-page-balance-amount"
              >
                {credits(balance.balanceCredits)}
              </p>
            </Stat>
            {/* ⛳ THE POST TOTAL, NOT THE PER-PLATFORM UNIT (fixed 2026-08-28).
                `postCostCredits` on the wire is the PER-PLATFORM rate — the
                balance route's own docblock says so, and
                components/credits/ActionCostNote.tsx makes the argument in
                full. Dividing a balance by it quoted the ONE-PLATFORM FLOOR as
                the number of posts: 10 credits read as "About 20 more premium
                posts", while the estimator further down THIS SAME SCREEN
                priced a month of posting at `DEFAULT_PLATFORM_COUNT`. One
                page, two prices for one action, and the bigger one was the
                sales pitch. `premiumPostTotalCredits` is the shared formula
                the point of spend uses, and the platform assumption is
                LABELLED rather than baked in. */}
            <Stat label="That buys">
              {balance.balanceCredits < postTotalCredits ? (
                <p className="text-body-sm text-themed-muted">
                  Not enough for another premium post across{" "}
                  {DEFAULT_PLATFORM_COUNT} platforms. A pack below unblocks you.
                </p>
              ) : (
                <>
                  <p className="font-mono text-[22px] leading-none nums text-themed">
                    {Math.floor(balance.balanceCredits / postTotalCredits)} posts
                  </p>
                  <p className="mt-2 text-label text-themed-muted">
                    at {DEFAULT_PLATFORM_COUNT} platforms each, or{" "}
                    {Math.floor(
                      balance.balanceCredits /
                        (postTotalCredits + balance.editCostCredits),
                    )}{" "}
                    posted and edited.
                  </p>
                </>
              )}
            </Stat>
            {/* ⛳ A TRIAL IS FUNDED ONCE, SO IT IS NEVER LABELLED "Every month"
                (fixed 2026-09-05, QA journey-02). `monthlyAllotmentCredits`
                carries TRIAL_CREDIT_GRANT for a trialing creator — the balance
                route sets it deliberately, because MAX's real 190 would be a
                promise nothing keeps (`rollUserCycle` grants a trial-funded
                account NOTHING). This label then re-implied the very refill
                that route was avoiding, and "Added on top of whatever is left"
                said it a second time, so a creator budgeted a month on a
                30-credit top-up that never arrives.

                The trial signal is the packs route's `reason` — `"TRIAL"` is
                exactly `trialFunded`, and it is the only trial fact this page
                is sent (`useCreditBalance`'s view carries none). */}
            {refusal === "TRIAL" ? (
              <Stat label="Trial credits">
                <p className="font-mono text-[22px] leading-none nums text-themed">
                  {balance.monthlyAllotmentCredits}
                </p>
                <p className="mt-2 text-label text-themed-muted">
                  Granted once, at the start of your trial. Nothing expires, and
                  nothing is added next month. A plan is what starts the monthly
                  credits.
                </p>
              </Stat>
            ) : (
              <Stat label="Every month">
                <p className="font-mono text-[22px] leading-none nums text-themed">
                  + {balance.monthlyAllotmentCredits}
                </p>
                <p className="mt-2 text-label text-themed-muted">
                  Added on top of whatever is left. Nothing expires.
                </p>
              </Stat>
            )}
          </div>
        </section>
      )}

      {/* ADMIN — the same frame as the metered strip, with a word where the
          figure would be. No number is invented (the wire sends none), no
          "That buys" arithmetic, and no low-balance or shortfall copy: this
          account is never charged. Its own test id on purpose, so
          `credits-page-balance` still means "a figure is on screen". */}
      {unlimited && (
        <section
          className="surface-card overflow-hidden"
          data-testid="credits-page-unlimited"
          aria-label="Your credit balance"
        >
          <Stat label="Your balance">
            <p className="font-mono text-[32px] leading-none text-themed">
              Unlimited
            </p>
            <p className="mt-2 text-label text-themed-muted">
              {INCLUDED_FOR_ADMINS}. You don&apos;t need credits to post or edit
              here. Packs are still yours to buy, and the credits land on this
              account.
            </p>
          </Stat>
        </section>
      )}

      {outsideCreditSystem && (
        <div
          className="surface-card p-4 shadow-[inset_2px_0_0_var(--color-warning)]"
          data-testid="credits-page-not-metered"
        >
          <p className="text-body-sm text-themed">
            Your plan uses non-phone posting, which costs nothing and never
            touches credits. Credits buy phone posting and warmup plus the
            editor pool, which comes with Pro and Max.
          </p>
          <Link
            href="/pricing"
            className="mt-2 inline-block text-control font-medium text-[var(--link)] hover:underline"
          >
            See plans
          </Link>
        </div>
      )}

      {/* ─── THE PACKS. THE POINT OF THE PAGE, SO THEY COME FIRST. ─────── */}
      <section>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-heading-3 text-themed">Buy a pack</h2>
          <p className="text-label text-themed-muted">
            One payment. Credits never expire and stack on top of your monthly
            allowance.
            {hasVolumeDiscount && " Bigger packs cost less per credit."}
          </p>
        </div>

        {packs === null ? (
          <div
            className="mt-4 flex items-center gap-3 surface-card p-5"
            data-testid="credit-packs-loading"
          >
            <RippleLoader
              variant="inline"
              hideLabel
              color="current"
              label="Loading credit packs"
              size={14}
            />
            <span className="text-control text-themed-muted">Loading packs…</span>
          </div>
        ) : packs.length === 0 ? (
          /* An empty list is a REAL answer — either this runtime has no Stripe
             prices configured, or the plan cannot spend credits. Both get a
             sentence rather than a Buy button that fails. */
          <div
            className="mt-4 surface-card p-5"
            data-testid="credit-packs-unavailable"
          >
            {/* ⛳ THE REFUSAL NAMES ITS REAL REASON, AND THE TRIAL GETS A WAY
                OUT (fixed 2026-09-05, QA journey-02). `purchasable === false`
                is TWO refusals, and this sentence only described one of them:
                a trialing creator IS credit-metered, is looking at their own
                balance and per-action prices on this same screen, and was told
                their plan does not use credits. The packs route names which
                refusal it is now; this reads it rather than guessing. Owner,
                2026-08-31: *"don't allow them to buy credits on trial. If they
                try to, tell them to upgrade to one of the plans"* — so the
                trial branch carries the link that resolves it, the same
                `/pricing/decide` POST /api/credits/topup's own 403 points at. */}
            <p className="text-body-sm text-themed">
              {purchasable === false
                ? refusal === "TRIAL"
                  ? "Credit top-ups aren't part of the free trial. Your trial credits are yours to spend; pick a plan and top-ups unlock right away."
                  : "Credit packs are for plans that use credits, so there is nothing here to buy on yours."
                : "Credit packs aren't available right now. Please contact support."}
            </p>
            {purchasable === false && refusal === "TRIAL" && (
              <Link
                href={TRIAL_UPGRADE_HREF}
                className="mt-2 inline-block text-control font-medium text-[var(--link)] hover:underline"
                data-testid="credit-packs-trial-upgrade"
              >
                Pick a plan
              </Link>
            )}
          </div>
        ) : (
          <>
            <div
              className={cn(
                "mt-4 grid gap-4",
                cardPacks.length >= 4
                  ? "sm:grid-cols-2 lg:grid-cols-4"
                  : cardPacks.length === 3
                    ? "md:grid-cols-3"
                    : cardPacks.length === 2
                      ? "sm:grid-cols-2"
                      : "max-w-sm",
                // A runtime with ONLY the Refill price configured has no cards
                // at all, and an empty grid would still print its top margin.
                cardPacks.length === 0 && "hidden",
              )}
            >
            {cardPacks.map((pack) => {
              const isPick = recommended?.id === pack.id;
              const art = PACK_ART[pack.id];
              return (
                <div
                  key={pack.id}
                  data-testid={`credit-pack-${pack.id}`}
                  className={cn(
                    "surface-card flex flex-col overflow-hidden",
                    isPick && "border-[var(--link)]",
                  )}
                >
                  {/* THE ART PLATE. A faint accent wash rather than a second
                      surface rung: the coins carry the Ripple mark and are the
                      only decoration on this page, so they get a ground that
                      separates them from the copy without adding a card edge
                      inside a card. Explicit width/height on the image, so a
                      four-across row cannot reflow as the files land. */}
                  {art && (
                    <div
                      className={cn(
                        "flex h-[168px] items-center justify-center border-b border-[var(--hairline)]",
                        "bg-[color-mix(in_srgb,var(--link)_7%,transparent)]",
                      )}
                    >
                    {/* `unoptimized` IS LOAD-BEARING, not a shortcut. Next's
                        optimizer re-encodes these to JPEG at this size, which
                        DROPS THE ALPHA CHANNEL — the cut-out coins came back
                        composited on solid black, i.e. a black square on the
                        light card. The sources are 8-27KB webp already sized
                        for a 2x 140px slot, so there is nothing for the
                        optimizer to win here anyway. `loading="eager"` because
                        the packs are the point of the page and must not pop in
                        behind an intersection observer. */}
                    <Image
                      src={art.src}
                      alt={art.alt}
                      width={ART_PX}
                      height={ART_PX}
                      unoptimized
                      loading="eager"
                      className="h-[140px] w-[140px] object-contain"
                    />
                    </div>
                  )}

                  <div className="flex flex-1 flex-col p-5">
                    {/* THE BADGE HAS A RESERVED SLOT ON EVERY CARD, NOT JUST
                        THE PICKED ONE. It used to render only when `isPick`,
                        which pushed the picked card's title, figure, blurb and
                        Buy button down by its own height — so in a four-across
                        row the recommended pack's heading sat below its
                        neighbours'. The slot is always in flow; only its
                        CONTENT is conditional. `min-h-*` (not a fixed height)
                        so a wrapped two-line badge still reserves what it
                        actually needs. */}
                    <span
                      aria-hidden={!isPick}
                      className={cn(
                        "mb-2 flex min-h-[1.5em] items-start gap-1 font-mono text-micro uppercase text-[var(--link)]",
                        !isPick && "invisible",
                      )}
                    >
                      {isPick && (
                        <>
                          <Check
                            className="mt-px h-3 w-3 shrink-0"
                            aria-hidden="true"
                          />
                          Covers your month
                        </>
                      )}
                    </span>
                    <h3 className="text-heading-3 text-themed">{pack.name}</h3>
                    <p className="mt-1 font-mono text-[26px] leading-none nums text-themed">
                      {pack.credits}
                      <span className="ml-1.5 text-label text-themed-muted">
                        credits
                      </span>
                    </p>
                    <PerCreditNote pack={pack} packs={packs} className="mt-2" />
                    <p className="mt-3 flex-1 text-label text-themed-muted">
                      {pack.blurb}
                    </p>
                    <button
                      type="button"
                      onClick={() => void buy(pack)}
                      disabled={busyPack !== null}
                      data-testid={`credit-pack-buy-${pack.id}`}
                      className={cn(
                        // h-11 = 44px, the mobile touch-target floor in RIPPLE-LINEAR-SPEC §4.
                        "mt-4 flex h-11 items-center justify-center gap-1.5 px-3 text-control font-medium transition-colors duration-state ease-state disabled:cursor-not-allowed disabled:opacity-50",
                        isPick ? "glass-button-primary" : "glass-button",
                      )}
                    >
                      {busyPack === pack.id ? (
                        <>
                          {/* animate-spin is banned repo-wide; the ripple
                              loader is the one spinner idiom. */}
                          <RippleLoader
                            variant="inline"
                            hideLabel
                            color="current"
                            label="Opening checkout"
                            size={14}
                          />
                          Opening checkout…
                        </>
                      ) : (
                        `Buy ${pack.name}`
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
            </div>

            {/* ─── JUST TOPPING UP? ────────────────────────────────────────
                The Refill rung as one row rather than a fifth card — see
                `cardPacks` above for why it left the grid. It keeps its
                `credit-pack-refill` / `credit-pack-buy-refill` hooks, so the
                pack is exactly as buyable as it was, and it carries the same
                recommendation marker a card does. */}
            {refillPack && (
              <div
                className="mt-4 flex flex-wrap items-center justify-between gap-3 surface-card px-5 py-4"
                data-testid={`credit-pack-${refillPack.id}`}
              >
                <div className="min-w-0">
                  <p className="text-body-sm text-themed">
                    Just topping up? {refillPack.name} is {refillPack.credits} credits.
                  </p>
                  <p className="mt-1 text-label text-themed-muted">{refillPack.blurb}</p>
                  <PerCreditNote pack={refillPack} packs={packs} className="mt-1" />
                </div>
                <div className="flex items-center gap-3">
                  {recommended?.id === refillPack.id && (
                    <span className="flex items-center gap-1 font-mono text-micro uppercase text-[var(--link)]">
                      <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
                      Covers your month
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void buy(refillPack)}
                    disabled={busyPack !== null}
                    data-testid={`credit-pack-buy-${refillPack.id}`}
                    className={cn(
                      // h-11 = the same 44px touch floor the pack buttons use.
                      "flex h-11 shrink-0 items-center justify-center gap-1.5 px-4 text-control font-medium transition-colors duration-state ease-state disabled:cursor-not-allowed disabled:opacity-50",
                      recommended?.id === refillPack.id
                        ? "glass-button-primary"
                        : "glass-button",
                    )}
                  >
                    {busyPack === refillPack.id ? (
                      <>
                        <RippleLoader
                          variant="inline"
                          hideLabel
                          color="current"
                          label="Opening checkout"
                          size={14}
                        />
                        Opening checkout…
                      </>
                    ) : (
                      `Buy ${refillPack.name}`
                    )}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </section>

      {/* ─── THE SIZING AID. UNDER the packs, and quieter than them. ───── */}
      <section className="surface-card p-5">
        <h2 className="text-heading-3 text-themed">Not sure which size?</h2>
        <p className="mt-1 text-body-sm text-themed-muted">
          Say how much you post and the pack that covers it gets the badge.
        </p>
        <div className="mt-5 grid gap-6 md:grid-cols-2">
          <Row
            label="Videos a month"
            value={estimate.videos}
            max={MAX_VIDEOS_PER_MONTH}
            sliderMax={SLIDER_MAX_VIDEOS}
            onChange={setVideosClamped}
            hint="Each one is posted and warmed up automatically."
          />
          <Row
            label="…of those, edited for you"
            value={estimate.edited}
            max={estimate.videos}
            sliderMax={Math.min(estimate.videos, SLIDER_MAX_VIDEOS)}
            onChange={setEdited}
            hint="Sent to Ripple's editor pool and returned as a finished cut."
          />
        </div>

        <div className="mt-6 flex flex-wrap items-baseline justify-between gap-3 border-t border-themed pt-4">
          <div className="text-body-sm text-themed-muted">
            {estimate.videos} posted
            <span className="text-themed-dim"> · </span>
            {estimate.postCredits} credits
            {estimate.edited > 0 && (
              <>
                <span className="text-themed-dim"> + </span>
                {estimate.edited} edited
                <span className="text-themed-dim"> · </span>
                {estimate.editCredits} credits
              </>
            )}
          </div>
          <div
            className="font-mono text-body nums text-themed"
            data-testid="credits-estimate"
          >
            {estimate.totalCredits} credits / month
          </div>
        </div>
        <p
          className="mt-2 text-label text-themed-dim"
          data-testid="credits-estimate-assumption"
        >
          Assumes {estimate.platforms} platform{estimate.platforms === 1 ? "" : "s"}{" "}
          per post, the typical fan-out. Posting to fewer platforms costs less;
          your real charge is based on the platforms you actually select.
        </p>
      </section>

      {/* ─── WHERE THE CREDITS WENT ──────────────────────────────────────
          The balance above says WHAT IS LEFT; this says WHY. Inside the same
          `metered` branch, so Q8 holds: a creator outside the credit system is
          never shown a statement (and the route never reads their ledger). */}
      {metered && <CreditStatement />}
    </div>
  );
}

/**
 * `useSearchParams` reads the `?from` token a refusal state puts on the URL, and
 * Next requires it under a Suspense boundary for prerendering — the same wrapper
 * app/posts/create/page.tsx uses for its `?tab` deep link.
 */
export default function CreditsPage() {
  return (
    <Suspense
      fallback={
        <div className="relative flex h-[50vh] items-center justify-center">
          <RippleLoader variant="drop" className="absolute" />
        </div>
      }
    >
      <CreditsPageInner />
    </Suspense>
  );
}
