"use client";

/**
 * The Auto Poster's two SITUATIONAL empty states (§4, "Empty state").
 *
 * There is no generic "no posts yet" card, because a dead end is the one thing
 * an empty state must never be (Mobbin: include actions "where users can take
 * immediate action to resolve the empty state"). Which one you get depends on
 * why the planner is empty:
 *
 *   1. **Nothing connected yet** → the first-run checklist (§8.4). One card,
 *      one CTA at a time, morphing as steps complete. This is also where
 *      "Connect posting source" lives now that it is no longer a permanent
 *      header button.
 *   2. **Set up, but the queue is empty** → a trending-inspiration strip
 *      (§8.5 #3, Q18). "Turns a dead end into the product's best feature."
 *
 * The strip reads the SAME `/api/inspiration/trending` feed the Inspiration
 * page's Trending Now section uses, and it renders nothing at all when that
 * returns nothing — an empty strip would be a worse dead end than no strip.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Circle, Sparkles } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import { formatHandle } from "@/lib/platform-display";

// ─── First-run checklist ────────────────────────────────────────────────────

export interface FirstRunChecklistProps {
  readonly hasCampaign: boolean;
  readonly hasAccount: boolean;
  readonly onConnectAccounts: () => void;
  /** Switches the page to the New video tab. */
  readonly onStartVideo: () => void;
}

export function FirstRunChecklist({
  hasCampaign,
  hasAccount,
  onConnectAccounts,
  onStartVideo,
}: FirstRunChecklistProps) {
  const steps = [
    {
      label: "Set up a campaign",
      done: hasCampaign,
      action: (
        <Link href="/campaigns">
          <Button type="button" variant="primary" size="sm">
            Set up a campaign
          </Button>
        </Link>
      ),
    },
    {
      label: "Connect a TikTok or Instagram account",
      done: hasAccount,
      action: (
        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={onConnectAccounts}
        >
          Connect account
        </Button>
      ),
    },
    {
      label: "Add your first video — we post it on schedule",
      done: false,
      action: (
        <Button type="button" variant="primary" size="sm" onClick={onStartVideo}>
          Add your first video
        </Button>
      ),
    },
  ];

  // ONE CTA at a time: the first unfinished step owns the button.
  const activeIndex = steps.findIndex((s) => !s.done);

  return (
    <Card className="mx-auto max-w-xl p-6 text-center sm:p-8">
      <h2 className="text-base font-semibold text-themed">
        Let&apos;s get your first video posting automatically.
      </h2>
      <ol className="mt-5 space-y-3 text-left">
        {steps.map((step, i) => (
          <li key={step.label} className="flex items-start gap-3">
            {step.done ? (
              <Check
                className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-success)]"
                aria-hidden
              />
            ) : (
              <Circle
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  i === activeIndex ? "text-[var(--color-primary)]" : "text-themed-dim"
                }`}
                aria-hidden
              />
            )}
            <span
              className={`text-sm ${
                step.done
                  ? "text-themed-dim line-through"
                  : i === activeIndex
                    ? "font-medium text-themed"
                    : "text-themed-muted"
              }`}
            >
              {step.label}
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-6 flex justify-center">
        {activeIndex >= 0 ? steps[activeIndex].action : null}
      </div>
    </Card>
  );
}

// ─── Trending inspiration strip ─────────────────────────────────────────────

interface TrendingWire {
  readonly id: string;
  readonly caption?: string | null;
  readonly thumbnailUrl?: string | null;
  readonly creatorHandle?: string | null;
  readonly source?: string | null;
}

/** How many tiles the strip shows. Enough to feel alive, few enough to scan. */
const STRIP_SIZE = 4;

export function TrendingInspirationStrip() {
  const [items, setItems] = useState<ReadonlyArray<TrendingWire>>([]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/inspiration/trending?limit=${STRIP_SIZE}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: unknown) => {
        if (cancelled) return;
        const rows = Array.isArray(data)
          ? data
          : Array.isArray((data as { items?: unknown })?.items)
            ? (data as { items: unknown[] }).items
            : [];
        setItems(rows.slice(0, STRIP_SIZE) as TrendingWire[]);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Card className="p-6 text-center sm:p-8">
      <Sparkles
        className="mx-auto h-6 w-6 text-[var(--color-primary)]"
        aria-hidden
      />
      <h2 className="mt-3 text-base font-semibold text-themed">
        Nothing lined up yet
      </h2>
      <p className="mt-1 text-sm text-themed-muted">
        Need an idea? Here&apos;s what&apos;s moving right now.
      </p>

      {/* Width-capped ON PURPOSE. A 9:16 tile in a full-width 4-up grid is
          ~550px tall at 1440px, which turns a "need an idea?" nudge into the
          largest thing on the page — the opposite of a strip, and the opposite
          of what an empty state should weigh. Capping the GRID (not the page)
          keeps the tiles ~200px tall at every breakpoint. */}
      {items.length > 0 && (
        <div className="mx-auto mt-5 grid max-w-xl grid-cols-2 gap-3 sm:grid-cols-4">
          {items.map((item) => {
            // Routes through the SELF-HEALING proxy so an expired IG/TikTok CDN
            // URL is recovered rather than rendering a blank tile. Null when
            // there is nothing usable — then the tile just shows its frame.
            const thumb = selfHealingThumbUrl(
              item.id,
              item.source === "PUBLIC_CREATOR"
                ? "PUBLIC_CREATOR_VIDEO"
                : "TREND_VIDEO",
              item.thumbnailUrl,
            );
            return (
            <Link
              key={item.id}
              href="/inspiration"
              className="group block overflow-hidden rounded-xl border border-themed bg-black/5 transition-all hover:-translate-y-0.5 hover:shadow-md dark:bg-white/5"
            >
              <div className="aspect-[9/16] w-full overflow-hidden bg-black/10 dark:bg-white/10">
                {thumb && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={thumb}
                    alt=""
                    loading="lazy"
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                )}
              </div>
              <div className="truncate px-2 py-1.5 text-left text-[11px] text-themed-muted">
                {item.creatorHandle ? `${formatHandle(item.creatorHandle)}` : "Trending"}
              </div>
            </Link>
            );
          })}
        </div>
      )}

      <Link
        href="/inspiration"
        className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-[var(--color-primary)] hover:opacity-80"
      >
        Browse Inspiration
        <ArrowRight className="h-4 w-4" aria-hidden />
      </Link>
    </Card>
  );
}
