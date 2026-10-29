"use client";

/**
 * `/credits` — see what you have, buy more.
 *
 * ═══ PRO AND MAX ONLY (owner, 2026-10-23) ═════════════════════════════════
 * Credits pay for edits from Ripple editors, and only Pro and Max buy them.
 * `layout.tsx` redirects every other account to `/billing`, so this page never
 * renders a "your plan has no credits" state. There is no monthly allowance and
 * no trial grant here: the balance is what the creator bought, the packs are
 * what they can buy, and the statement is where it went.
 *
 * ═══ EVERY NUMBER ON THIS PAGE IS READ, NEVER TYPED ════════════════════════
 * The edit price comes from `priceCredits`, the same versioned table the meter
 * charges from, so appending a rate version moves this copy with it.
 *
 * ═══ IT SHOWS ONLY PACKS THIS RUNTIME CAN CHARGE FOR ══════════════════════
 * `sellablePacks()` is server-side by nature (it reads `process.env`), so this
 * client page asks `GET /api/credits/packs`. An empty list is a legitimate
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
import { MONTHLY_EDITING_PAUSED_MESSAGE } from "@/lib/editor/ingredients";
import {
  centsPerCredit,
  packSavingPercent,
  type CreditPack,
  type PublicCreditPack,
} from "@/lib/credits/packs";
import {
  credits,
  useCreditBalance,
} from "@/components/credits/use-credit-balance";
import { CreditStatement } from "@/components/credits/CreditStatement";
import { rememberTopup } from "@/components/credits/topup-return";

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
  const [busyPack, setBusyPack] = useState<CreditPack["id"] | null>(null);

  /**
   * What this runtime can actually sell. `null` while loading — deliberately
   * distinct from `[]`, which MEANS "nothing is sellable here" and gets its own
   * honest panel. Collapsing the two would flash "credits aren't available" at
   * every creator for one render.
   */
  const [packs, setPacks] = useState<PublicCreditPack[] | null>(null);
  const [purchasable, setPurchasable] = useState<boolean | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/credits/packs");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as {
          purchasable: boolean;
          reason?: string;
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
        }
      }
    })();
    return () => {
      live = false;
    };
  }, []);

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

  // ONE source — the versioned table the ledger charges against.
  const editCost = priceCredits("EDIT");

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
        // The server names where to go when it will not open Checkout for
        // this account; follow it rather than toasting a dead end.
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

  const metered = balance !== null && balance.metered;

  /** What the balance buys: edits, the only thing a credit pays for. */
  const editUnitCredits = metered ? balance.editCostCredits : editCost;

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
          Credits pay for edits past the ones your plan includes. One edit
          costs {credits(editCost)}.
        </p>
      </header>

      {/* ─── WHAT YOU HAVE, AND WHAT IT BUYS ─────────────────────────────
          A creator standing on the BUY page must see their own balance:
          buying blind is how people buy the wrong size. Two tiles, one frame,
          divided by hairlines. No allowance tile, no trial tile: the balance is
          what was bought. */}
      {metered && (
        <section
          className="surface-card overflow-hidden"
          data-testid="credits-page-balance"
          aria-label="Your credit balance"
        >
          <div className="grid divide-y divide-[var(--hairline)] sm:grid-cols-2 sm:divide-x sm:divide-y-0">
            <Stat label="Your balance">
              <p
                className="font-mono text-[32px] leading-none nums text-themed"
                data-testid="credits-page-balance-amount"
              >
                {credits(balance.balanceCredits)}
              </p>
            </Stat>
            <Stat label="That buys">
              {balance.editingPaused ? (
                <p className="text-body-sm text-themed-muted" data-testid="credits-page-editing-paused">
                  {MONTHLY_EDITING_PAUSED_MESSAGE}
                </p>
              ) : balance.balanceCredits < editUnitCredits ? (
                <p className="text-body-sm text-themed-muted">
                  {balance.nextEditNeedsCredits === false
                    ? "Your next edit is included."
                    : "Not enough for another edit. A pack below unblocks you."}
                </p>
              ) : (
                <p className="font-mono text-[22px] leading-none nums text-themed">
                  {Math.floor(balance.balanceCredits / editUnitCredits)} edits
                </p>
              )}
            </Stat>
          </div>
        </section>
      )}

      {/* ─── THE PACKS. THE POINT OF THE PAGE, SO THEY COME FIRST. ─────── */}
      <section>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-heading-3 text-themed">Buy a pack</h2>
          <p className="text-label text-themed-muted">
            One payment. Credits never expire.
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
            <p className="text-body-sm text-themed">
              {purchasable === false && refusal === "TRIAL"
                ? "Pick a plan to buy credit packs."
                : purchasable === false && refusal === "EDITING_PAUSED"
                ? "Editing is paused right now, so credit packs are not on sale."
                : purchasable === false
                ? "Credit packs are for plans that use credits, so there is nothing here to buy on yours."
                : "Credit packs aren't available right now. Please contact support."}
            </p>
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
              const art = PACK_ART[pack.id];
              return (
                <div
                  key={pack.id}
                  data-testid={`credit-pack-${pack.id}`}
                  className="surface-card flex flex-col overflow-hidden"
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
                      // h-11 = 44px, the mobile touch-target floor in RIPPLE-LINEAR-SPEC §4.
                      className="glass-button mt-4 flex h-11 items-center justify-center gap-1.5 px-3 text-control font-medium transition-colors duration-state ease-state disabled:cursor-not-allowed disabled:opacity-50"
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
                pack is exactly as buyable as it was. */}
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
                  <button
                    type="button"
                    onClick={() => void buy(refillPack)}
                    disabled={busyPack !== null}
                    data-testid={`credit-pack-buy-${refillPack.id}`}
                    // h-11 = the same 44px touch floor the pack buttons use.
                    className="glass-button flex h-11 shrink-0 items-center justify-center gap-1.5 px-4 text-control font-medium transition-colors duration-state ease-state disabled:cursor-not-allowed disabled:opacity-50"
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
