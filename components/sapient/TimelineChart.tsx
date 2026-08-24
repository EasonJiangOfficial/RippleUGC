"use client";

/**
 * TimelineChart — per-second lens curves for a scan, with a lens toggle and
 * moment markers. Dark-themed (the Video Feedback page is dark). recharts.
 */
import { useState } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ReferenceDot,
  CartesianGrid,
} from "recharts";
import { LENSES, type Lens } from "@/lib/sapient/features";

const LENS_COLOR: Record<Lens, string> = {
  attention: "#34d399",
  purchase_intent: "#22c55e",
  manipulation: "#fb923c",
  emotion: "#f472b6",
  cognitive_effort: "#fbbf24",
  memory: "#60a5fa",
  surprise: "#a78bfa",
};
const LENS_LABEL: Record<Lens, string> = {
  attention: "Attention",
  purchase_intent: "Buy intent",
  manipulation: "Persuasion",
  emotion: "Emotion",
  cognitive_effort: "Effort",
  memory: "Memory",
  surprise: "Surprise",
};

interface TimelinePointLike {
  second?: number | null;
  scores?: Partial<Record<Lens, number | null>> | null;
}
interface MomentLike {
  second?: number | null;
  lens?: string | null;
  reason?: string | null;
}

interface TimelineChartProps {
  timeline: TimelinePointLike[];
  moments?: MomentLike[];
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export function TimelineChart({ timeline, moments = [] }: TimelineChartProps) {
  const [active, setActive] = useState<Lens[]>(["attention"]);

  const data = timeline.map((t, i) => {
    const row: Record<string, number> = { second: t.second ?? i };
    for (const l of LENSES) {
      const v = t.scores?.[l];
      if (typeof v === "number") row[l] = v;
    }
    return row;
  });

  const toggle = (l: Lens) =>
    setActive((prev) =>
      prev.includes(l) ? prev.filter((x) => x !== l) : [...prev, l],
    );

  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {LENSES.map((l) => {
          const on = active.includes(l);
          return (
            <button
              key={l}
              type="button"
              onClick={() => toggle(l)}
              className="rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors"
              style={{
                background: on ? `${LENS_COLOR[l]}22` : "rgba(255,255,255,0.04)",
                color: on ? LENS_COLOR[l] : "rgba(255,255,255,0.5)",
                border: `1px solid ${on ? `${LENS_COLOR[l]}55` : "rgba(255,255,255,0.08)"}`,
              }}
            >
              {LENS_LABEL[l]}
            </button>
          );
        })}
      </div>
      <div style={{ width: "100%", height: 240 }}>
        <ResponsiveContainer>
          <LineChart data={data} margin={{ top: 8, right: 12, bottom: 4, left: -16 }}>
            <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
            <XAxis
              dataKey="second"
              tickFormatter={fmt}
              tick={{ fill: "rgba(255,255,255,0.4)", fontSize: 10 }}
              stroke="rgba(255,255,255,0.1)"
            />
            <YAxis
              domain={[0, 100]}
              tick={{ fill: "rgba(255,255,255,0.4)", fontSize: 10 }}
              stroke="rgba(255,255,255,0.1)"
            />
            <Tooltip
              contentStyle={{
                background: "rgba(20,20,28,0.95)",
                border: "1px solid rgba(255,255,255,0.1)",
                borderRadius: "var(--radius-card)",
                fontSize: 12,
              }}
              labelFormatter={(s) => `at ${fmt(Number(s))}`}
            />
            {active.map((l) => (
              <Line
                key={l}
                type="monotone"
                dataKey={l}
                name={LENS_LABEL[l]}
                stroke={LENS_COLOR[l]}
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
            ))}
            {moments
              .filter((m) => typeof m.second === "number")
              .slice(0, 8)
              .map((m, i) => (
                <ReferenceDot
                  key={i}
                  x={m.second as number}
                  y={95}
                  r={3}
                  fill="#f472b6"
                  stroke="none"
                />
              ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
