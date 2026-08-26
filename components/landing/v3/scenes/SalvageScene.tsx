"use client";

/**
 * Shots 15–18 as ONE continuous pinned scene: the submarine, then the salvage.
 *
 * 15 — a light in the deep tilts, becomes a submarine, and rises past the
 *      viewer close enough that the camera shoves sideways to get out of its
 *      way. Scale is the whole point of the beat.
 * 16 — a glass bottle drifts past          → Ripple Agent
 * 17 — a cereal box drifts past            → Tracking, analytics and payment
 * 18 — a metal tin can drifts past         → Auto-updating portfolio
 *
 * ── How this is put together, and why ────────────────────────────────────────
 *
 * The WATER is a shader (the SHARED one — `WATER_GLSL` — so this is the same
 * ocean as the hero, not a second one that happens to be blue). The DEBRIS is
 * DOM. That split is deliberate and load-bearing:
 *
 *   • Real generated art lands later (brief: "generated stills + drift").
 *     Objects drawn inside a fragment shader could not be swapped for an image
 *     without rewriting the shader. As DOM they are one array entry each — see
 *     SALVAGE below; swapping placeholder SVG for `<img src="…" />` is a
 *     one-line change and nothing else in the file moves.
 *   • ⚠️ LABELS ARE NEVER PART OF THE ART. Owner ruling: feature names change
 *     and re-generating artwork costs credits, so the name and copy are their
 *     own DOM node composited over the object. Deleting a label changes no
 *     pixel of the object.
 *
 * DEPTH is what makes the beat work. Each object carries a `depth` 0..1 which
 * drives scale, blur, wash and — the part that actually reads as distance —
 * how FAR it travels across the frame. Near things sweep, far things creep, and
 * both move against a water column that is itself descending with progress.
 *
 * Progress drives everything; nothing here animates on its own clock except the
 * water's drift and light shafts, which are switched off under
 * `prefers-reduced-motion`. Scrubbing therefore runs backwards identically.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { WATER_GLSL } from "../engine/water-glsl";
import { createFullscreenScene } from "../engine/gl";
import { useStageProgress } from "../engine/ScrollStage";

/* ────────────────────────────────────────────────────────────────────────────
 * Beats
 * ──────────────────────────────────────────────────────────────────────────── */

/** The submarine owns the opening quarter. */
const SUB_BEAT: [number, number] = [0.0, 0.26];
/** The camera dodges at the moment the hull is biggest. */
const DODGE_AT = 0.17;

/* ────────────────────────────────────────────────────────────────────────────
 * Placeholder art
 *
 * Procedural SVG stand-ins. Play it straight: this is salvage, not clip-art —
 * the joke only lands if the objects look like real rubbish on the sea floor.
 * Each returns a square-ish SVG that fills its wrapper.
 * ──────────────────────────────────────────────────────────────────────────── */

function BottleArt() {
  return (
    <svg viewBox="0 0 120 300" className="h-full w-auto" aria-hidden="true">
      <defs>
        <linearGradient id="sv-glass" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#0d3f42" stopOpacity="0.85" />
          <stop offset="0.28" stopColor="#2f8f8a" stopOpacity="0.55" />
          <stop offset="0.55" stopColor="#0a3236" stopOpacity="0.8" />
          <stop offset="1" stopColor="#062226" stopOpacity="0.92" />
        </linearGradient>
      </defs>
      {/* Body, shoulders, neck. The BODY MUST BE WIDER THAN THE NECK — the
          first pass had them the other way round and it read as a test tube. */}
      <path
        d="M18 292 C18 296 22 298 26 298 L94 298 C98 298 102 296 102 292 L102 132 C102 112 74 106 74 86 L74 44 L46 44 L46 86 C46 106 18 112 18 132 Z"
        fill="url(#sv-glass)"
        stroke="#8fd8dc"
        strokeOpacity="0.35"
        strokeWidth="1.5"
      />
      {/* Lip. */}
      <rect
        x="42"
        y="26"
        width="36"
        height="20"
        rx="4"
        fill="#0a3236"
        stroke="#8fd8dc"
        strokeOpacity="0.3"
        strokeWidth="1.5"
      />
      {/* Cork, swollen and half out. */}
      <rect x="48" y="8" width="24" height="22" rx="3" fill="#8a6a44" />
      <rect x="48" y="8" width="24" height="7" rx="3" fill="#a5824f" />
      {/* Highlight down the left shoulder — the one thing that says "glass". */}
      <path
        d="M52 56 C52 92 30 108 30 140 L30 284"
        stroke="#cdf3f5"
        strokeOpacity="0.45"
        strokeWidth="5"
        strokeLinecap="round"
        fill="none"
      />
      <path
        d="M90 150 L90 274"
        stroke="#cdf3f5"
        strokeOpacity="0.16"
        strokeWidth="3"
        strokeLinecap="round"
      />
      {/* A soaked paper label, mostly gone. */}
      <path
        d="M18 178 L102 178 L102 236 L18 236 Z"
        fill="#d9d2bd"
        fillOpacity="0.40"
      />
      <path
        d="M18 178 L102 178 L102 187 L18 187 Z"
        fill="#0b2a2e"
        fillOpacity="0.35"
      />
    </svg>
  );
}

function CerealBoxArt() {
  return (
    <svg viewBox="0 0 220 300" className="h-full w-auto" aria-hidden="true">
      <defs>
        <linearGradient id="sv-card" x1="0" y1="0" x2="1" y2="0.2">
          <stop offset="0" stopColor="#8a5a3a" />
          <stop offset="0.6" stopColor="#6b4128" />
          <stop offset="1" stopColor="#4a2c1b" />
        </linearGradient>
      </defs>
      {/* Front face, slightly bowed — wet card never stays flat. */}
      <path
        d="M14 30 L150 12 L150 288 L14 274 Z"
        fill="url(#sv-card)"
        stroke="#2a1a10"
        strokeWidth="2"
      />
      {/* Side face, so it reads as a box and not a rectangle. */}
      <path
        d="M150 12 L206 40 L206 268 L150 288 Z"
        fill="#3b2416"
        stroke="#2a1a10"
        strokeWidth="2"
      />
      {/* Top flaps, burst open. */}
      <path
        d="M14 30 L74 6 L206 40 L150 12 Z"
        fill="#6b4128"
        stroke="#2a1a10"
        strokeWidth="2"
      />
      {/* Faded print block — deliberately unreadable; the real label is DOM. */}
      <rect
        x="34"
        y="70"
        width="94"
        height="60"
        rx="3"
        fill="#e8d9a8"
        fillOpacity="0.30"
      />
      <rect
        x="34"
        y="152"
        width="94"
        height="10"
        rx="3"
        fill="#e8d9a8"
        fillOpacity="0.18"
      />
      <rect
        x="34"
        y="172"
        width="66"
        height="10"
        rx="3"
        fill="#e8d9a8"
        fillOpacity="0.14"
      />
      {/* Water damage creeping up from the bottom edge. */}
      <path
        d="M14 274 L150 288 L150 236 C110 252 62 226 14 240 Z"
        fill="#1d1109"
        fillOpacity="0.55"
      />
    </svg>
  );
}

function TinCanArt() {
  return (
    <svg viewBox="0 0 200 260" className="h-full w-auto" aria-hidden="true">
      <defs>
        <linearGradient id="sv-tin" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#3b4a52" />
          <stop offset="0.22" stopColor="#9fb3bd" />
          <stop offset="0.42" stopColor="#63767f" />
          <stop offset="0.72" stopColor="#8ea3ad" />
          <stop offset="1" stopColor="#2e3b42" />
        </linearGradient>
      </defs>
      {/* Barrel. */}
      <path d="M26 34 L26 226 L174 226 L174 34 Z" fill="url(#sv-tin)" />
      {/* Rims — the ellipses are what make a rectangle read as a cylinder. */}
      <ellipse
        cx="100"
        cy="226"
        rx="74"
        ry="20"
        fill="#25313a"
        stroke="#a9bcc6"
        strokeOpacity="0.5"
        strokeWidth="3"
      />
      <ellipse
        cx="100"
        cy="34"
        rx="74"
        ry="20"
        fill="#33434c"
        stroke="#c3d6e0"
        strokeOpacity="0.65"
        strokeWidth="3"
      />
      <ellipse
        cx="100"
        cy="34"
        rx="58"
        ry="14"
        fill="none"
        stroke="#9fb3bd"
        strokeOpacity="0.45"
        strokeWidth="2"
      />
      {/* The lid, levered up and still hinged on. */}
      <path
        d="M42 30 C70 -2 132 -6 158 18 L150 30 C126 12 74 12 50 34 Z"
        fill="#b4c7d1"
        fillOpacity="0.8"
      />
      {/* Rust running down from the rim, and a dent. */}
      <path
        d="M60 54 L66 130 L74 150 L68 62 Z"
        fill="#7a3f1c"
        fillOpacity="0.55"
      />
      <path
        d="M126 60 L120 118 L128 96 Z"
        fill="#7a3f1c"
        fillOpacity="0.4"
      />
      <path
        d="M92 120 C108 132 118 150 108 176 C96 158 92 140 92 120 Z"
        fill="#1b262c"
        fillOpacity="0.45"
      />
      {/* Remains of a paper wrap. */}
      <path
        d="M26 130 L174 130 L174 190 L26 190 Z"
        fill="#dfd6c2"
        fillOpacity="0.22"
      />
    </svg>
  );
}

function SubmarineArt() {
  return (
    <svg viewBox="0 0 900 300" className="h-full w-auto" aria-hidden="true">
      <defs>
        <linearGradient id="sv-hull" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4a6470" />
          <stop offset="0.35" stopColor="#2b3d47" />
          <stop offset="1" stopColor="#0d181e" />
        </linearGradient>
      </defs>
      {/* Hull. */}
      <path
        d="M70 176 C70 128 190 104 430 104 C660 104 830 128 862 152 C830 192 660 216 430 216 C190 216 70 208 70 176 Z"
        fill="url(#sv-hull)"
      />
      {/* Conning tower. */}
      <path
        d="M330 106 L346 44 L446 44 L462 106 Z"
        fill="#2b3d47"
        stroke="#0d181e"
        strokeWidth="3"
      />
      <path d="M386 44 L386 8 L398 8 L398 44 Z" fill="#1c2a32" />
      {/* Dive planes. */}
      <path d="M300 210 L262 254 L338 244 Z" fill="#1c2a32" />
      <path d="M116 150 L52 128 L60 176 Z" fill="#1c2a32" />
      {/* Portholes — the only warm light on the hull. */}
      {[520, 580, 640, 700].map((cx) => (
        <circle key={cx} cx={cx} cy="152" r="9" fill="#ffd9a0" opacity="0.85" />
      ))}
      {/* Weld seams and hull plating. */}
      {[200, 300, 400, 500, 600, 700].map((x) => (
        <path
          key={x}
          d={`M${x} 112 C${x - 6} 150 ${x - 6} 176 ${x} 212`}
          stroke="#0d181e"
          strokeOpacity="0.55"
          strokeWidth="2"
          fill="none"
        />
      ))}
      {/* Bow lamp housing. */}
      <circle cx="828" cy="152" r="20" fill="#f2f6c8" opacity="0.95" />
      <circle cx="828" cy="152" r="34" fill="#f2f6c8" opacity="0.28" />
    </svg>
  );
}

/* ────────────────────────────────────────────────────────────────────────────
 * The salvage
 *
 * ⚠️ ONE ARRAY. Real generated art is a per-entry swap:
 *
 *     art: <img src="/landing/v3/bottle.webp" alt="" className="h-full w-full
 *            object-contain" />
 *
 * Nothing else in this file needs to change — not the label, not the motion,
 * not the depth grading. `name`/`copy` are rendered as a separate composited
 * layer and are never baked into `art`.
 *
 * Motion is expressed as a straight drift from (x0,y0) to (x1,y1) in viewport
 * percentages, with a tumble. `depth` 0 = right in front of the lens, 1 = far
 * out in the gloom, and it grades size, blur, wash AND travel — the near piece
 * sweeps the whole frame while the far one barely crosses it.
 * ──────────────────────────────────────────────────────────────────────────── */

interface SalvageObject {
  id: string;
  /** Feature number from the brief, shown small above the name. */
  index: string;
  name: string;
  copy: string;
  /** Placeholder or real art. Never contains the label. */
  art: ReactNode;
  /** Stage progress this piece owns, start to finish. */
  beat: [number, number];
  /** 0 = close to the lens, 1 = far off in the gloom. */
  depth: number;
  /** Height at depth 0, in viewport-height percent. */
  size: number;
  /** Drift path in viewport percentages, centre of the object. */
  from: [number, number];
  to: [number, number];
  /** Tumble, in degrees. */
  spin: [number, number];
}

const SALVAGE: SalvageObject[] = [
  {
    id: "bottle",
    index: "04",
    name: "Ripple Agent",
    // Honest: it works inside the account the creator already has. No numbers.
    copy: "Tell it what you want made. It plans the post, writes the caption and queues the work in your account.",
    art: <BottleArt />,
    beat: [0.27, 0.5],
    depth: 0.22,
    size: 62,
    from: [118, 86],
    to: [-26, 6],
    spin: [-38, 26],
  },
  {
    id: "cereal",
    index: "05",
    name: "Tracking, analytics and payment",
    copy: "Briefs, views and invoices sit in one place, so you can see what ran and what you are still owed.",
    art: <CerealBoxArt />,
    beat: [0.47, 0.7],
    depth: 0.45,
    size: 54,
    from: [-18, 78],
    to: [104, 12],
    spin: [22, -34],
  },
  {
    id: "tin",
    index: "06",
    name: "Auto-updating portfolio",
    copy: "A live page of your best work that refreshes itself every time you post, so it is never out of date.",
    art: <TinCanArt />,
    beat: [0.67, 0.89],
    depth: 0.08,
    size: 74,
    from: [112, -18],
    to: [-30, 92],
    spin: [16, -52],
  },
];

/* ────────────────────────────────────────────────────────────────────────────
 * Shader — the water column only
 * ──────────────────────────────────────────────────────────────────────────── */

const FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform vec2  uScale;
uniform float uTime;
uniform float uProgress;

${WATER_GLSL}

void main() {
  float p = uProgress;
  vec2 sp = vUv * uScale;

  // We are already deep when this scene opens and we keep sinking. SUBTRACT
  // from uv.y: underwater() reads y=1 as just under the surface, so adding
  // would climb back toward the light as we descend.
  float drop = 0.30 + p * 0.44;
  vec2 uv = vec2(vUv.x, vUv.y - drop);
  vec3 col = underwater(uv, sp - vec2(0.0, drop) * uScale, uTime);

  // A cold vignette. Debris needs a darker frame edge to read against, and at
  // this depth a perfectly even field looks like paper, not water.
  float vig = smoothstep(1.15, 0.28, length((vUv - 0.5) * vec2(1.25, 1.0)));
  col *= mix(0.55, 1.0, vig);

  // Resolve to the PAGE GROUND. A pinned stage hands off to whatever section
  // follows it, and a last frame that is any other colour puts a visible
  // horizontal step at the boundary.
  const vec3 GROUND = vec3(0.0157, 0.0784, 0.1216);
  col = mix(col, GROUND, smoothstep(0.90, 1.0, p));

  outColor = vec4(col, 1.0);
}`;

/* ────────────────────────────────────────────────────────────────────────────
 * Helpers
 * ──────────────────────────────────────────────────────────────────────────── */

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Eased 0..1 ramp between two marks. Matches the shader's `phase`. */
function ramp(p: number, a: number, b: number) {
  const t = clamp01((p - a) / (b - a || 1e-6));
  return t * t * (3 - 2 * t);
}

/** Local 0..1 position inside a beat, unclamped so we can tell "before". */
function local(p: number, [a, b]: [number, number]) {
  return (p - a) / (b - a);
}

export default function SalvageScene() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cameraRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const lampRef = useRef<HTMLDivElement>(null);
  const artRefs = useRef<(HTMLDivElement | null)[]>([]);
  const labelRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [failed, setFailed] = useState(false);
  const { progressRef, subscribe } = useStageProgress();

  // ── The debris and the camera, driven straight off stage progress ─────────
  // Styles are written imperatively rather than through React state: this runs
  // on every scroll frame and must not drag React through a render each time.
  useEffect(() => {
    const apply = (p: number) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const narrow = vw < 640;

      // ── 15. The submarine ───────────────────────────────────────────────
      const sub = subRef.current;
      const lamp = lampRef.current;
      if (sub && lamp) {
        const t = clamp01(local(p, SUB_BEAT));
        const alive = p > SUB_BEAT[0] - 0.02 && p < SUB_BEAT[1] + 0.06;

        // It arrives as a light far off and TILTS on its way up — that tilt is
        // the reveal, so the rotation runs hardest through the middle.
        // It starts IN frame, tiny and low — the "light in the distance" only
        // works if the light is actually on screen from the first frame — and
        // it travels BOW FIRST. The lamp is at the right of the artwork, so a
        // right-to-left path would have it reversing up out of the dark.
        const x = mix(10, 96, t);
        const y = mix(82, -38, t * t * 0.55 + t * 0.45);
        // NEGATIVE, so a right-facing bow tilts UP. It is rising past us; the
        // positive sign had it diving nose-first while climbing the frame.
        const rot = mix(-4, -32, ramp(t, 0.15, 0.8));
        // Scale is the shot. It has to end up implausibly large and close.
        const scale = mix(0.16, 2.5, t * t);
        const vis = ramp(p, 0.0, 0.06) * (1 - ramp(p, 0.2, 0.26));

        sub.style.opacity = alive ? String(vis) : "0";
        sub.style.transform =
          `translate3d(${(x / 100) * vw}px, ${(y / 100) * vh}px, 0)` +
          ` translate(-50%, -50%) rotate(${rot}deg) scale(${scale})`;
        // Blur falls away as it closes — far things are hazy, near things are
        // sharp, and the change is what sells the approach.
        sub.style.filter = `blur(${(1 - t) * 9}px) brightness(${mix(0.45, 1, t)})`;
        // The lamp is a glow, not a light source: it blooms while the hull is
        // still a distant smudge and washes out once we are alongside. It has
        // to RIDE THE HULL — a glow pinned to the middle of the screen while
        // the sub crosses it reads as two unrelated objects.
        lamp.style.opacity = String(
          alive ? (1 - ramp(t, 0.35, 0.75)) * 0.9 * vis + 0.08 * vis : 0,
        );
        lamp.style.transform =
          `translate3d(${(x / 100) * vw}px, ${(y / 100) * vh}px, 0)` +
          ` translate(-50%, -50%) scale(${mix(0.5, 1.6, t)})`;
      }

      // ── The dodge ───────────────────────────────────────────────────────
      // The whole object layer swings aside as the hull passes, then settles.
      // Only the debris layer moves: the water column is a near-featureless
      // gradient, so shifting it would cost a canvas transform and show
      // nothing.
      const cam = cameraRef.current;
      if (cam) {
        const swing =
          ramp(p, DODGE_AT - 0.06, DODGE_AT) *
          (1 - ramp(p, DODGE_AT, DODGE_AT + 0.09));
        cam.style.transform = `translate3d(${swing * -0.11 * vw}px, ${swing * 0.03 * vh}px, 0) rotate(${swing * 1.6}deg)`;
      }

      // ── 16–18. The salvage ──────────────────────────────────────────────
      SALVAGE.forEach((o, i) => {
        const art = artRefs.current[i];
        const label = labelRefs.current[i];
        if (!art || !label) return;

        const t = local(p, o.beat);
        if (t < -0.08 || t > 1.08) {
          // Off duty. Hidden AND non-interactive, so a stale label can never
          // sit invisibly over the next beat's copy.
          art.style.opacity = "0";
          label.style.opacity = "0";
          return;
        }
        const tc = clamp01(t);

        // Parallax: travel is graded by depth, so the near piece sweeps the
        // whole frame while the far one barely crosses it. Same beat length,
        // very different speed.
        const reach = mix(1, 0.42, o.depth);
        const midX = (o.from[0] + o.to[0]) / 2;
        const midY = (o.from[1] + o.to[1]) / 2;
        const x = mix(
          midX + (o.from[0] - midX) * reach,
          midX + (o.to[0] - midX) * reach,
          tc,
        );
        const y = mix(
          midY + (o.from[1] - midY) * reach,
          midY + (o.to[1] - midY) * reach,
          tc,
        );
        const rot = mix(o.spin[0], o.spin[1], tc);
        // A slight push toward the lens across the pass, so it drifts rather
        // than slides on a flat plane.
        const scale = mix(0.9, 1.12, tc);

        const vis = ramp(tc, 0.0, 0.14) * (1 - ramp(tc, 0.84, 1.0));

        art.style.opacity = String(vis * mix(1, 0.55, o.depth));
        art.style.transform =
          `translate3d(${(x / 100) * vw}px, ${(y / 100) * vh}px, 0)` +
          ` translate(-50%, -50%) rotate(${rot}deg) scale(${scale})`;
        art.style.height = `${(o.size * mix(1, 0.55, o.depth) * vh) / 100}px`;
        // Depth grading: distance eats sharpness, contrast and colour long
        // before it eats size.
        art.style.filter =
          `blur(${o.depth * 5}px) brightness(${mix(1, 0.5, o.depth)})` +
          ` saturate(${mix(1, 0.45, o.depth)})`;

        // ── The label. A SEPARATE layer, composited over the object. ───────
        // It follows the object horizontally but is clamped into a readable
        // band, and on a phone it stops following altogether — a label that
        // tracks a piece of debris off the left edge is not a label.
        const labelVis = ramp(tc, 0.12, 0.32) * (1 - ramp(tc, 0.72, 0.9));
        // It sits on the OPPOSITE side of the frame from the object it names,
        // never on top of it: copy laid over the artwork was unreadable and
        // made the label look baked in, which is exactly what it must not be.
        // The side is fixed by where the object PASSES, not by where it is this
        // frame: a live test would flip the label across the screen mid-beat
        // for any piece that crosses the middle.
        const lx = narrow ? 50 : midX > 50 ? 25 : 75;
        const ly = narrow ? 74 : Math.min(74, Math.max(32, y));
        label.style.opacity = String(labelVis);
        label.style.transform =
          `translate3d(${(lx / 100) * vw}px, ${(ly / 100) * vh}px, 0)` +
          ` translate(-50%, -50%) translateY(${(1 - labelVis) * 18}px)`;
      });
    };

    apply(progressRef.current);
    const onResize = () => apply(progressRef.current);
    window.addEventListener("resize", onResize);
    const off = subscribe(apply);
    return () => {
      window.removeEventListener("resize", onResize);
      off();
    };
  }, [progressRef, subscribe]);

  // ── The water column ──────────────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const scene = createFullscreenScene(canvas, FRAG);
    if (!scene) {
      setFailed(true);
      return;
    }
    const { gl } = scene;
    const uScale = scene.uniform("uScale");
    const uTime = scene.uniform("uTime");
    const uProgress = scene.uniform("uProgress");

    let visible = true;
    const io = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
      },
      { threshold: 0 },
    );
    io.observe(canvas);

    let raf = 0;
    const start = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (!visible) return;

      const [w, h] = scene.resize();
      gl.useProgram(scene.program);
      // Square-ish space so the marine snow does not come out stretched.
      gl.uniform2f(uScale, w >= h ? w / h : 1, h > w ? h / w : 1);
      gl.uniform1f(uTime, reduced ? 0 : (now - start) / 1000);
      gl.uniform1f(uProgress, progressRef.current);
      scene.draw();
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      scene.dispose();
    };
  }, [progressRef]);

  return (
    <div className="absolute inset-0 overflow-hidden bg-[#04141f]">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full"
        aria-hidden="true"
      />
      {/* Static stand-in when WebGL is unavailable. Same palette, so the DOM
          layers above still sit on water rather than on a black hole. */}
      {failed && (
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(120% 90% at 50% 0%, #0b3040 0%, #051d2b 55%, #04141f 100%)",
          }}
          aria-hidden="true"
        />
      )}

      {/* Everything that is not water. This is the layer the dodge swings. */}
      <div
        ref={cameraRef}
        className="absolute inset-0 will-change-transform"
        aria-hidden="true"
      >
        {/* 15 — the submarine, with its lamp as a separate glow so the bloom
            can outlive the hull's own brightness. */}
        <div
          ref={lampRef}
          className="pointer-events-none absolute left-0 top-0 h-[110vh] w-[110vh] opacity-0 will-change-[opacity,transform]"
          style={{
            background:
              "radial-gradient(circle, rgba(226,244,255,0.55) 0%, rgba(126,200,232,0.22) 22%, rgba(126,200,232,0) 58%)",
            mixBlendMode: "screen",
          }}
        />
        <div
          ref={subRef}
          className="absolute left-0 top-0 h-[46vh] w-auto opacity-0 will-change-transform"
        >
          <SubmarineArt />
        </div>

        {/* 16–18 — the salvage. Art only; labels are the layer below. */}
        {SALVAGE.map((o, i) => (
          <div
            key={o.id}
            ref={(el) => {
              artRefs.current[i] = el;
            }}
            className="absolute left-0 top-0 w-auto opacity-0 will-change-transform"
            style={{ height: `${o.size}vh` }}
          >
            {o.art}
          </div>
        ))}
      </div>

      {/* ⚠️ THE LABELS. A separate composited layer, deliberately outside the
          camera wrapper so the dodge never throws the copy around, and outside
          the art so a feature rename touches no artwork. */}
      <div className="absolute inset-0 z-10">
        {SALVAGE.map((o, i) => (
          <div
            key={o.id}
            ref={(el) => {
              labelRefs.current[i] = el;
            }}
            className="absolute left-0 top-0 w-[min(23rem,78vw)] opacity-0 will-change-[opacity,transform]"
          >
            <p className="font-mono text-[0.7rem] tracking-[0.3em] text-[#7ec8e8]">
              {o.index}
            </p>
            <h2 className="mt-2 text-[clamp(1.5rem,3vw,2.4rem)] font-light leading-[1.1] tracking-[-0.02em] text-white [text-shadow:0_2px_30px_rgba(0,0,0,0.65)]">
              {o.name}
            </h2>
            <p className="mt-3 text-[clamp(0.9rem,1.15vw,1rem)] font-light leading-snug text-white/75 [text-shadow:0_1px_20px_rgba(0,0,0,0.75)]">
              {o.copy}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
