"use client";

import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { Layers } from "lucide-react";
import { SectionHeader } from "./SectionHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { SkeletonGrid } from "./SkeletonGrid";
import { ErrorRetry } from "./ErrorRetry";
import {
  TrendingFormatCard,
  type TrendingFormatCardData,
  type FormatTrendSignal,
} from "./TrendingFormatCard";
import {
  VideoPreviewSlideout,
  type VideoPreviewItem,
} from "./VideoPreviewSlideout";

interface TrendingFormatsSectionProps {
  /** Currently-selected niche id, or null for "All" — owned by the page. */
  selectedNiche: string | null;
  /** Human-readable name of the selected niche, for empty-state copy. */
  selectedNicheName: string | null;
  /** id → name lookup for labelling niche tags inside each card. */
  nicheNames: Record<string, string>;
  /**
   * The page's UGC deal filter, or null. Formats have no deal link, so a deal
   * shows its niche's formats (the server resolves it); no niche, no formats.
   */
  selectedDeal?: string | null;
  /** Name of the selected UGC deal, for empty-state copy. */
  selectedDealName?: string | null;
}

interface FormatRanking {
  format: string;
  videoCount: number;
  meanTrendScore: number;
  topVideoDirection: "rising" | "played-out" | "steady";
}

/** Recency window for the display filter. */
type FormatWindow = "all" | "month" | "week";

const WINDOW_DAYS: Record<Exclude<FormatWindow, "all">, number> = {
  week: 7,
  month: 30,
};

const WINDOW_OPTIONS: ReadonlyArray<{ value: FormatWindow; label: string }> = [
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "all", label: "All" },
];

/**
 * Fixed page size — the "load limit" for this section (owner 2026-07-21: "a
 * load limit of like five formats and then add pages"; narrowed 2026-08-20:
 * "make the load limit of this on the inspo page 4").
 *
 * THIS is the section's real limit, not a render-layer slice, and it belongs
 * here rather than on the query. The formats API returns the full published
 * list in one shot (no limit/offset — lib/inspiration/trending-formats.ts
 * filters in-memory after the query, so a DB `take` could not honour a count
 * anyway), and Prev/Next pages through that already-fetched list with no extra
 * round trip. Capping the fetch at 4 would not save a request; it would delete
 * pages 2..N and take the pager with them.
 */
const PAGE_SIZE = 4;

/**
 * A published format as this section consumes it: the card's own data plus the
 * format-level recency stamp the API adds (`trendingSince`, resolved server-
 * side as `lastTrendingAt ?? discoveredAt ?? createdAt` — see
 * lib/inspiration/trending-formats.ts). Declared here rather than widening
 * TrendingFormatCardData because the card itself does not render it; only this
 * section's Week/Month filter reads it.
 *
 * Optional so the section still renders against a payload from an older
 * deployment (or a fixture) that predates the field.
 */
type SectionFormat = TrendingFormatCardData & {
  trendingSince?: string | null;
};

/**
 * A format passes the window filter when it was CONFIRMED TRENDING within the
 * last N days — or, failing that, when it still carries an example video
 * posted inside the window. "all" disables the filter.
 *
 * The format-level stamp is the primary signal and the secondary clause is the
 * fallback, which is a deliberate reversal of the original ordering. This used
 * to test example-video post dates ONLY, and that measured the wrong thing:
 * the tab promises "formats trending this week", but exemplars are chosen for
 * how well they illustrate a format, not for how fresh they are. The two
 * diverge for curated and auto-discovered formats alike — production on
 * 2026-07-26 had zero example videos posted in the previous 7 days across all
 * 35 published formats, while the discovery worker had published a brand-new
 * format the day before. "Week" rendered empty and technically honest while
 * discovery was demonstrably working.
 *
 * The example-video clause is kept because it is genuinely additive: a format
 * whose stamp has gone cold but which just picked up a fresh viral exemplar is
 * still trending in the sense a reader cares about. A format that satisfies
 * neither is correctly excluded — the empty state stays real, never padded.
 */
function formatInWindow(format: SectionFormat, window: FormatWindow): boolean {
  if (window === "all") return true;
  const cutoff = Date.now() - WINDOW_DAYS[window] * 24 * 60 * 60 * 1000;

  const trendingAt = format.trendingSince
    ? Date.parse(format.trendingSince)
    : NaN;
  if (Number.isFinite(trendingAt) && trendingAt >= cutoff) return true;

  return format.exampleVideos.some((v) => {
    if (!v.postedAt) return false;
    const t = Date.parse(v.postedAt);
    return Number.isFinite(t) && t >= cutoff;
  });
}

/**
 * "Trending Formats" section — admin-authored content formats and hooks.
 * Niche filtering is driven by the shared niche bar on the page.
 */
export function TrendingFormatsSection({
  selectedNiche,
  selectedNicheName,
  nicheNames,
  selectedDeal = null,
  selectedDealName = null,
}: TrendingFormatsSectionProps) {
  const [formats, setFormats] = useState<SectionFormat[]>([]);
  const [rankings, setRankings] = useState<FormatRanking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [recencyWindow, setRecencyWindow] = useState<FormatWindow>("all");
  // 0-based PAGE index (not an offset — the whole list is already in memory).
  const [pageIndex, setPageIndex] = useState(0);
  // Example-video tile click → the on-RippleUGC video preview slide-out.
  // Null = closed.
  const [activeVideo, setActiveVideo] = useState<VideoPreviewItem | null>(null);

  const visibleFormats = useMemo(
    () => formats.filter((f) => formatInWindow(f, recencyWindow)),
    [formats, recencyWindow],
  );

  // Back to page 1 whenever the underlying list (a fetch, e.g. a niche
  // change) or the recency-window filter changes — a stale page index would
  // otherwise either show a mismatched slice or fall past the new last page.
  //
  // Deliberately NOT a `useEffect(() => setPageIndex(0), [formats,
  // recencyWindow])`: an effect resets pageIndex in a SEPARATE commit, one
  // render tick after the new list/filter lands. For that one intervening
  // commit the DOM renders the NEW list sliced at the STALE page index — e.g.
  // switching from a 12-item niche on page 2 to an 8-item niche briefly
  // renders items 6-8 instead of 1-5. Harmless in a live browser (one dropped
  // frame), but it is a genuine extra effect-scheduling round trip, and under
  // CI's full-suite CPU contention that round trip is what stretched
  // real-clock findBy*/waitFor calls past their timeout (see the test
  // file's header comment for the repro). Resetting here — during render,
  // following React's
  // documented "adjust state when a prop changes" pattern — lands the reset
  // in the SAME commit as the triggering change: no stale-page flash, no
  // extra effect round trip for anything to race.
  const [pageResetFor, setPageResetFor] = useState({
    formats,
    window: recencyWindow,
  });
  if (
    pageResetFor.formats !== formats ||
    pageResetFor.window !== recencyWindow
  ) {
    setPageResetFor({ formats, window: recencyWindow });
    setPageIndex(0);
  }

  const pageCount = Math.max(1, Math.ceil(visibleFormats.length / PAGE_SIZE));
  // Clamped defensively — the reset above already keeps this in range, but a
  // shrinking list mid-render (e.g. a fast double-click) must never index
  // past the end.
  const clampedPageIndex = Math.min(pageIndex, pageCount - 1);
  const pageStart = clampedPageIndex * PAGE_SIZE;
  const pageFormats = visibleFormats.slice(pageStart, pageStart + PAGE_SIZE);
  const hasPrev = clampedPageIndex > 0;
  const hasNext = pageStart + PAGE_SIZE < visibleFormats.length;
  const pagerLabel =
    visibleFormats.length > 0
      ? `${pageStart + 1}–${Math.min(pageStart + PAGE_SIZE, visibleFormats.length)} of ${visibleFormats.length}`
      : "";

  // Case-insensitive lookup: format name → live trend signal from the corpus.
  const signalByName = useMemo(() => {
    const map = new Map<string, FormatTrendSignal>();
    for (const r of rankings) {
      map.set(r.format.toLowerCase(), {
        trendScore: r.meanTrendScore,
        videoCount: r.videoCount,
        direction: r.topVideoDirection,
      });
    }
    return map;
  }, [rankings]);

  // One sequence number per load(): the formats call and its rankings call
  // share it, so switching deal or niche quickly can never let an older
  // answer (or the rankings chained behind it) land last.
  const loadSeq = useRef(0);

  /**
   * Resolves to the niche the listing used (the deal's, when one is set), or
   * undefined when a newer load superseded this one.
   */
  const fetchFormats = useCallback(
    async (
      seq: number,
      nicheId: string | null,
      dealId: string | null = null,
    ): Promise<string | null | undefined> => {
      setLoading(true);
      setError(null);
      try {
        // The deal overrides the niche (lib/inspiration/deal-scope.ts).
        const qs = dealId
          ? `?campaignId=${encodeURIComponent(dealId)}`
          : nicheId
            ? `?nicheId=${encodeURIComponent(nicheId)}`
            : "";
        const res = await fetch(`/api/inspiration/trending-formats${qs}`);
        if (!res.ok) throw new Error("Failed to load trending formats");
        const data = await res.json();
        if (seq !== loadSeq.current) return undefined;
        setFormats(data.formats ?? []);
        return dealId ? (data.nicheId ?? null) : nicheId;
      } catch (err) {
        if (seq !== loadSeq.current) return undefined;
        setError(err instanceof Error ? err.message : "Failed to load formats");
        return null;
      } finally {
        if (seq === loadSeq.current) setLoading(false);
      }
    },
    [],
  );

  // Live format rankings need a niche — only fetched when one is selected.
  const fetchRankings = useCallback(
    async (seq: number, nicheId: string | null) => {
      if (!nicheId) {
        setRankings([]);
        return;
      }
      try {
        const res = await fetch(
          `/api/inspiration/format-rankings?nicheId=${encodeURIComponent(nicheId)}`,
        );
        if (!res.ok) {
          if (seq === loadSeq.current) setRankings([]);
          return;
        }
        const data = await res.json();
        if (seq !== loadSeq.current) return;
        setRankings(data.rankings ?? []);
      } catch {
        // Live signal is optional — fail silently.
        if (seq === loadSeq.current) setRankings([]);
      }
    },
    [],
  );

  // Without a deal the two requests run side by side, as before. With one,
  // the rankings wait for the niche the server resolved for that deal, and
  // the previous niche's rankings are dropped meanwhile.
  const load = useCallback(
    (nicheId: string | null, dealId: string | null) => {
      const seq = ++loadSeq.current;
      if (!dealId) {
        void fetchFormats(seq, nicheId);
        void fetchRankings(seq, nicheId);
        return;
      }
      setRankings([]);
      void fetchFormats(seq, nicheId, dealId).then((dealNicheId) => {
        if (dealNicheId === undefined || seq !== loadSeq.current) return;
        return fetchRankings(seq, dealNicheId);
      });
    },
    [fetchFormats, fetchRankings],
  );

  useEffect(() => {
    load(selectedNiche, selectedDeal);
  }, [load, selectedNiche, selectedDeal]);

  return (
    <section className="space-y-5" aria-labelledby="trending-formats-heading">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        {/* Owner, 2026-08 ("remove mini text"): no eyebrow.
            ⛔ AND NO `description` since 2026-08-31 — screenshotted, captioned
            *"same with this"*. The heading carries it; the recency tabs sit
            beside it and the format cards / <EmptyState> below always fill the
            block. Do not put one back. */}
        <SectionHeader
          icon={Layers}
          accent="violet"
          title={
            <>
              Trending <em>formats</em>
            </>
          }
        />
        {/* Recency window filter — filters formats by how recently each was
            confirmed trending (see formatInWindow), with a fresh example video
            as a secondary way in. */}
        <div
          role="tablist"
          aria-label="Filter formats by recency"
          className="flex items-center gap-1 rounded-lg bg-[var(--surface-secondary)] p-1 shrink-0"
        >
          {WINDOW_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="tab"
              aria-selected={recencyWindow === opt.value}
              onClick={() => setRecencyWindow(opt.value)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                recencyWindow === opt.value
                  ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <SkeletonGrid
          count={4}
          shape="card"
          gridClassName="grid grid-cols-1 lg:grid-cols-2 gap-4"
        />
      ) : error ? (
        <ErrorRetry
          message={error}
          onRetry={() => load(selectedNiche, selectedDeal)}
        />
      ) : formats.length === 0 ? (
        <EmptyState
          icon={Layers}
          title={
            selectedDeal
              ? `No format playbook for ${selectedDealName ?? "this UGC deal"} yet`
              : selectedNicheName
                ? `No format playbook for ${selectedNicheName} yet`
                : "No formats published yet"
          }
          // Under a deal the title alone names it: the niche copy would
          // misdescribe a deal's list.
          description={
            selectedDeal
              ? undefined
              : "Format breakdowns are written niche by niche. As trends are analysed, proven playbooks land here."
          }
        />
      ) : visibleFormats.length === 0 ? (
        <EmptyState
          icon={Layers}
          title={`No formats trending this ${recencyWindow === "week" ? "week" : "month"}`}
          description="Nothing has been confirmed trending in this window yet. Switch to “All” to see the full playbook."
        />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {pageFormats.map((format) => (
              <TrendingFormatCard
                key={format.id}
                format={format}
                nicheNames={nicheNames}
                trendSignal={signalByName.get(format.name.toLowerCase())}
                onOpenVideo={setActiveVideo}
              />
            ))}
          </div>
          {/* Prev/Next PAGE pagination over the already-fetched list — fixed
              4-per-page with a 1-based "X–Y of N" indicator, hidden when
              everything fits on one page. */}
          {pageCount > 1 && (
            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => setPageIndex((i) => Math.max(0, i - 1))}
                disabled={!hasPrev}
                className="rounded-lg surface-secondary px-3 py-1.5 text-xs font-medium text-themed transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-60"
              >
                Prev
              </button>
              <span
                aria-label="Trending formats page"
                className="inline-flex items-center gap-1.5 text-xs tabular-nums text-themed-dim"
              >
                {pagerLabel}
              </span>
              <button
                type="button"
                onClick={() => setPageIndex((i) => i + 1)}
                disabled={!hasNext}
                className="rounded-lg surface-secondary px-3 py-1.5 text-xs font-medium text-themed transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-60"
              >
                Next
              </button>
            </div>
          )}
        </>
      )}

      {/* Example-video tile click → on-RippleUGC video preview slide-out.
          Portalled to document.body by SlideoutPanel, so placement here is
          purely logical. */}
      <VideoPreviewSlideout
        item={activeVideo}
        onClose={() => setActiveVideo(null)}
      />
    </section>
  );
}
