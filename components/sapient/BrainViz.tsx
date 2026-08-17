"use client";

/**
 * BrainViz — a rotating, glowing 3D-style brain rendered on its own dark
 * "stage" (a contained canvas, NOT page dark-mode). Built from stacked SVG
 * contour shells along Z inside a CSS preserve-3d container that spins around
 * Y, so it reads as a volumetric brain without a 3D dependency or a model
 * asset. Seven region nodes (the Sapient lenses) pulse and light up on
 * staggered timers, and a global hue-rotate continuously shifts the palette.
 *
 * `activations` (0–100 per lens) drives each region's brightness/size; with no
 * data (the page hero) it animates an idle wave so the brain always feels alive.
 */
import { motion } from "framer-motion";
import { LENSES, type Lens } from "@/lib/sapient/features";

// Region placement on a 200×160 brain canvas + a base hue per lens. The global
// hue-rotate shifts all of these over time ("adjusting colors").
const REGION: Record<Lens, { x: number; y: number; hue: number }> = {
  attention: { x: 100, y: 46, hue: 168 },
  surprise: { x: 64, y: 62, hue: 280 },
  emotion: { x: 138, y: 66, hue: 330 },
  memory: { x: 56, y: 100, hue: 200 },
  cognitive_effort: { x: 146, y: 104, hue: 40 },
  purchase_intent: { x: 86, y: 126, hue: 150 },
  manipulation: { x: 124, y: 126, hue: 16 },
};

// Top-down brain silhouette (two bumpy hemispheres) on a 200×160 viewBox.
const BRAIN_OUTLINE =
  "M100 14 C128 8 156 22 166 48 C176 72 172 104 150 128 C134 146 116 150 100 146 C84 150 66 146 50 128 C28 104 24 72 34 48 C44 22 72 8 100 14 Z";
// A few sulci (folds) for brain texture.
const SULCI = [
  "M100 18 C96 56 104 100 100 144",
  "M70 40 C84 56 80 84 66 104",
  "M130 40 C116 56 120 84 134 104",
  "M52 78 C72 84 86 80 96 92",
  "M148 78 C128 84 114 80 104 92",
];

// Depth shells (translateZ) — front-to-back; nearer shells are brighter.
const SHELLS = [
  { z: 26, opacity: 0.9, width: 1.6 },
  { z: 0, opacity: 0.55, width: 1.2 },
  { z: -26, opacity: 0.3, width: 1 },
];

interface BrainVizProps {
  /** Activation per lens, 0–100. Omit / empty for the idle hero animation. */
  activations?: Partial<Record<Lens, number>>;
  /** "hero" = tall page hero; "panel" = compact in the results grid. */
  size?: "hero" | "panel";
}

export function BrainViz({ activations, size = "panel" }: BrainVizProps) {
  const idle = !activations || Object.keys(activations).length === 0;
  const h = size === "hero" ? 340 : 240;

  const val = (l: Lens): number => {
    const v = activations?.[l];
    return typeof v === "number" && Number.isFinite(v)
      ? Math.max(0, Math.min(100, v))
      : 60;
  };

  return (
    <div
      className="relative w-full overflow-hidden rounded-2xl border border-black/5 dark:border-white/5"
      style={{
        height: h,
        background:
          "radial-gradient(120% 90% at 50% 30%, #15162b 0%, #0a0a12 55%, #060608 100%)",
        perspective: 1000,
      }}
      role="img"
      aria-label="Rotating brain-response visualization"
    >
      {/* color-shifting ambient glow */}
      <motion.div
        className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
        style={{
          width: h * 1.3,
          height: h * 1.3,
          borderRadius: "9999px",
          background:
            "radial-gradient(circle, rgba(129,140,248,0.30) 0%, rgba(129,140,248,0) 65%)",
          filter: "blur(8px)",
        }}
        animate={{
          filter: [
            "blur(8px) hue-rotate(0deg)",
            "blur(8px) hue-rotate(360deg)",
          ],
          scale: [1, 1.08, 1],
        }}
        transition={{ duration: 16, repeat: Infinity, ease: "linear" }}
      />

      {/* rotating, hue-shifting brain stack */}
      <div className="absolute inset-0 flex items-center justify-center">
        <motion.div
          style={{ transformStyle: "preserve-3d", width: 200, height: 160, position: "relative" }}
          animate={{ rotateY: 360, filter: ["hue-rotate(0deg)", "hue-rotate(360deg)"] }}
          transition={{ rotateY: { duration: 20, repeat: Infinity, ease: "linear" }, filter: { duration: 13, repeat: Infinity, ease: "linear" } }}
        >
          {/* depth shells → volume */}
          {SHELLS.map((s, i) => (
            <div
              key={i}
              className="absolute inset-0"
              style={{ transform: `translateZ(${s.z}px)` }}
            >
              <svg viewBox="0 0 200 160" className="h-full w-full overflow-visible">
                <path
                  d={BRAIN_OUTLINE}
                  fill={i === SHELLS.length - 1 ? "rgba(99,102,241,0.05)" : "none"}
                  stroke="rgba(165,180,252,0.9)"
                  strokeOpacity={s.opacity}
                  strokeWidth={s.width}
                />
                {i === 0 &&
                  SULCI.map((d, j) => (
                    <path
                      key={j}
                      d={d}
                      fill="none"
                      stroke="rgba(165,180,252,0.6)"
                      strokeOpacity={0.4}
                      strokeWidth={0.8}
                    />
                  ))}
              </svg>
            </div>
          ))}

          {/* region nodes — light up on staggered timers, sized by activation */}
          {LENSES.map((lens, i) => {
            const p = REGION[lens];
            const v = val(lens);
            const base = 8 + (v / 100) * 12; // px radius
            const color = `hsl(${p.hue} 90% 65%)`;
            return (
              <motion.div
                key={lens}
                className="absolute"
                style={{
                  left: `${(p.x / 200) * 100}%`,
                  top: `${(p.y / 160) * 100}%`,
                  width: base * 2,
                  height: base * 2,
                  marginLeft: -base,
                  marginTop: -base,
                  borderRadius: "9999px",
                  background: `radial-gradient(circle, ${color} 0%, ${color}00 70%)`,
                  boxShadow: `0 0 ${base}px ${color}`,
                  transform: "translateZ(30px)",
                }}
                animate={{
                  opacity: idle ? [0.35, 1, 0.35] : [0.55, 1, 0.55],
                  scale: idle ? [0.8, 1.25, 0.8] : [0.9, 1.15, 0.9],
                }}
                transition={{
                  duration: 2.4 + i * 0.35,
                  repeat: Infinity,
                  ease: "easeInOut",
                  delay: i * 0.45,
                }}
              />
            );
          })}
        </motion.div>
      </div>

      {/* caption */}
      <div className="pointer-events-none absolute bottom-3 left-0 right-0 text-center">
        <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-[var(--accent-fill-label)]/35">
          {idle ? "Brain-response engine" : "Neural activation map"}
        </p>
      </div>
    </div>
  );
}
