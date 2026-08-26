"use client";

/**
 * One creator-share donut card: icon + title, "Top 10 creators + others"
 * subtitle, the chart-kit Donut with a center total, then a SINGLE-COLUMN
 * dot legend (one full-width "Name … value" row per creator, last row
 * "Others") so names render untruncated; the card grows vertically with its
 * rows. Slices split BY CREATOR (unlike the Content band's platform donuts);
 * slice tooltips read "name · exact value · % share".
 *
 * Colors come from the caller's shared `colorById` map so the same creator
 * keeps the same hue on EVERY card in the band; the Others bucket is always
 * the muted {@link OTHERS_COLOR}.
 *
 * Client-safe: chart-kit primitives + the pure creator-share model only.
 */
import type { ComponentType } from "react";
import {
  ChartCard,
  ChartEmpty,
  Donut,
  fmtCompact,
} from "@/app/community/dashboard/charts/chart-kit";
import type { DonutSlice } from "@/app/community/dashboard/charts/chart-kit";
import {
  bucketTopCreators,
  OTHERS_COLOR,
  OTHERS_ID,
  type ShareEntry,
} from "./creator-share-model";

interface CreatorShareCardProps {
  title: string;
  icon: ComponentType<{ className?: string }>;
  /** CSS color for the icon chip tint — pass a `--chart-*` var. */
  accent: string;
  /** Every creator's value for THIS card's metric (bucketed internally). */
  entries: ShareEntry[];
  /** Shared creatorId → color map — keeps hues stable across cards. */
  colorById: ReadonlyMap<string, string>;
  /** Caption under the donut's center total (e.g. "total views"). */
  centerLabel: string;
  /** Empty-state message when no creator has a positive value. */
  emptyMessage: string;
  /**
   * The second line of the empty state: WHY this split has nothing to show.
   * Required, not optional — a bare "No views to split yet" is exactly the
   * unexplained blank that sent the owner hunting for a bug.
   */
  emptyHint: string;
  /** Legend + center formatter. Defaults to compact ("12.3K"). */
  valueFormatter?: (n: number) => string;
  /** Mount-animation stagger, forwarded to ChartCard. */
  delay?: number;
  cardKey?: string;
}

export function CreatorShareCard({
  title,
  icon,
  accent,
  entries,
  colorById,
  centerLabel,
  emptyMessage,
  emptyHint,
  valueFormatter = fmtCompact,
  delay = 0,
  cardKey,
}: CreatorShareCardProps) {
  const { slices, total } = bucketTopCreators(entries);

  const donutSlices: DonutSlice[] = slices.map((s) => ({
    id: s.id,
    label: s.label,
    value: s.value,
    color: s.id === OTHERS_ID ? OTHERS_COLOR : (colorById.get(s.id) ?? OTHERS_COLOR),
  }));

  return (
    <ChartCard
      title={title}
      subtitle="Top 10 creators + others"
      icon={icon}
      accent={accent}
      height="auto"
      delay={delay}
      cardKey={cardKey}
      // Fill the grid cell so every card in the band shares the row's
      // height (the section grid stretches rows to the tallest card).
      className="h-full"
    >
      {donutSlices.length === 0 ? (
        <ChartEmpty icon={icon} message={emptyMessage} hint={emptyHint} />
      ) : (
        <div className="space-y-4">
          <div className="h-[190px]">
            <Donut
              slices={donutSlices}
              centerValue={valueFormatter(total)}
              centerLabel={centerLabel}
              // Tooltip: exact value + % share (the legend shows compact).
              valueFormatter={(n) =>
                `${n.toLocaleString()} · ${
                  total > 0 ? Math.round((n / total) * 100) : 0
                }%`
              }
              hideLegend
            />
          </div>
          {/* Single-column legend: one FULL-WIDTH row per creator so names
              get the whole card width (the old two-column grid clipped
              typical names to "Alex L..."). Value right-aligned by the flex
              spread; the name's `truncate` is a last resort that only kicks
              in for very long names at this much larger width. py-1.5 keeps
              a consistent vertical rhythm, and the card (height="auto")
              simply grows taller with its rows. */}
          <ul className="flex flex-col">
            {donutSlices.map((s) => (
              <li
                key={s.id}
                className="flex min-w-0 items-center gap-2.5 border-b border-[var(--hairline)] py-1.5 text-body-sm last:border-b-0"
              >
                {/* `rounded-full` stays: this is a DOT, a shape, not an
                    edge-scale step. */}
                <span
                  aria-hidden
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: s.color }}
                />
                <span
                  className={`min-w-0 flex-1 truncate ${
                    s.id === OTHERS_ID ? "text-themed-muted" : "text-themed"
                  }`}
                >
                  {s.label}
                </span>
                <span className="nums shrink-0 pl-3 text-right font-mono text-mono-data font-semibold text-themed">
                  {valueFormatter(s.value)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </ChartCard>
  );
}
