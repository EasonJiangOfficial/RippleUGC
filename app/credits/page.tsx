"use client";

/**
 * `/credits` — see what you have, see what it costs, buy more.
 *
 * Owner: *"The 'Get more credits' button should lead you to a page that has the
 * different credit packages and then a slider for usability. The person should
 * choose a package based on how many videos they need edited and auto-posted
 * and auto-warmed up."*
 *
 * Before this, the sidebar button opened Stripe Checkout directly for one fixed
 * pack — no packages, no way to reason about size, and for an ADMIN it 403'd
 * with "Your plan doesn't use credits" (a button to nowhere).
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
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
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
  estimateCredits,
  recommendPack,
  type CreditPack,
  type PublicCreditPack,
} from "@/lib/credits/packs";
import { useCreditBalance, credits } from "@/components/credits/use-credit-balance";
import { premiumPostTotalCredits } from "@/components/credits/ActionCostNote";
import { CreditStatement } from "@/components/credits/CreditStatement";
import { rememberTopup } from "@/components/credits/topup-return";

const SLIDER =
  "w-full accent-[var(--link)] cursor-pointer";

/**
 * Where Stripe returns the buyer. A TOKEN validated against a closed set — the
 * server owns the URL (`RETURN_PATHS` in app/api/credits/topup/route.ts) and an
 * unknown token falls back there too, so this is belt-and-braces rather than
 * the security boundary. `startCreditTopup` puts it on the URL when a refusal
 * state sends someone here, so a creator blocked in the planner is returned to
 * the planner rather than to a generic page.
 */
const ORIGINS = new Set(["create", "editing"]);

function Row({
  label,
  value,
  max,
  onChange,
  hint,
}: {
  label: string;
  value: number;
  max: number;
  onChange: (n: number) => void;
  hint: string;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <label className="text-body-sm font-medium text-themed">{label}</label>
        {/* A TYPEABLE number, not a read-only span. On a 0-1000 track the range
            most creators actually live in (single digits to ~30) occupies the
            first 3% — the default of 8 sits visually pinned to the left rail
            and is fiddly to hit by dragging. Typing is the only precise input
            at this scale, so the readout doubles as the field. */}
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
        max={max}
        // step=1, deliberately. A coarser step was tried and was worse: at
        // step 5 the page's own default of 8 is not on the grid, so arrow keys
        // jump 5 -> 10 and the value the page loads with cannot be returned to.
        // Precision comes from the number field above, not from the step.
        step={1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className={SLIDER}
        aria-label={label}
      />
      <p className="mt-1.5 text-label text-themed-muted">{hint}</p>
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

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const res = await fetch("/api/credits/packs");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as {
          purchasable: boolean;
          packs: PublicCreditPack[];
        };
        if (!live) return;
        setPacks(body.packs ?? []);
        setPurchasable(Boolean(body.purchasable));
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

  const estimate = useMemo(() => estimateCredits(videos, edited), [videos, edited]);
  // Recommend from the packs that can actually be BOUGHT, never from the full
  // declared table: recommending a pack whose Buy button 503s is worse than
  // recommending nothing.
  const recommended = useMemo(
    () => (packs?.length ? recommendPack(estimate.totalCredits, packs) : null),
    [estimate.totalCredits, packs],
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
          | { url?: string | null; credits?: number; error?: string }
          | null;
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

  const unlimited = balance !== null && !balance.metered && "unlimited" in balance;
  const metered = balance !== null && balance.metered;
  /** LITE/FREE — outside the credit system, spec Q8. Not "short of credits". */
  const outsideCreditSystem =
    balance !== null && !balance.metered && !("unlimited" in balance);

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
      <div>
        <Link
          href="/posts/create"
          className="inline-flex items-center gap-1.5 text-control text-themed-muted transition-colors duration-state ease-state hover:text-themed"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to Auto Poster
        </Link>
        <h1 className="mt-3 text-heading-3 text-themed">Buy credits</h1>
        <p className="mt-1 text-body-sm text-themed-muted">
          Credits cover the premium rail: a post plus its auto-warmup costs{" "}
          {credits(postCost)} per platform you publish to, and having an
          editor cut a video costs {credits(editCost)}. Posting through the
          API is free on every plan.
        </p>
      </div>

      {/* ─── WHAT YOU HAVE, AND WHAT YOUR NEXT ACTIONS COST ───────────────
          A creator standing on the BUY page could not previously see their own
          balance: the page fetched it and used it for one boolean. Buying
          blind is how people buy the wrong size. Q8 keeps this inside the
          metered branch — a LITE creator is never shown a credit figure. */}
      {metered && (
        <section
          className="surface-card p-5"
          data-testid="credits-page-balance"
          aria-label="Your credit balance"
        >
          <p className="font-mono text-micro uppercase text-themed-dim">
            Your balance
          </p>
          <p
            className="mt-1.5 font-mono text-[28px] leading-none nums text-themed"
            data-testid="credits-page-balance-amount"
          >
            {credits(balance.balanceCredits)}
          </p>
          {/* ⛳ THE POST TOTAL, NOT THE PER-PLATFORM UNIT (fixed 2026-08-28).
              `postCostCredits` on the wire is the PER-PLATFORM rate — the
              balance route's own docblock says so, and
              components/credits/ActionCostNote.tsx makes the argument in full.
              Dividing a balance by it quoted the ONE-PLATFORM FLOOR as the
              number of posts: 10 credits read as "About 20 more premium
              posts", while the estimator further down THIS SAME SCREEN priced
              a month of posting at `DEFAULT_PLATFORM_COUNT`. One page, two
              prices for one action, and the bigger one was the sales pitch.
              `premiumPostTotalCredits` is the shared formula the point of
              spend uses, and the platform assumption is LABELLED rather than
              baked in — exactly as `credits-estimate-assumption` labels it. */}
          <p className="mt-2 text-body-sm text-themed-muted">
            {balance.balanceCredits < postTotalCredits
              ? `That is not enough for another premium post across ${DEFAULT_PLATFORM_COUNT} platforms. A pack below unblocks you.`
              : `About ${Math.floor(balance.balanceCredits / postTotalCredits)} more premium posts at ${DEFAULT_PLATFORM_COUNT} platforms each, or ${Math.floor(balance.balanceCredits / (postTotalCredits + balance.editCostCredits))} more posted-and-edited videos.`}
          </p>
          <p className="mt-2 text-body-sm text-themed-dim">
            {balance.monthlyAllotmentCredits} credits are added every month on
            your plan, on top of whatever is left.
          </p>
        </section>
      )}

      {/* ─── WHERE THE CREDITS WENT ──────────────────────────────────────
          The balance above says WHAT IS LEFT; this says WHY. Inside the same
          `metered` branch, so Q8 holds: a creator outside the credit system is
          never shown a statement (and the route never reads their ledger). */}
      {metered && <CreditStatement />}

      {unlimited && (
        <div className="surface-card p-4 shadow-[inset_2px_0_0_var(--color-primary)]">
          <p className="text-body-sm text-themed">
            Your admin account is never charged, so you don&apos;t need credits to
            post or edit here. You can still buy a pack for an account that does.
          </p>
        </div>
      )}

      {outsideCreditSystem && (
        <div
          className="surface-card p-4 shadow-[inset_2px_0_0_var(--color-warning)]"
          data-testid="credits-page-not-metered"
        >
          <p className="text-body-sm text-themed">
            Your plan posts through the API, which costs nothing and never
            touches credits. Credits buy the premium rail (auto-warmup and the
            editor pool), which comes with Pro and Max.
          </p>
          <Link
            href="/pricing"
            className="mt-2 inline-block text-control font-medium text-[var(--link)] hover:underline"
          >
            See plans
          </Link>
        </div>
      )}

      {/* ─── The slider ─── */}
      <section className="surface-card p-5">
        <h2 className="text-heading-3 text-themed">How much do you post?</h2>
        <div className="mt-4 grid gap-6 md:grid-cols-2">
          <Row
            label="Videos a month"
            value={estimate.videos}
            max={MAX_VIDEOS_PER_MONTH}
            onChange={setVideosClamped}
            hint="Each one is posted and warmed up automatically."
          />
          <Row
            label="…of those, edited for you"
            value={estimate.edited}
            max={estimate.videos}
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
          <div className="font-mono text-[22px] nums text-themed" data-testid="credits-estimate">
            {estimate.totalCredits} credits / month
          </div>
        </div>
        <p className="mt-2 text-body-sm text-themed-dim" data-testid="credits-estimate-assumption">
          Assumes {estimate.platforms} platform{estimate.platforms === 1 ? "" : "s"}{" "}
          per post, the typical fan-out. Posting to fewer platforms costs
          less; your real charge is based on the platforms you actually
          select.
        </p>
      </section>

      {/* ─── The packs ─── */}
      <section>
        <h2 className="text-heading-3 text-themed">Packs</h2>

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
              {purchasable === false
                ? "Credit packs are for plans that use credits, so there is nothing here to buy on yours."
                : "Credit packs aren't available right now. Please contact support."}
            </p>
          </div>
        ) : (
          <div
            className={cn(
              "mt-4 grid gap-4",
              packs.length >= 4
                ? "sm:grid-cols-2 lg:grid-cols-4"
                : packs.length === 3
                  ? "md:grid-cols-3"
                  : packs.length === 2
                    ? "sm:grid-cols-2"
                    : "max-w-sm",
            )}
          >
            {packs.map((pack) => {
              const isPick = recommended?.id === pack.id;
              return (
                <div
                  key={pack.id}
                  data-testid={`credit-pack-${pack.id}`}
                  className={cn(
                    "surface-card flex flex-col p-5",
                    isPick &&
                      "border-[var(--link)] shadow-[inset_2px_0_0_var(--link)]",
                  )}
                >
                  {/* THE BADGE HAS A RESERVED SLOT ON EVERY CARD, NOT JUST THE
                      PICKED ONE. It used to render only when `isPick`, which
                      pushed the picked card's title, figure, blurb and Buy
                      button down by its own height — so in a four-across row
                      the recommended pack's heading sat below its neighbours'
                      and, once the label wrapped at a narrow column, it read
                      as the badge colliding with the title underneath. The
                      slot is always in flow; only its CONTENT is conditional,
                      so all four cards start their titles on the same line at
                      every width. `min-h-*` (not a fixed height) so a wrapped
                      two-line badge still reserves what it actually needs. */}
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
                  <p className="mt-1 font-mono text-[24px] nums text-themed">
                    {pack.credits}
                    <span className="ml-1 text-label text-themed-muted">credits</span>
                  </p>
                  <p className="mt-2 flex-1 text-control text-themed-muted">{pack.blurb}</p>
                  <button
                    type="button"
                    onClick={() => void buy(pack)}
                    disabled={busyPack !== null}
                    data-testid={`credit-pack-buy-${pack.id}`}
                    className={cn(
                      "mt-4 flex h-9 items-center justify-center gap-1.5 px-3 text-control font-medium transition-colors duration-state ease-state disabled:cursor-not-allowed disabled:opacity-50",
                      isPick ? "glass-button-primary" : "glass-button",
                    )}
                  >
                    {busyPack === pack.id ? (
                      <>
                        {/* animate-spin is banned repo-wide; the ripple loader is
                            the one spinner idiom. */}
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
              );
            })}
          </div>
        )}

        <p className="mt-4 text-label text-themed-muted">
          Credits roll over: an unused credit stays on the account.
        </p>
      </section>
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
