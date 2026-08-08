"use client";

/**
 * `/credits` — buy Hyper Credits.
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
 * priced: rates.ts folds warmup into POST ("POST covers the post AND its
 * warmup"). A third slider would imply a charge that does not exist and quote
 * everyone high, so warmup is stated as included instead.
 */
import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { cn } from "@/lib/utils";
import { useToast } from "@/lib/toast-context";
import {
  CREDIT_PACKS,
  MAX_VIDEOS_PER_MONTH,
  estimateCredits,
  recommendPack,
  type CreditPack,
} from "@/lib/credits/packs";
import { useCreditBalance, credits } from "@/components/credits/use-credit-balance";

const SLIDER =
  "w-full accent-[var(--link)] cursor-pointer";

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
          className="w-20 border border-themed bg-transparent px-2 py-0.5 text-right font-mono text-[17px] nums text-themed focus:outline-none focus:border-[var(--link)]"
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
      <p className="mt-1 text-body-sm text-themed-muted">{hint}</p>
    </div>
  );
}

export default function CreditsPage() {
  const toast = useToast();
  const { balance } = useCreditBalance();
  const [videos, setVideos] = useState(8);
  const [edited, setEdited] = useState(4);
  const [busyPack, setBusyPack] = useState<CreditPack["id"] | null>(null);

  const estimate = useMemo(() => estimateCredits(videos, edited), [videos, edited]);
  const recommended = useMemo(
    () => recommendPack(estimate.totalCredits),
    [estimate.totalCredits],
  );

  // The slider is the source of truth for `edited`; clamping here as well as in
  // estimateCredits keeps the DISPLAYED number honest when videos drops below
  // it, rather than showing "edit 9 of 3 videos" until the next render.
  const setVideosClamped = (n: number) => {
    setVideos(n);
    if (edited > n) setEdited(n);
  };

  const buy = async (pack: CreditPack) => {
    if (busyPack) return;
    setBusyPack(pack.id);
    try {
      const res = await fetch("/api/credits/topup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from: "create", pack: pack.id }),
      });
      const body = (await res.json().catch(() => null)) as
        | { url?: string | null; error?: string }
        | null;
      if (!res.ok || !body?.url) {
        setBusyPack(null);
        toast.error(body?.error ?? "Couldn't start the purchase. Please try again.");
        return;
      }
      window.location.href = body.url;
    } catch {
      setBusyPack(null);
      toast.error("Couldn't reach the checkout. Please try again.");
    }
  };

  const unlimited = balance !== null && !balance.metered && "unlimited" in balance;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 space-y-8">
      <div>
        <Link
          href="/posts/create"
          className="inline-flex items-center gap-1.5 text-body-sm text-themed-muted hover:text-themed"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to Auto Poster
        </Link>
        <h1 className="mt-3 text-2xl font-semibold text-themed">Buy credits</h1>
        <p className="mt-1 text-body-sm text-themed-muted">
          Credits cover auto-warmup and posting — 1 credit is one post plus its
          warmup across every platform you post to. Editing is 4 credits.
        </p>
      </div>

      {unlimited && (
        <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-4 shadow-[inset_2px_0_0_var(--color-primary)]">
          <p className="text-body-sm text-themed">
            Your admin account is never charged, so you don&apos;t need credits to
            post or edit here. You can still buy a pack for an account that does.
          </p>
        </div>
      )}

      {/* ─── The slider ─── */}
      <section className="border border-themed bg-[var(--surface)] p-5">
        <h2 className="text-body font-semibold text-themed">
          How much do you post?
        </h2>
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

        <div className="mt-6 flex flex-wrap items-baseline justify-between gap-3 border-t border-[var(--hairline)] pt-4">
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
      </section>

      {/* ─── The packs ─── */}
      <section>
        <h2 className="text-body font-semibold text-themed">Packs</h2>
        <div className="mt-4 grid gap-4 md:grid-cols-3">
          {CREDIT_PACKS.map((pack) => {
            const isPick = recommended?.id === pack.id;
            return (
              <div
                key={pack.id}
                data-testid={`credit-pack-${pack.id}`}
                className={cn(
                  "flex flex-col border p-5",
                  isPick
                    ? "border-[var(--link)] shadow-[inset_2px_0_0_var(--link)]"
                    : "border-themed",
                )}
              >
                {isPick && (
                  <span className="mb-2 inline-flex w-fit items-center gap-1 font-mono text-micro uppercase text-[var(--link)]">
                    <Check className="h-3 w-3" aria-hidden="true" />
                    Covers your month
                  </span>
                )}
                <h3 className="text-body font-semibold text-themed">{pack.name}</h3>
                <p className="mt-1 font-mono text-[24px] nums text-themed">
                  {pack.credits}
                  <span className="ml-1 text-[13px] text-themed-muted">credits</span>
                </p>
                <p className="mt-2 flex-1 text-body-sm text-themed-muted">{pack.blurb}</p>
                <button
                  type="button"
                  onClick={() => void buy(pack)}
                  disabled={busyPack !== null}
                  data-testid={`credit-pack-buy-${pack.id}`}
                  className={cn(
                    "mt-4 flex items-center justify-center gap-1.5 px-3 py-2 text-body-sm font-medium transition-colors duration-state ease-state disabled:cursor-not-allowed disabled:opacity-50",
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
        <p className="mt-4 text-body-sm text-themed-muted">
          Credits roll over — an unused credit stays on the account.
        </p>
      </section>
    </div>
  );
}
