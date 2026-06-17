"use client";

/**
 * BrainViz — a stylized "neural map" of the 7 Sapient networks. Each lens is a
 * node in a brain-like layout; its glow + size track that lens's activation at
 * the scrubbed second (or the whole-scan average). Pure SVG + framer-motion —
 * no 3D dependency, dark-mode native. A real rotatable 3D mesh (r3f) is a
 * future enhancement; this renders the same data beautifully and fast.
 */
import { motion } from "framer-motion";
import { LENSES, type Lens } from "@/lib/sapient/features";

const LENS_LABEL: Record<Lens, string> = {
  attention: "Attention",
  purchase_intent: "Buy intent",
  manipulation: "Persuasion",
  emotion: "Emotion",
  cognitive_effort: "Effort",
  memory: "Memory",
  surprise: "Surprise",
};

// Hand-placed on a 320×240 stage in a loose brain silhouette (x,y in viewBox).
const LENS_POS: Record<Lens, { x: number; y: number; hue: number }> = {
  attention: { x: 160, y: 60, hue: 168 }, // emerald (the headline network)
  surprise: { x: 96, y: 84, hue: 280 }, // violet
  emotion: { x: 224, y: 92, hue: 330 }, // pink
  memory: { x: 80, y: 150, hue: 200 }, // blue
  cognitive_effort: { x: 240, y: 158, hue: 40 }, // amber
  purchase_intent: { x: 128, y: 184, hue: 150 }, // green
  manipulation: { x: 200, y: 186, hue: 16 }, // orange-red
};

const EDGES: [Lens, Lens][] = [
  ["attention", "emotion"],
  ["attention", "surprise"],
  ["attention", "memory"],
  ["attention", "cognitive_effort"],
  ["emotion", "purchase_intent"],
  ["surprise", "memory"],
  ["purchase_intent", "manipulation"],
  ["cognitive_effort", "manipulation"],
];

interface BrainVizProps {
  /** Activation per lens, 0–100 (benchmark percentile or current-second). */
  activations: Partial<Record<Lens, number>>;
}

export function BrainViz({ activations }: BrainVizProps) {
  const val = (l: Lens) => {
    const v = activations[l];
    return typeof v === "number" && Number.isFinite(v)
      ? Math.max(0, Math.min(100, v))
      : 50;
  };

  return (
    <svg
      viewBox="0 0 320 240"
      className="w-full h-auto"
      role="img"
      aria-label="Brain-response network map"
    >
      <defs>
        <radialGradient id="brainHalo" cx="50%" cy="45%" r="60%">
          <stop offset="0%" stopColor="rgba(99,102,241,0.16)" />
          <stop offset="100%" stopColor="rgba(99,102,241,0)" />
        </radialGradient>
      </defs>

      {/* ambient brain halo */}
      <ellipse cx="160" cy="120" rx="150" ry="115" fill="url(#brainHalo)" />

      {/* edges */}
      {EDGES.map(([a, b], i) => {
        const pa = LENS_POS[a];
        const pb = LENS_POS[b];
        const strength = (val(a) + val(b)) / 200; // 0–1
        return (
          <motion.line
            key={i}
            x1={pa.x}
            y1={pa.y}
            x2={pb.x}
            y2={pb.y}
            stroke="white"
            strokeOpacity={0.06 + strength * 0.22}
            strokeWidth={0.5 + strength * 1.5}
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.8, delay: i * 0.05 }}
          />
        );
      })}

      {/* nodes */}
      {LENSES.map((lens, i) => {
        const p = LENS_POS[lens];
        const v = val(lens);
        const r = 7 + (v / 100) * 13;
        const color = `hsl(${p.hue} 85% 62%)`;
        return (
          <motion.g
            key={lens}
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.4, delay: 0.1 + i * 0.05 }}
          >
            {/* glow */}
            <motion.circle
              cx={p.x}
              cy={p.y}
              r={r + 8}
              fill={color}
              opacity={0.12 + (v / 100) * 0.22}
              animate={{ r: [r + 6, r + 11, r + 6] }}
              transition={{
                duration: 2.6 + i * 0.2,
                repeat: Infinity,
                ease: "easeInOut",
              }}
            />
            <circle cx={p.x} cy={p.y} r={r} fill={color} fillOpacity={0.9} />
            <circle cx={p.x} cy={p.y} r={r} fill="none" stroke="white" strokeOpacity={0.25} />
            <text
              x={p.x}
              y={p.y + r + 11}
              textAnchor="middle"
              className="fill-white/55"
              style={{ fontSize: 8, fontWeight: 600, letterSpacing: 0.3 }}
            >
              {LENS_LABEL[lens]}
            </text>
            <text
              x={p.x}
              y={p.y + 3}
              textAnchor="middle"
              className="fill-white"
              style={{ fontSize: 8, fontWeight: 700 }}
            >
              {Math.round(v)}
            </text>
          </motion.g>
        );
      })}
    </svg>
  );
}
