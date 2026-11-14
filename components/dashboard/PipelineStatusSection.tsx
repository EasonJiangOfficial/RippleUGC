"use client";

/**
 * "Videos by status" (owner 2026-11-14): every planner video by its creative
 * phase, filterable by UGC deal. Reads GET /api/dashboard/pipeline.
 *
 * Phase words, order and colours come from the planner's own sources
 * (`PHASE_PILL_STYLES`, `PHASE_BAR_FILL`, `PIPELINE_PHASES` = `PHASE_ORDER`),
 * so this card and the planner never disagree on what a status looks like.
 *
 * One home per figure: the total sits in the subtitle, each phase count on its
 * pill, each deal's total on its row. The list heading names the phase only.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ImageOff, ListVideo } from "lucide-react";
import { ChartCard, ChartEmpty, SegmentedGroup } from "@/app/community/dashboard/charts/chart-kit";
import { CardError } from "@/app/brand/dashboard/card-chrome";
import { CampaignFilterSelect } from "@/components/dashboard/RangeControls";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import { PHASE_BAR_FILL, PHASE_PILL_STYLES } from "@/components/posts/phase-pill-styles";
import {
  PIPELINE_NO_DEAL_ID,
  PIPELINE_PHASES,
  PIPELINE_VIDEOS_PER_PHASE,
  type CreatorPipelineResponse,
  type PipelineCampaignRow,
  type PipelineCounts,
  type PipelinePhase,
  type PipelineVideo,
} from "@/lib/dashboard/pipeline-types";

const DEAL_ROWS = 8;
const VIDEO_ROWS = 10;

type DealSort = "count" | "name";
const SORT_OPTIONS = [
  { value: "count", label: "Most videos" },
  { value: "name", label: "A–Z" },
] as const;

export interface PipelineStatusSectionProps {
  /** The dashboard's deal list (`campaignOptions` in app/dashboard/page.tsx). */
  campaignOptions: ReadonlyArray<{ id: string; name: string }>;
}

/** Scheduled day in the viewer's zone (the creator's zone is captured from this browser). */
function formatDay(iso: string): string {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** One bar, one segment per non-empty phase, widths by count. */
function PhaseBar({
  counts,
  className,
  label,
}: {
  counts: PipelineCounts;
  className: string;
  label: string;
}) {
  return (
    <div
      role="img"
      aria-label={label}
      className={`flex w-full gap-px overflow-hidden bg-[var(--surface-secondary)] ${className}`}
    >
      {PIPELINE_PHASES.filter((p) => counts[p] > 0).map((p) => (
        <span
          key={p}
          data-phase={p}
          title={`${PHASE_PILL_STYLES[p].label}: ${counts[p]}`}
          className="h-full min-w-[3px]"
          style={{ flexGrow: counts[p], flexBasis: 0, background: PHASE_BAR_FILL[p] }}
        />
      ))}
    </div>
  );
}

function isCounts(value: unknown): value is PipelineCounts {
  return typeof value === "object" && value !== null &&
    PIPELINE_PHASES.every((p) => Number.isFinite((value as Record<string, unknown>)[p]));
}

/** Every figure the card reads, checked; anything else is the error state. */
function isPipelinePayload(value: unknown): value is CreatorPipelineResponse {
  const body = value as Partial<CreatorPipelineResponse> | null;
  return !!body &&
    isCounts(body.counts) &&
    Number.isFinite(body.total) &&
    Array.isArray(body.campaigns) &&
    body.campaigns.every((row) => isCounts(row?.counts) && Number.isFinite(row.total)) &&
    Array.isArray(body.videos) &&
    Array.isArray(body.truncatedPhases);
}

function barLabel(name: string, counts: PipelineCounts): string {
  const parts = PIPELINE_PHASES.filter((p) => counts[p] > 0).map(
    (p) => `${PHASE_PILL_STYLES[p].label} ${counts[p]}`,
  );
  return `${name}: ${parts.join(", ") || "no videos"}`;
}

export function PipelineStatusSection({ campaignOptions }: PipelineStatusSectionProps) {
  const [campaignId, setCampaignId] = useState("");
  const [data, setData] = useState<CreatorPipelineResponse | null>(null);
  // The deal list outlives a deal change (the picker must keep naming the
  // picked deal while it loads); the figures in `data` do not.
  const [knownDeals, setKnownDeals] = useState<PipelineCampaignRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [phase, setPhase] = useState<PipelinePhase | null>(null);
  const [sort, setSort] = useState<DealSort>("count");
  const [allDeals, setAllDeals] = useState(false);
  const [allVideos, setAllVideos] = useState(false);
  const reqRef = useRef(0);

  const load = useCallback(async (id: string) => {
    const reqId = ++reqRef.current;
    setLoading(true);
    setError(false);
    try {
      const qs = id ? `?campaignId=${encodeURIComponent(id)}` : "";
      const res = await fetch(`/api/dashboard/pipeline${qs}`);
      if (!res.ok) throw new Error(String(res.status));
      const next: unknown = await res.json();
      // A malformed body is an error state, never a crash of the whole page.
      if (!isPipelinePayload(next)) throw new Error("bad payload");
      if (reqId !== reqRef.current) return;
      setData(next);
      setKnownDeals(next.campaigns);
    } catch {
      if (reqId === reqRef.current) setError(true);
    } finally {
      if (reqId === reqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // A new deal never shows the old deal's figures: skeleton, then its own.
    setData(null);
    void load(campaignId);
    setAllVideos(false);
  }, [campaignId, load]);

  // A deal the pipeline knows but the dashboard payload does not (no posts in
  // range) must still name itself in the picker after a row click.
  const options = useMemo(() => {
    const byId = new Map(campaignOptions.map((o) => [o.id, o]));
    for (const row of knownDeals) {
      if (row.campaignId && !byId.has(row.campaignId)) {
        byId.set(row.campaignId, { id: row.campaignId, name: row.campaignName });
      }
    }
    const sorted = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
    const hasNoDeal = campaignId === PIPELINE_NO_DEAL_ID ||
      knownDeals.some((row) => row.campaignId === null);
    return hasNoDeal ? [...sorted, { id: PIPELINE_NO_DEAL_ID, name: "No deal" }] : sorted;
  }, [campaignOptions, knownDeals, campaignId]);

  // The picked status, or the first phase with videos when it has none.
  const counts = data?.counts;
  const activePhase: PipelinePhase | null =
    counts && phase && counts[phase] > 0
      ? phase
      : (counts && PIPELINE_PHASES.find((p) => counts[p] > 0)) || null;

  const deals = useMemo(() => {
    const rows = [...(data?.campaigns ?? [])];
    if (sort === "name") rows.sort((a, b) => a.campaignName.localeCompare(b.campaignName));
    return rows;
  }, [data?.campaigns, sort]);
  const maxDealTotal = deals.reduce((m, r) => Math.max(m, r.total), 0) || 1;

  const videos: PipelineVideo[] = useMemo(
    () => (data?.videos ?? []).filter((v) => v.phase === activePhase),
    [data?.videos, activePhase],
  );

  const action = (
    <CampaignFilterSelect
      options={options}
      value={campaignId}
      onChange={setCampaignId}
      ariaLabel="Videos by status UGC deal filter"
    />
  );

  let body: React.ReactNode;
  if (error && !data) {
    body = <CardError message="Couldn't load your videos." onRetry={() => void load(campaignId)} />;
  } else if (!data) {
    body = (
      // The loaded layout's shapes: bar, pills, four deal rows, five videos.
      <div aria-busy="true" aria-label="Loading videos by status" className="space-y-5">
        <div>
          <div className="skeleton-shimmer h-3 w-full" />
          <div className="mt-3 flex flex-wrap gap-2">
            {PIPELINE_PHASES.map((p) => (
              <div key={p} className="skeleton-shimmer h-5 w-20" />
            ))}
          </div>
        </div>
        <div className="space-y-4 pt-8">
          {[100, 85, 40, 25].map((w) => (
            <div key={w} className="space-y-2">
              <div className="skeleton-shimmer h-4 w-48 max-w-[60%]" />
              <div className="skeleton-shimmer h-1.5" style={{ width: `${w}%` }} />
            </div>
          ))}
        </div>
        <div className="space-y-3 pt-4">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="flex items-center gap-2.5">
              <div className="skeleton-shimmer h-12 w-9 shrink-0" />
              <div className="flex-1 space-y-1.5">
                <div className="skeleton-shimmer h-4 w-2/3" />
                <div className="skeleton-shimmer h-3 w-1/3" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  } else if (data.total === 0) {
    body = (
      <ChartEmpty
        icon={ListVideo}
        message={
          campaignId
            ? "No videos in this UGC deal yet."
            : "Videos land here once your planner has some."
        }
        hint={
          campaignId
            ? "Add a row for this deal in the planner, or pick another deal."
            : "Each planner row shows here under its status."
        }
      />
    );
  } else {
    const shownDeals = allDeals ? deals : deals.slice(0, DEAL_ROWS);
    const shownVideos = allVideos ? videos : videos.slice(0, VIDEO_ROWS);
    body = (
      <div
        className={`space-y-5 transition-opacity duration-state ease-state ${loading ? "opacity-60" : ""}`}
      >
        {error && (
          <CardError message="Couldn't refresh." onRetry={() => void load(campaignId)} />
        )}
        {/* 1. Status summary: the bar, then the pills that drive the list. */}
        <div>
          <PhaseBar counts={data.counts} className="h-3" label={barLabel("All videos", data.counts)} />
          <div role="group" aria-label="Status" className="mt-3 flex flex-wrap gap-2">
            {PIPELINE_PHASES.map((p) => {
              const n = data.counts[p];
              const active = p === activePhase;
              return (
                <button
                  key={p}
                  type="button"
                  data-testid={`pipeline-pill-${p}`}
                  aria-pressed={active}
                  disabled={n === 0}
                  onClick={() => {
                    setPhase(p);
                    setAllVideos(false);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-sm px-2 py-0.5 text-micro ring-offset-2 ring-offset-[var(--surface)] transition-[box-shadow,opacity] duration-state ease-state focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:cursor-default disabled:opacity-50 ${PHASE_PILL_STYLES[p].className} ${
                    active ? "ring-2 ring-current" : ""
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="h-[7px] w-[7px] shrink-0"
                    style={{ background: PHASE_BAR_FILL[p] }}
                  />
                  {PHASE_PILL_STYLES[p].label}
                  <span className="nums font-semibold">{n}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. Per deal, only across all deals. */}
        {!campaignId && deals.length > 0 && (
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-label text-themed-dim">By UGC deal</h4>
              <SegmentedGroup
                label="Sort deals"
                value={sort}
                onChange={setSort}
                options={SORT_OPTIONS}
              />
            </div>
            <ul className="-mx-2 space-y-0.5">
              {shownDeals.map((row) => (
                <DealRow
                  key={row.campaignId ?? "none"}
                  row={row}
                  widthPct={Math.max(2, (row.total / maxDealTotal) * 100)}
                  onPick={() => setCampaignId(row.campaignId ?? PIPELINE_NO_DEAL_ID)}
                />
              ))}
            </ul>
            {deals.length > DEAL_ROWS && (
              <button
                type="button"
                onClick={() => setAllDeals((v) => !v)}
                className="mt-2 text-label text-[var(--link)] hover:underline"
              >
                {allDeals ? "Show fewer" : `Show all ${deals.length} deals`}
              </button>
            )}
          </div>
        )}

        {/* 3. The videos in the picked status. */}
        {activePhase && (
          <div>
            <h4 className="mb-1 flex items-center gap-1.5 text-label text-themed-dim">
              <span
                aria-hidden="true"
                className="h-[7px] w-[7px] shrink-0"
                style={{ background: PHASE_BAR_FILL[activePhase] }}
              />
              {PHASE_PILL_STYLES[activePhase].label}
            </h4>
            {videos.length === 0 ? (
              <p className="py-2 text-body-sm text-themed-muted">
                None of the newest videos are in this status.
              </p>
            ) : (
              <ul data-testid="pipeline-video-list" className="-mx-2">
                {shownVideos.map((v) => (
                  <VideoRow key={v.id} video={v} />
                ))}
              </ul>
            )}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              {videos.length > VIDEO_ROWS ? (
                <button
                  type="button"
                  onClick={() => setAllVideos((v) => !v)}
                  className="text-label text-[var(--link)] hover:underline"
                >
                  {allVideos ? "Show fewer" : `Show all (${videos.length})`}
                </button>
              ) : (
                <span />
              )}
              {data.truncatedPhases.includes(activePhase) && (
                <span className="text-label text-themed-dim">
                  Showing the newest {PIPELINE_VIDEOS_PER_PHASE} of {data.counts[activePhase]}.
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <ChartCard
      title="Videos by status"
      subtitle={
        data && data.total > 0
          ? `Your planner videos by status · ${data.total} total`
          : "Your planner videos by status"
      }
      icon={ListVideo}
      height="auto"
      action={action}
    >
      {body}
    </ChartCard>
  );
}

function DealRow({
  row,
  widthPct,
  onPick,
}: {
  row: PipelineCampaignRow;
  widthPct: number;
  onPick: () => void;
}) {
  const inner = (
    <>
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="min-w-0 flex-1 truncate text-left text-themed-muted">
          {row.campaignName}
        </span>
        <span className="nums shrink-0 font-semibold text-themed">{row.total}</span>
      </div>
      <div className="mt-1.5" style={{ width: `${widthPct}%` }}>
        <PhaseBar counts={row.counts} className="h-1.5" label={barLabel(row.campaignName, row.counts)} />
      </div>
    </>
  );
  return (
    <li>
      <button
        type="button"
        data-testid="pipeline-deal-row"
        onClick={onPick}
        title={`Show only ${row.campaignName}`}
        className="block w-full px-2 py-1.5 transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        {inner}
      </button>
    </li>
  );
}

function VideoRow({ video }: { video: PipelineVideo }) {
  return (
    <li className="border-b border-[var(--hairline)] last:border-b-0">
      <Link
        href={`/posts/${video.id}`}
        className="flex items-center gap-2.5 px-2 py-1.5 transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        <div className="relative h-12 w-9 shrink-0 overflow-hidden border border-[var(--hairline)] surface-secondary">
          <PostThumbnail
            src={video.thumbnailUrl}
            alt={video.title}
            imgClassName="h-full w-full object-cover"
            fallback={
              <div className="flex h-full w-full items-center justify-center">
                <ImageOff className="h-4 w-4 text-themed-muted" />
              </div>
            }
          />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-body-sm text-themed">{video.title}</p>
          <p className="mt-0.5 truncate text-label text-themed-muted">{video.campaignName}</p>
        </div>
        <span className="nums shrink-0 text-label text-themed-muted">
          {formatDay(video.scheduledAt)}
        </span>
      </Link>
    </li>
  );
}
