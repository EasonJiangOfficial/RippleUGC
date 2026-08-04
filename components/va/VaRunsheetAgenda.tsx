"use client";

/**
 * VaRunsheetAgenda — the day-grid view of /va/today (ultra-workflow-v2.md §4a):
 * the SAME warmup tasks as the List, rendered as [T−10, T+5] blocks on a single
 * vertical time axis, colored per creator, lunch shaded. Tapping a block jumps
 * to that post's row in the List (anchor #task-{postId}). Lightweight — no
 * calendar dependency, just proportional positioning.
 *
 * V2.1: flat frame, radius 0, no shadow; the axis is hairline rules with mono
 * tabular hour labels. The blocks keep their per-campaign fill (author-chosen —
 * see the note at the block below).
 */
import type { RunsheetRow, VaRunsheet } from "@/lib/va/runsheet";

const PX_PER_MIN = 1.4;
const AXIS_STEP_MIN = 60;

interface Block {
  postId: string;
  topMin: number;
  heightMin: number;
  color: string;
  label: string;
  timeLabel: string;
}

function fmtTime(iso: string, tz: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: tz,
  });
}

export function VaRunsheetAgenda({ runsheet }: { runsheet: VaRunsheet }) {
  const tz = runsheet.timezone;
  const rows = runsheet.rows;
  if (rows.length === 0) return null;

  // Span the day from the earliest window to the latest, in minutes from a base.
  const allMs = rows.flatMap((r) => [
    new Date(r.windowStart).getTime(),
    new Date(r.windowEnd).getTime(),
  ]);
  const lunchMs = runsheet.lunch.flatMap((l) => [
    new Date(l.start).getTime(),
    new Date(l.end).getTime(),
  ]);
  const minMs = Math.min(...allMs, ...(lunchMs.length ? lunchMs : allMs));
  const maxMs = Math.max(...allMs, ...(lunchMs.length ? lunchMs : allMs));
  const baseMin = Math.floor(minMs / 60_000);
  const spanMin = Math.ceil(maxMs / 60_000) - baseMin;

  // One block per post spanning its full [PRE.start, POST.end] window.
  const byPost = new Map<string, { start: number; end: number; row: RunsheetRow }>();
  for (const r of rows) {
    const s = new Date(r.windowStart).getTime();
    const e = new Date(r.windowEnd).getTime();
    const cur = byPost.get(r.postId);
    if (!cur) byPost.set(r.postId, { start: s, end: e, row: r });
    else byPost.set(r.postId, { start: Math.min(cur.start, s), end: Math.max(cur.end, e), row: r });
  }
  const blocks: Block[] = [...byPost.values()].map(({ start, end, row }) => ({
    postId: row.postId,
    topMin: Math.floor(start / 60_000) - baseMin,
    heightMin: Math.max(12, Math.ceil((end - start) / 60_000)),
    color: row.campaign.color,
    label: `${row.creator.name ?? "Creator"} · ${row.campaign.brandName ?? row.campaign.name}`,
    timeLabel: fmtTime(row.scheduledAt, tz),
  }));

  const axis: number[] = [];
  for (let m = 0; m <= spanMin; m += AXIS_STEP_MIN) axis.push(m);

  return (
    <div className="surface-card p-5">
      <div
        className="relative"
        style={{ height: `${spanMin * PX_PER_MIN}px`, minHeight: "200px" }}
      >
        {/* Hour gridlines */}
        {axis.map((m) => (
          <div
            key={`axis-${m}`}
            className="absolute left-0 right-0 flex items-center"
            style={{ top: `${m * PX_PER_MIN}px` }}
          >
            <span className="w-14 shrink-0 font-mono text-micro tabular-nums text-themed-muted">
              {new Date((baseMin + m) * 60_000).toLocaleTimeString("en-US", {
                hour: "numeric",
                timeZone: tz,
              })}
            </span>
            <span className="h-px flex-1 bg-[var(--hairline)]" />
          </div>
        ))}

        {/* Lunch shading */}
        {runsheet.lunch.map((l, i) => {
          const top = (Math.floor(new Date(l.start).getTime() / 60_000) - baseMin) * PX_PER_MIN;
          const h =
            Math.ceil(
              (new Date(l.end).getTime() - new Date(l.start).getTime()) / 60_000,
            ) * PX_PER_MIN;
          return (
            <div
              key={`lunch-${i}`}
              className="absolute left-14 right-0 bg-[var(--surface-secondary)] opacity-60"
              style={{ top: `${top}px`, height: `${h}px` }}
            />
          );
        })}

        {/* Post blocks. `backgroundColor` is the CAMPAIGN's author-chosen
            colour, so no fixed token can guarantee a contrast ratio against it;
            the white label is the pre-existing behaviour and is left alone.
            Making these legible for real needs a luminance-picked label colour
            (or a token-constrained campaign palette) — flagged, not guessed. */}
        {blocks.map((b) => (
          <a
            key={b.postId}
            href={`#task-${b.postId}`}
            className="absolute left-16 right-1 overflow-hidden px-2 py-1 font-mono text-micro text-white transition-opacity duration-state ease-state hover:opacity-90"
            style={{
              top: `${b.topMin * PX_PER_MIN}px`,
              height: `${b.heightMin * PX_PER_MIN}px`,
              backgroundColor: b.color,
            }}
          >
            <span className="font-semibold tabular-nums">{b.timeLabel}</span>{" "}
            <span className="opacity-90">{b.label}</span>
          </a>
        ))}
      </div>
    </div>
  );
}
