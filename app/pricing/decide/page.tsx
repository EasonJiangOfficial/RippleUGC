"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion } from "framer-motion";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Toggle } from "@/components/ui/Toggle";
import { Table, type TableColumn } from "@/components/ui/Table";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";
import { PLAN_FEATURES, type PlanFeature } from "@/lib/plan-features";
import {
  PRICING,
  PLAN_RAILS_SUMMARY,
  UGC_VIDEO_RATE,
  vidsForPrice,
  formatPrice,
  ANNUAL_MONTHS_FREE,
  PLAN_CARD_TAGLINES,
  PLAN_CARD_HIGHLIGHTS,
  type SoldTier,
} from "@/lib/pricing-display";
import { Check, X, Crown, Rocket, Sparkles, Timer } from "lucide-react";

type Interval = "monthly" | "yearly";
type Action = SoldTier | "free" | null;

/**
 * Forced pricing decision page (post-trial).
 *
 * Trial users are on MAX during the trial. When it ends they must choose:
 * Keep Max (checkout), step down to Pro or Lite (checkout), or DECLINE.
 * The card is never charged until they pick a paid tier. TrialGate routes
 * expired-trial users here and blocks the rest of the app until they decide.
 *
 * ═══ THE ZERO-PRICE CARD IS GONE (owner, 2026-07-31) ═══════════════════════
 * This page used to render the unpaid tier as a full pricing card with a zero
 * price and a "forever" qualifier. That tier is no longer a product — it is the
 * internal terminal state for "no active subscription" (spec Q17) — so the
 * three CARDS are now the three SOLD tiers (Lite / Pro / Max), matching
 * `SOLD_TIERS`. A guard test asserts the old literals appear nowhere in this
 * file, comments included, which is why this note avoids quoting them.
 *
 * Declining is still possible and still hits `/api/pricing/decision/free`; it
 * is a plain-text link under the cards rather than a card, because a card is a
 * sales surface, and a zero-price card would re-advertise the tier we stopped
 * selling.
 * Removing the exit entirely was not an option — it would trap a user who does
 * not want to pay behind a gate that blocks the whole app.
 *
 * ═══ THE COMPARISON MATRIX IS NOW `ui/Table` (V2.1) ════════════════════════
 * It used to be a hand-rolled `grid-cols-[2fr_1fr_1fr_1fr]` with two local
 * components (`Cell`, `FeatureRow`) reimplementing rows, header cells, zebra
 * striping and last-row border suppression — ~60 lines that the shared table
 * primitive already does, better (real `<table>`/`<th>` semantics, a scroll
 * frame so the page never scrolls sideways, no zebra). Both are gone.
 */
export default function PricingDecidePage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [interval, setInterval] = useState<Interval>("yearly");
  const [action, setAction] = useState<Action>(null);
  const [error, setError] = useState<string | null>(null);

  const confirming = searchParams.get("status") === "success";

  useEffect(() => {
    if (!confirming) return;
    let cancelled = false;
    let attempts = 0;
    const maxAttempts = 15;
    const poll = async () => {
      attempts += 1;
      try {
        const res = await fetch("/api/user/plan", { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          if (!data?.needsDecision) {
            if (!cancelled) router.replace("/dashboard?upgraded=true");
            return;
          }
        }
      } catch {
        /* retry */
      }
      if (cancelled) return;
      if (attempts >= maxAttempts) {
        router.replace("/dashboard?upgraded=true");
        return;
      }
      window.setTimeout(poll, 2000);
    };
    poll();
    return () => {
      cancelled = true;
    };
  }, [confirming, router]);

  const chooseFree = useCallback(async () => {
    setError(null);
    setAction("free");
    try {
      const res = await fetch("/api/pricing/decision/free", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        router.replace("/dashboard");
        return;
      }
      setError(data?.error || "Could not save your choice. Please try again.");
    } catch {
      setError("Could not save your choice. Please try again.");
    } finally {
      setAction(null);
    }
  }, [router]);

  const choosePaid = useCallback(
    async (tier: SoldTier) => {
      setError(null);
      setAction(tier);
      try {
        const res = await fetch(`/api/pricing/decision/${tier}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ interval }),
        });
        const data = await res.json().catch(() => ({}));
        if (data?.url) {
          window.location.href = data.url;
          return;
        }
        if (data?.error === "Already subscribed") {
          router.replace("/dashboard");
          return;
        }
        setError(data?.error || "Could not start checkout. Please try again.");
        setAction(null);
      } catch {
        setError("Could not start checkout. Please try again.");
        setAction(null);
      }
    },
    [interval, router],
  );

  if (confirming) {
    // variant="drop" is itself the full-page state (fixed inset-0 on the
    // themed ground), so it needs no centering wrapper of its own.
    return <RippleLoader variant="drop" label="Confirming your subscription" />;
  }

  // Order: Lite (left) · Pro (middle) · Max (right) — ascending, matching
  // SOLD_TIERS. Every card is a real checkout; the decline path is the link
  // rendered under the grid, not a card.
  const cards = [
    {
      key: "lite" as const,
      label: "Lite",
      price: PRICING.lite,
      icon: Sparkles,
      cta: "Continue with Lite",
      badge: "",
      onClick: () => choosePaid("lite"),
      highlighted: false,
    },
    {
      key: "pro" as const,
      label: "Pro",
      price: PRICING.pro,
      icon: Crown,
      cta: "Continue with Pro",
      badge: "",
      onClick: () => choosePaid("pro"),
      highlighted: false,
    },
    {
      key: "max" as const,
      label: "Max",
      price: PRICING.max,
      icon: Rocket,
      cta: "Keep Max",
      badge: "Your trial plan · Recommended",
      onClick: () => choosePaid("max"),
      highlighted: true,
    },
  ] satisfies ReadonlyArray<{ key: SoldTier; [k: string]: unknown }>;

  // Taglines/highlights come from lib/pricing-display so this page, the landing
  // cards and the in-app pricing page can never describe the same tier three
  // different ways — they used to be hand-copied here and had already drifted
  // (Max's highlights listed a portfolio website the landing page did not).
  const CARD_TAGLINE = PLAN_CARD_TAGLINES;
  const CARD_HIGHLIGHTS = PLAN_CARD_HIGHLIGHTS;

  /* The comparison matrix. Columns are declared once; rows are PLAN_FEATURES,
     so a new feature is a data change and never a layout change. */
  const featureColumns: TableColumn<PlanFeature>[] = [
    {
      key: "__feature__",
      header: "Compare plans",
      className: "text-themed-muted",
      render: (row) => row.name,
    },
    ...(
      [
        { key: "lite", label: "Lite", icon: Sparkles },
        { key: "pro", label: "Pro", icon: Crown },
        { key: "max", label: "Max", icon: Rocket },
      ] as const
    ).map(({ key, label, icon: Icon }): TableColumn<PlanFeature> => ({
      key,
      align: "center",
      header: (
        <span className="inline-flex items-center gap-1">
          <Icon className="w-3 h-3" aria-hidden="true" />
          {label}
        </span>
      ),
      // Max is the recommended column, so it takes the selection treatment
      // the spec gives a selected row: the `sel` tint + a 2px Klein edge.
      headClassName:
        key === "max"
          ? "bg-[var(--sel)] border-b-2 border-b-[color:var(--color-primary)] text-[var(--color-primary)]"
          : undefined,
      className: key === "max" ? "bg-[var(--sel)] text-themed" : undefined,
      render: (row) => {
        const v = row[key];
        if (v === false) {
          return (
            <X
              aria-label="Not included"
              className="mx-auto h-4 w-4 text-themed-dim"
            />
          );
        }
        if (v === true) {
          return (
            <Check
              aria-label="Included"
              className="mx-auto h-4 w-4 text-[var(--color-success)]"
            />
          );
        }
        return <span className="nums font-mono text-mono-data">{v}</span>;
      },
    })),
  ];

  return (
    <div className="min-h-screen w-full flex flex-col items-center px-4 py-14">
      <div className="w-full max-w-6xl">

        {/* ── Hero header ────────────────────────────────────────── */}
        <motion.div
          className="text-center mb-10"
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: "easeOut" }}
        >
          <div className="mb-5 inline-flex items-center gap-2 border border-[var(--color-warning)] px-3.5 py-1.5 font-mono text-micro uppercase text-[var(--color-warning)]">
            <Timer className="w-3.5 h-3.5" aria-hidden="true" />
            Your 7-day free trial has ended
          </div>

          <h1 className="text-display-2 text-themed">
            Choose your <span className="text-shimmer">plan</span>
          </h1>
          <p className="mx-auto mt-3 max-w-md text-body text-themed-muted">
            You&apos;ve been on Max during your trial. Keep it, or step down to
            Pro or Lite.{" "}
            <span className="font-medium text-themed">
              No charge until you pick a plan.
            </span>
          </p>
          {/* THE TWO RAILS — the same sentence /pricing and the landing page
              show, from lib/plan-features.ts. This is the surface where it
              matters most: a trialing user is being asked to price credits
              they have never spent, and the default (wrong) reading is that
              credits fund their posting. They do not. */}
          <p className="mx-auto mt-3 max-w-2xl text-body-sm text-themed-dim">
            {PLAN_RAILS_SUMMARY}
          </p>
        </motion.div>

        {/* ── Error banner ───────────────────────────────────────── */}
        {error && (
          <motion.div
            role="alert"
            className="mb-6 border border-[var(--color-danger)] bg-[var(--surface)] px-4 py-3 text-center text-body-sm text-[var(--color-danger)]"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
          >
            {error}
          </motion.div>
        )}

        {/* ── Billing toggle ─────────────────────────────────────── */}
        <div className="flex items-center justify-center gap-3 mb-8">
          <span
            className={`text-body-sm font-medium transition-colors duration-state ease-state ${
              interval === "monthly" ? "text-themed" : "text-themed-dim"
            }`}
          >
            Monthly
          </span>
          <Toggle
            checked={interval === "yearly"}
            onChange={(next) => setInterval(next ? "yearly" : "monthly")}
            ariaLabel="Toggle yearly billing"
            tone="blue"
          />
          <span
            className={`text-body-sm font-medium transition-colors duration-state ease-state ${
              interval === "yearly" ? "text-themed" : "text-themed-dim"
            }`}
          >
            Yearly
            <span className="ml-2 font-mono text-micro uppercase text-[var(--color-success)]">
              {ANNUAL_MONTHS_FREE} months free
            </span>
          </span>
        </div>

        {/* ── Tier cards ─────────────────────────────────────────── */}
        {/* items-STRETCH, not items-start: the cards' taglines wrap to
            different heights (the entry tier's is two lines), and with
            `items-start` each card sized to its own content, so the `mt-auto`
            CTA buttons landed at three different vertical positions.
            Stretching equalises the row height and lets mt-auto do its job. */}
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 mb-6 items-stretch">
          {cards.map((c, i) => {
            const Icon = c.icon;
            const monthly =
              interval === "yearly" ? c.price.yearlyMonthly : c.price.monthly;
            return (
              <motion.div
                key={c.key}
                className="relative"
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: "easeOut", delay: i * 0.07 }}
              >
                {/* Recommended badge — floats above card */}
                {c.badge && (
                  <div className="absolute -top-3 inset-x-0 z-10 flex justify-center">
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap bg-[var(--accent-fill)] px-4 py-1.5 font-mono text-micro uppercase text-[var(--accent-fill-label)]">
                      <Rocket className="w-3 h-3" aria-hidden="true" />
                      {c.badge}
                    </span>
                  </div>
                )}

                {/* Card — mirrors the landing pricing card */}
                <div
                  className={`flex h-full flex-col bg-[var(--surface)] p-8 lg:p-6 xl:p-8 ${
                    c.highlighted
                      ? "border-2 border-[var(--color-primary)]"
                      : "border border-[var(--hairline)]"
                  }`}
                >
                  {/* Plan name */}
                  <h2 className="text-heading-2 text-themed">{c.label}</h2>
                  <p className="mt-2 mb-6 text-body-sm text-themed-dim">
                    {CARD_TAGLINE[c.key]}
                  </p>

                  {/* Price — framed in UGC videos, math below */}
                  <div className="flex items-baseline">
                    <span className="nums text-5xl xl:text-6xl font-extrabold leading-none tracking-tight text-themed">
                      {vidsForPrice(monthly)}
                    </span>
                    <span className="ml-2 text-heading-3 text-themed">
                      UGC videos
                      <span className="text-body-sm font-normal text-themed-dim">
                        {" "}
                        /mo
                      </span>
                    </span>
                  </div>
                  <p className="mt-2 text-body-sm text-themed-dim">
                    <span className="nums">${formatPrice(monthly)}</span>/mo — the
                    price of <span className="nums">{vidsForPrice(monthly)}</span>{" "}
                    UGC videos at <span className="nums">${UGC_VIDEO_RATE}</span>{" "}
                    each
                  </p>
                  {interval === "yearly" ? (
                    <p className="mt-1 text-body-sm text-[var(--color-success)]">
                      <span className="nums">
                        ${c.price.yearlyTotal.toLocaleString("en-US")}
                      </span>
                      /year billed annually
                    </p>
                  ) : (
                    <p className="mt-1 text-body-sm text-themed-dim">
                      Billed monthly. Cancel anytime.
                    </p>
                  )}

                  {/* Earnings — same potential-income badge as landing */}
                  <PlanEarningsBadge plan={c.key} className="mt-3" />

                  {/* Highlight features (full comparison in the table below) */}
                  <ul className="mt-8 mb-8 flex flex-col gap-3 text-body-sm text-themed-muted">
                    {CARD_HIGHLIGHTS[c.key].map((item) => (
                      <li key={item} className="flex items-center gap-2.5">
                        <Check
                          className="w-4 h-4 shrink-0 text-[var(--color-success)]"
                          aria-hidden="true"
                        />
                        {item}
                      </li>
                    ))}
                  </ul>

                  {/* CTA button — Klein fill only on the recommended card, so
                      the view has exactly one primary. */}
                  <button
                    onClick={c.onClick}
                    disabled={action !== null}
                    className={`mt-auto flex w-full items-center justify-center gap-2 py-3.5 text-body-sm font-semibold transition-colors duration-state ease-state disabled:opacity-60 ${
                      c.highlighted
                        ? "bg-[var(--accent-fill)] text-[var(--accent-fill-label)] hover:bg-[var(--color-primary-hover)]"
                        : "border border-[var(--border-strong)] text-themed hover:border-[var(--color-primary)] hover:text-[var(--color-primary)]"
                    }`}
                  >
                    {action === c.key ? (
                      <>
                        <RippleLoader
                          variant="inline"
                          hideLabel
                          color="current"
                          label="Redirecting to checkout"
                          size={14}
                        />
                        Redirecting...
                      </>
                    ) : (
                      <>
                        <Icon className="w-4 h-4" aria-hidden="true" />
                        {c.cta}
                      </>
                    )}
                  </button>
                </div>
              </motion.div>
            );
          })}

        </div>

        {/* ── Decline ─────────────────────────────────────────────────
            The exit for "I don't want a paid plan". Deliberately a text
            link, not a fourth card: a card is a sales surface, and FREE is
            no longer sold (owner, 2026-07-31). It must still EXIST, though —
            TrialGate blocks the whole app until a decision is recorded, so
            removing it would trap a non-paying user with no way out. */}
        <div className="text-center mb-8">
          <button
            onClick={chooseFree}
            disabled={action !== null}
            className="inline-flex items-center justify-center gap-2 text-body-sm text-themed-dim underline underline-offset-4 transition-colors duration-state ease-state hover:text-themed disabled:opacity-60"
          >
            {action === "free" ? (
              <>
                <RippleLoader
                  variant="inline"
                  hideLabel
                  color="current"
                  label="Saving your choice"
                  size={14}
                />
                Saving your choice...
              </>
            ) : (
              "No thanks — I don't want a plan right now"
            )}
          </button>
          <p className="mt-2 text-body-sm text-themed-dim">
            Your account stays, but scheduling and posting are paused until you
            pick a plan.
          </p>
        </div>

        {/* ── Feature comparison table ────────────────────────────── */}
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: "easeOut", delay: 0.25 }}
        >
          <Table
            columns={featureColumns}
            rows={PLAN_FEATURES}
            rowKey={(row) => row.name}
            className="min-w-[560px]"
          />
        </motion.div>

        <p className="mt-6 text-center text-body-sm text-themed-dim">
          You can upgrade or downgrade anytime from Settings.
        </p>
      </div>
    </div>
  );
}
