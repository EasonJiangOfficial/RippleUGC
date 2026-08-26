"use client";

import Link from "next/link";
import {
  TRIAL_FREE_POSTS,
  TRIAL_LIMIT_SENTENCE,
  TRIAL_SHORT_LABEL,
} from "@/app/trial-copy";
import dynamic from "next/dynamic";

// Draggable 3D brain (react-three-fiber) — client-only, no SSR. Powers the
// dark "AI Video Feedback" landing section.
const Brain3D = dynamic(() => import("@/components/sapient/Brain3D"), {
  ssr: false,
  loading: () => (
    // Static placeholder, not a pulse: V2.1 allows no infinite animation
    // outside RippleLoader, and this fallback re-arms the moment the AI
    // Video Feedback section below is un-commented.
    <div className="mx-auto h-[420px] w-full max-w-[460px] border border-[var(--loud-hairline)] bg-[var(--loud)]" />
  ),
});
import { useEffect, useState, useRef, useCallback } from "react";
import { useTheme } from "@/lib/theme-context";
// (removed: the "How we stack up" competitor comparison section — owner
// request 2026-07-24, LANDING PAGE ONLY. components/CompetitorComparisonTable
// stays in the tree and is still imported/rendered by app/pricing/page.tsx;
// do not delete it.)
import { InteractiveDemo } from "@/components/landing/InteractiveDemo";
import { TRIAL_FREE_POSTS, TRIAL_LIMIT_SENTENCE } from "@/app/trial-copy";
import { motion, AnimatePresence, useMotionValue, useSpring } from "framer-motion";
import {
  CalendarDays,
  LayoutGrid,
  CloudUpload,
  Layers,
  DollarSign,
  BarChart3,
  Sparkles,
  Clock,
  Zap,
  Rocket,
  Check,
  Play,
  Star,
  MessageSquare,
  X,
  HardDrive,
  Instagram,
  CheckCircle2,
  Eye,
  AlertCircle,
  Library,
  // Brain, // (disabled: AI Video Feedback landing section commented out)
  // ArrowRight, // (disabled: AI Video Feedback landing section commented out)
} from "lucide-react";
import { useInView } from "framer-motion";
import { Toggle } from "@/components/ui/Toggle";
import { PRICING, DAYS_PER_MONTH, computePlanEarnings, formatHours, vidsForPrice, formatPrice, ANNUAL_DISCOUNT_PERCENT_MAX, PLAN_LANDING_INCLUDED, PLAN_LANDING_NOT_INCLUDED_LITE, PLAN_CARD_TAGLINES, PLAN_RAILS_SUMMARY } from "@/lib/pricing-display";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";
import { EarningsFlow } from "@/components/pricing/EarningsFlow";

/* ─── Animation helpers ─────────────────────────────────────────── */
const fadeUp = {
  hidden: { opacity: 0, y: 30 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.6, ease: [0.25, 0.4, 0.25, 1] as [number, number, number, number] } },
} as const;
const fadeIn = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: 0.5, ease: "easeOut" as const } },
};
const stagger = {
  visible: { transition: { staggerChildren: 0.12 } },
};

/* ─── Hero-specific spring config ──────────────────────────────── */
const SPRING_CONFIG = { stiffness: 150, damping: 20, mass: 0.5 };

/* ─── Social icon SVG paths ────────────────────────────────────
 * The hero particle field, in the Klein family. Every colour here is a TOKEN
 * reference, never a literal: this ramp used to be seven hand-picked blues,
 * two of which (#3E64D4, #00237E) were copies of the V2.1 --chart-2 / --chart-3
 * navy steps. V2.2 replaced that eight-step navy ramp with eight real hues, and
 * the copies stayed behind — so the hero was rendering two shades that no
 * longer exist anywhere else in the product.
 *
 * The blue-family slots of the new ramp are --chart-1 (Klein), --chart-5
 * (indigo) and --chart-7 (deep sky). The lighter steps that give the field its
 * depth are DERIVED from those by mixing toward the ground, so they stay
 * legible against it in both themes and can never drift from the pigment.
 * These are inline SVG stroke/fill values, not Tailwind classes, so there is no
 * safelist to keep in sync.
 */
const SOCIAL_ICONS = [
  { // Heart
    path: "M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z",
    color: "var(--chart-5)", fill: true,
  },
  { // Comment bubble
    path: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
    color: "var(--chart-1)", fill: true,
  },
  { // Share/repost
    path: "M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8 M16 6l-4-4-4 4 M12 2v13",
    color: "var(--link)", fill: false,
  },
  { // Send
    path: "M22 2L11 13 M22 2l-7 20-4-9-9-4z",
    color: "color-mix(in srgb, var(--chart-1) 45%, var(--background))", fill: false,
  },
  { // Bookmark
    path: "M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z",
    color: "var(--chart-7)", fill: true,
  },
  { // Eye/view
    path: "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    color: "color-mix(in srgb, var(--chart-5) 70%, var(--background))", fill: false,
  },
  { // Thumbs up
    path: "M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3H14zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3",
    color: "color-mix(in srgb, var(--chart-7) 55%, var(--background))", fill: false,
  },
];

/* ─── Build a deterministic icon grid ──────────────────────────── */
/* ─── Particle icon data ───────────────────────────────────────── */
interface IconParticle {
  x: number;      // % start position
  y: number;
  vx: number;     // % per second velocity
  vy: number;
  icon: number;
  rotation: number;
  rotSpeed: number; // deg per second
  size: number;
}

// Simple deterministic hash for good distribution
function hash(n: number): number {
  let x = n;
  x = ((x >> 16) ^ x) * 0x45d9f3b;
  x = ((x >> 16) ^ x) * 0x45d9f3b;
  x = (x >> 16) ^ x;
  return (x & 0x7fffffff) / 0x7fffffff; // 0–1
}

function buildParticles(count: number): IconParticle[] {
  const particles: IconParticle[] = [];
  const MIN_DIST_PCT = 6; // minimum % distance between any two starting positions

  for (let i = 0; i < count; i++) {
    let px: number, py: number;
    let attempt = 0;

    // Try up to 30 seeds to find a position not too close to existing particles
    do {
      const seed = i * 6 + attempt * 997;
      px = hash(seed + 0);
      py = hash(seed + 1);
      attempt++;
    } while (
      attempt < 30 &&
      particles.some((p) => {
        const dx = (1 + px * 98) - p.x;
        const dy = (1 + py * 98) - p.y;
        return Math.sqrt(dx * dx + dy * dy) < MIN_DIST_PCT;
      })
    );

    const pa = hash(i * 6 + 2);
    const ps = hash(i * 6 + 3);
    const pr = hash(i * 6 + 4);
    const pz = hash(i * 6 + 5);

    const angle = pa * Math.PI * 2;
    const speed = 1.2 + ps * 2.0;

    particles.push({
      x: 1 + px * 98,
      y: 1 + py * 98,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      icon: i % SOCIAL_ICONS.length,
      rotation: pr * 360 - 180,
      rotSpeed: (hash(i * 3 + 100) - 0.5) * 20,
      size: 18 + Math.floor(pz * 5) * 2,
    });
  }
  return particles;
}

const ICON_PARTICLES_DESKTOP = buildParticles(70);
const ICON_PARTICLES_MOBILE = buildParticles(30);
const PROXIMITY_RADIUS = 350;
const PUSH_STRENGTH = 30;
const LINE_CONNECT_PX = 120;
const LINE_HARD_MAX_PX = 180;
const LINE_MOUSE_RADIUS = 350;

/* ─── Interactive social icon field ────────────────────────────── */
function HeroIconField() {
  // Always use desktop particles — same on server and client to avoid hydration mismatch.
  // Mobile just gets fewer visible particles (most are off-screen anyway).
  const [particles] = useState(ICON_PARTICLES_DESKTOP);

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const iconsRef = useRef<(SVGSVGElement | null)[]>([]);
  const mouseRef = useRef({ x: -9999, y: -9999 });
  const rafRef = useRef<number>(0);
  const lastTimeRef = useRef<number>(0);
  const visibleRef = useRef(true);

  // Live particle state (mutated in-place each frame)
  const statesRef = useRef(
    particles.map((p) => ({
      x: p.x, y: p.y, rot: p.rotation,
      sScale: 1, sOpacity: 0.55,
      absX: 0, absY: 0,
    }))
  );
  // Flat array for line alphas — index = i * N + j, zero GC pressure
  const N_PARTICLES = particles.length;
  const lineAlphasRef = useRef(new Float64Array(N_PARTICLES * N_PARTICLES));
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const poofRef = useRef<(number | null)[]>(particles.map(() => null));


  // Resize canvas
  useEffect(() => {
    const resize = () => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) return;
      const rect = container.getBoundingClientRect();
      canvas.width = rect.width * devicePixelRatio;
      canvas.height = rect.height * devicePixelRatio;
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
    };
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  // Pause rAF loop when hero section is off-screen
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new IntersectionObserver(
      ([entry]) => { visibleRef.current = entry.isIntersecting; },
      { threshold: 0 }
    );
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let running = true;

    const animate = (now: number) => {
      if (!running) return;
      if (!visibleRef.current) {
        rafRef.current = requestAnimationFrame(animate);
        return;
      }
      const dt = lastTimeRef.current ? Math.min((now - lastTimeRef.current) / 1000, 0.05) : 0.016;
      lastTimeRef.current = now;

      const { x: mx, y: my } = mouseRef.current;
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container) { rafRef.current = requestAnimationFrame(animate); return; }

      const rect = container.getBoundingClientRect();
      const states = statesRef.current;
      const W = rect.width;
      const H = rect.height;

      // ── Update particles ──────────────────────────────────────
      for (let i = 0; i < particles.length; i++) {
        const el = iconsRef.current[i];
        if (!el) continue;

        const p = particles[i];
        const s = states[i];

        // Move along velocity vector
        s.x += p.vx * dt;
        s.y += p.vy * dt;
        s.rot += p.rotSpeed * dt;

        // Wrap edges
        if (s.x < -3) s.x += 106;
        else if (s.x > 103) s.x -= 106;
        if (s.y < -3) s.y += 106;
        else if (s.y > 103) s.y -= 106;

        // Pixel position
        const pxX = (s.x / 100) * W;
        const pxY = (s.y / 100) * H;
        s.absX = pxX;
        s.absY = pxY;

        // Mouse proximity
        const viewX = rect.left + pxX;
        const viewY = rect.top + pxY;
        const dx = mx - viewX;
        const dy = my - viewY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const proximity = Math.max(0, 1 - dist / PROXIMITY_RADIUS);
        const proxEased = proximity * proximity;

        // Push away from cursor (applied as % shift)
        if (dist > 0 && proximity > 0) {
          const pushPct = (proxEased * PUSH_STRENGTH / W) * 100;
          s.x += (-dx / dist) * pushPct * dt * 3;
          s.y += (-dy / dist) * pushPct * dt * 3;
        }

        const BASE_OPACITY = 0.55;
        const targetScale = 1 + proxEased * 0.4;
        const targetOpacity = BASE_OPACITY + proxEased * 0.2;
        s.sScale += (targetScale - s.sScale) * (targetScale > s.sScale ? 0.12 : 0.04);
        // Faster return to base, slow fade from hover highlight
        const opLerp = targetOpacity > s.sOpacity ? 0.12 : s.sOpacity > BASE_OPACITY + 0.05 ? 0.04 : 0.1;
        s.sOpacity += (targetOpacity - s.sOpacity) * opLerp;

        // ── Poof override ──
        const half = p.size / 2;
        const poofStart = poofRef.current[i];
        if (poofStart !== null) {
          const pxLeft = (s.x / 100) * W;
          const pxTop = (s.y / 100) * H;
          const tx = pxLeft - half;
          const ty = pxTop - half;
          const pe = now - poofStart;
          const P1 = 300, P2 = 250, P3 = 600, P4 = 400;
          const PT = P1 + P2 + P3 + P4;
          if (pe < P1) {
            const t = pe / P1; const e = 1 - Math.pow(1 - t, 3);
            el.style.transform = `translate(${tx}px, ${ty}px) scale(${1 + e * 2.5}) rotate(${s.rot + e * 30}deg)`;
            el.style.opacity = String(0.55 + e * 0.45);
          } else if (pe < P1 + P2) {
            const t = (pe - P1) / P2; const e = t * t;
            el.style.transform = `translate(${tx}px, ${ty}px) scale(${3.5 * (1 - e)}) rotate(${s.rot + 30 + e * 60}deg)`;
            el.style.opacity = String(1 - e);
          } else if (pe < P1 + P2 + P3) {
            el.style.transform = `translate(${tx}px, ${ty}px) scale(0)`; el.style.opacity = "0";
          } else if (pe < PT) {
            const t = (pe - P1 - P2 - P3) / P4; const e = 1 - Math.pow(1 - t, 2);
            el.style.transform = `translate(${tx}px, ${ty}px) scale(${e}) rotate(${s.rot}deg)`;
            el.style.opacity = String(0.55 * e);
          } else {
            poofRef.current[i] = null; s.sScale = 1; s.sOpacity = 0.22;
          }
          continue;
        }

        // Position via transform (avoids layout reflow from left/top)
        const pxLeft = (s.x / 100) * W;
        const pxTop = (s.y / 100) * H;
        el.style.transform = `translate(${pxLeft - half}px, ${pxTop - half}px) scale(${s.sScale}) rotate(${s.rot}deg)`;
        el.style.opacity = String(s.sOpacity);
      }

      // ── Draw dynamic lines (zero-alloc loop) ──────────────────
      if (canvas) {
        if (!ctxRef.current) ctxRef.current = canvas.getContext("2d");
        const ctx = ctxRef.current;
        if (ctx) {
          const dpr = devicePixelRatio;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.lineCap = "round";
          const localMx = mx - rect.left;
          const localMy = my - rect.top;
          const alphas = lineAlphasRef.current;
          const N = N_PARTICLES;

          for (let i = 0; i < N; i++) {
            const a = states[i];
            for (let j = i + 1; j < N; j++) {
              const b = states[j];
              const pdx = a.absX - b.absX;
              const pdy = a.absY - b.absY;
              const pDist = Math.sqrt(pdx * pdx + pdy * pdy);
              const idx = i * N + j;

              // Hard cap
              if (pDist > LINE_HARD_MAX_PX) {
                alphas[idx] = 0;
                continue;
              }

              if (pDist > LINE_CONNECT_PX) {
                const cur = alphas[idx];
                if (cur > 0.01) {
                  const next = cur * 0.9;
                  alphas[idx] = next;
                  ctx.strokeStyle = `rgba(147, 197, 253, ${next})`;
                  ctx.lineWidth = (1.0 + next * 1.5) * dpr;
                  ctx.beginPath();
                  ctx.moveTo(a.absX * dpr, a.absY * dpr);
                  ctx.lineTo(b.absX * dpr, b.absY * dpr);
                  ctx.stroke();
                } else {
                  alphas[idx] = 0;
                }
                continue;
              }

              // Connected
              const distFade = Math.max(0.4, 1 - (pDist / LINE_CONNECT_PX) * 0.6);
              const midX = (a.absX + b.absX) * 0.5;
              const midY = (a.absY + b.absY) * 0.5;
              const mDx = localMx - midX;
              const mDy = localMy - midY;
              const mDist = Math.sqrt(mDx * mDx + mDy * mDy);
              const lineProx = Math.max(0, 1 - mDist / LINE_MOUSE_RADIUS);

              const targetAlpha = 0.7 * distFade + lineProx * lineProx * 0.25;
              const cur = alphas[idx];
              const lerp = targetAlpha > cur ? 0.08 : 0.02;
              const next = cur + (targetAlpha - cur) * lerp;
              alphas[idx] = next;

              if (next < 0.01) continue;
              ctx.strokeStyle = `rgba(147, 197, 253, ${next})`;
              ctx.lineWidth = (1.0 + next * 1.5) * dpr;
              ctx.beginPath();
              ctx.moveTo(a.absX * dpr, a.absY * dpr);
              ctx.lineTo(b.absX * dpr, b.absY * dpr);
              ctx.stroke();
            }
          }
        }
      }

      rafRef.current = requestAnimationFrame(animate);
    };

    const onMove = (e: MouseEvent) => { mouseRef.current = { x: e.clientX, y: e.clientY }; };
    const onLeave = () => { mouseRef.current = { x: -9999, y: -9999 }; };
    const onClick = (e: MouseEvent) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      let best = -1, bestD = 60;
      for (let i = 0; i < particles.length; i++) {
        if (poofRef.current[i] !== null) continue;
        const s = statesRef.current[i];
        const d = Math.sqrt((e.clientX - rect.left - s.absX) ** 2 + (e.clientY - rect.top - s.absY) ** 2);
        if (d < bestD) { bestD = d; best = i; }
      }
      if (best >= 0) poofRef.current[best] = performance.now();
    };

    window.addEventListener("mousemove", onMove, { passive: true });
    document.addEventListener("mouseleave", onLeave);
    window.addEventListener("click", onClick);
    rafRef.current = requestAnimationFrame(animate);

    return () => {
      running = false;
      cancelAnimationFrame(rafRef.current);
      window.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseleave", onLeave);
      window.removeEventListener("click", onClick);
    };
  }, []);

  // Fade out icon field as user scrolls past initial viewport
  const fieldRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = fieldRef.current;
    if (!el) return;
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        // Fade from full opacity to 0 over the first 40% of viewport scroll
        const scrollY = window.scrollY;
        const viewH = window.innerHeight;
        const fade = Math.max(0, 1 - scrollY / (viewH * 0.4));
        el.style.opacity = String(fade);
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <div
      ref={fieldRef}
      className="absolute top-0 left-0 right-0 pointer-events-none overflow-hidden"
      style={{
        height: "100vh",
        zIndex: 0,
      }}
    >
    <div
      ref={containerRef}
      className="absolute inset-0 pointer-events-none overflow-hidden"
      style={{
        maskImage: "radial-gradient(ellipse 90% 80% at 50% 45%, black 20%, transparent 75%)",
        WebkitMaskImage: "radial-gradient(ellipse 90% 80% at 50% 45%, black 20%, transparent 75%)",
      }}
    >
      <canvas ref={canvasRef} className="absolute inset-0" style={{ pointerEvents: "none" }} />
      {particles.map((p, i) => {
        const iconData = SOCIAL_ICONS[p.icon];
        const half = p.size / 2;
        return (
          <svg
            key={i}
            ref={(el) => { iconsRef.current[i] = el; }}
            viewBox="0 0 24 24"
            className="absolute"
            style={{
              left: 0,
              top: 0,
              width: p.size,
              height: p.size,
              opacity: 0.55,
              stroke: iconData.color,
              fill: iconData.fill ? iconData.color : "none",
              strokeWidth: 1.5,
              strokeLinecap: "round" as const,
              strokeLinejoin: "round" as const,
            }}
          >
            <path d={iconData.path} />
          </svg>
        );
      })}
    </div>
    </div>
  );
}

/* ─── 3D tilt hero image ───────────────────────────────────────── */
function HeroImage({ mouseX, mouseY, src, placeholder }: {
  mouseX: number;
  mouseY: number;
  src: string;
  placeholder: string;
}) {
  const [imgErr, setImgErr] = useState(false);

  const rotateX = useSpring(useMotionValue(0), SPRING_CONFIG);
  const rotateY = useSpring(useMotionValue(0), SPRING_CONFIG);
  const scale = useSpring(useMotionValue(1), SPRING_CONFIG);

  useEffect(() => {
    // Tilt up to ±4deg based on mouse position
    rotateX.set(mouseY * -4);
    rotateY.set(mouseX * 4);
  }, [mouseX, mouseY, rotateX, rotateY]);

  return (
    <motion.div
      className="mt-16 md:mt-20 w-full"
      style={{ perspective: 1200 }}
      initial={{ opacity: 0, y: 60 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.8, delay: 0.5, ease: [0.25, 0.4, 0.25, 1] }}
    >
      <motion.div
        style={{ rotateX, rotateY, scale, transformStyle: "preserve-3d" }}
        onHoverStart={() => scale.set(1.02)}
        onHoverEnd={() => scale.set(1)}
        className="relative"
      >
        {imgErr ? (
          <ImgPlaceholder
            label={placeholder}
            className="w-full aspect-video border border-[var(--hairline)]"
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={placeholder}
            className="w-full border border-[var(--hairline)] relative z-10"
            width={1200}
            height={722}
            onError={() => setImgErr(true)}
          />
        )}
      </motion.div>
    </motion.div>
  );
}

/* ─── Hero CTA ────────────────────────────────────────────────────
   Was "glow-follow": a cursor-tracked radial wash inside the button. V2.1
   makes hover a 120ms fill darken, so the wash is gone — and with it the
   `btnRef` + `handleMouseMove` pair, which MagneticButton never accepted a
   ref or a mouse handler for and so had been dead since it was written. */
function HeroCTA() {
  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, delay: 0.35, ease: [0.25, 0.4, 0.25, 1] }}
    >
      <MagneticButton
        href="/register"
        className="group mt-7 relative inline-block bg-[var(--accent-fill)] px-8 py-4 text-base font-bold text-white transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)]"
      >
        <span className="relative z-10 flex items-center gap-2">
          Start your free trial
          <span className="inline-block transition-transform duration-200 group-hover:translate-x-1">
            &rarr;
          </span>
        </span>
      </MagneticButton>
    </motion.div>
  );
}

/* ─── Morphing hero word ─────────────────────────────────────────── */
const MORPH_WORDS = ["Automate", "Scale", "Simplify", "Monetize"];
function MorphingWord() {
  const [index, setIndex] = useState(0);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState<number | undefined>(undefined);

  useEffect(() => {
    const interval = setInterval(() => {
      setIndex((i) => (i + 1) % MORPH_WORDS.length);
    }, 2800);
    return () => clearInterval(interval);
  }, []);

  // Measure the current word after each change (add buffer for italic + shimmer padding)
  useEffect(() => {
    if (measureRef.current) {
      setWidth(measureRef.current.offsetWidth + 8);
    }
  }, [index]);

  return (
    <span
      className="inline-block relative font-display italic text-[1.12em] mr-[0.28em] align-baseline overflow-visible"
      style={{ width: width ? `${width}px` : "auto", transition: "width 0.35s cubic-bezier(0.25, 0.4, 0.25, 1)" }}
    >
      {/* Hidden measurer — renders current word offscreen to get its width */}
      <span ref={measureRef} className="invisible absolute whitespace-nowrap" aria-hidden="true">
        {MORPH_WORDS[index]}
      </span>
      <AnimatePresence mode="popLayout">
        <motion.span
          key={MORPH_WORDS[index]}
          initial={{ opacity: 0, y: 30, filter: "blur(8px)" }}
          animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
          exit={{ opacity: 0, y: -30, filter: "blur(8px)" }}
          transition={{ duration: 0.35, ease: [0.25, 0.4, 0.25, 1] }}
          className="absolute left-0 top-0 text-shimmer whitespace-nowrap"
        >
          {MORPH_WORDS[index]}
        </motion.span>
      </AnimatePresence>
      {/* Invisible height keeper */}
      <span className="invisible">A</span>
    </span>
  );
}

/* ─── Animated number counter ────────────────────────────────────── */
function AnimatedCounter({ value, prefix = "", suffix = "" }: { value: number; prefix?: string; suffix?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const isInView = useInView(ref, { once: true, amount: 0.5 });
  const motionVal = useMotionValue(0);
  const springVal = useSpring(motionVal, { stiffness: 80, damping: 20 });
  const [display, setDisplay] = useState("0");

  useEffect(() => {
    if (isInView) motionVal.set(value);
  }, [isInView, value, motionVal]);

  useEffect(() => {
    const unsub = springVal.on("change", (v) => {
      if (value >= 1000) {
        setDisplay(Math.round(v).toLocaleString());
      } else if (Number.isInteger(value)) {
        setDisplay(String(Math.round(v)));
      } else {
        setDisplay(v.toFixed(0));
      }
    });
    return unsub;
  }, [springVal, value]);

  return <span ref={ref}>{prefix}{display}{suffix}</span>;
}

/* ─── Magnetic button wrapper ────────────────────────────────────── */
function MagneticButton({ children, className = "", href }: { children: React.ReactNode; className?: string; href: string }) {
  const ref = useRef<HTMLAnchorElement>(null);
  const x = useSpring(useMotionValue(0), { stiffness: 300, damping: 20 });
  const y = useSpring(useMotionValue(0), { stiffness: 300, damping: 20 });

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (!ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const distX = e.clientX - centerX;
    const distY = e.clientY - centerY;
    const dist = Math.sqrt(distX * distX + distY * distY);
    const maxDist = 120;
    if (dist < maxDist) {
      const strength = (1 - dist / maxDist) * 8;
      x.set(distX * strength / maxDist * 4);
      y.set(distY * strength / maxDist * 4);
    }
  }, [x, y]);

  const handleMouseLeave = useCallback(() => {
    x.set(0);
    y.set(0);
  }, [x, y]);

  return (
    <motion.a
      ref={ref}
      href={href}
      style={{ x, y }}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      className={className}
    >
      {children}
    </motion.a>
  );
}

/* ─── Scroll-drawing line (CSS scaleX, no SVG) ───────────────────── */
function ScrollDrawLine({ className = "" }: { className?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    const fill = fillRef.current;
    if (!container || !fill) return;

    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const rect = container.getBoundingClientRect();
        const viewH = window.innerHeight;
        const start = viewH * 1.0;
        const end = viewH * 0.65;
        const p = Math.max(0, Math.min(1, (start - rect.top) / (start - end)));
        fill.style.transform = `scaleX(${p})`;
      });
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <div ref={containerRef} className={`absolute ${className}`}>
      {/* Background track */}
      <div className="absolute inset-0 bg-[var(--hairline)]" />
      {/* Animated fill */}
      <div
        ref={fillRef}
        className="absolute inset-0 origin-left"
        style={{
          background: "var(--color-primary)",
          transform: "scaleX(0)",
          transition: "transform 0.1s linear",
        }}
      />
    </div>
  );
}


/* ─── Parallax wrapper (zero re-renders, direct DOM mutation) ───── */
function ParallaxLayer({ children, speed = 0.05, className = "" }: { children: React.ReactNode; speed?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // No parallax on mobile
    if (window.innerWidth < 768) return;
    const el = ref.current;
    if (!el) return;

    let raf = 0;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const center = rect.top + rect.height / 2;
      const viewCenter = window.innerHeight / 2;
      el.style.transform = `translateY(${(center - viewCenter) * speed}px)`;
    };

    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(update);
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    update();
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [speed]);

  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}

/* ─── Scroll-driven timeline (line + node activation) ────────────── */
// Owner directive 2026-08-08 ("in v2 remove coming soon from everything"):
// the per-step `comingSoon` flag and its 9px "Coming Soon" label are GONE.
// They contradicted the row they sat on — the same "Editing" / "Warming Up
// Account" rows carry `automated: true`, which paints the green Automated
// check, so the strip simultaneously claimed a step was included-and-
// automated AND not available yet. Every step here is presented as shipped;
// the only axis left is `automated` (us) vs not (you). Do NOT reintroduce a
// per-step availability flag — say it in the plan/pricing copy instead.
const TIMELINE_STEPS = [
  { step: "Finding Inspiration", icon: Sparkles, automated: true },
  { step: "Filming", icon: Play, automated: false },
  { step: "Editing", icon: LayoutGrid, automated: true },
  { step: "Warming Up Account", icon: Zap, automated: true },
  { step: "Posting", icon: CloudUpload, automated: true, note: "Doesn't affect views" },
  { step: "Tracking Payment", icon: DollarSign, automated: true },
];

function ScrollTimeline() {
  const containerRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef<(HTMLDivElement | null)[]>([]);
  const labelRefs = useRef<(HTMLDivElement | null)[]>([]);
  const tagRefs = useRef<(HTMLSpanElement | null)[]>([]);

  useEffect(() => {
    const container = containerRef.current;
    const fill = fillRef.current;
    if (!container || !fill) return;

    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const rect = container.getBoundingClientRect();
        const viewH = window.innerHeight;
        // Completes while heading is still in view
        const start = viewH * 0.85;
        const end = viewH * 0.45;
        const p = Math.max(0, Math.min(1, (start - rect.top) / (start - end)));
        fill.style.transform = `scaleX(${p})`;

        // Activate nodes as line reaches them
        const totalNodes = TIMELINE_STEPS.length;
        for (let i = 0; i < totalNodes; i++) {
          const nodeThreshold = (i + 0.5) / totalNodes;
          const active = p >= nodeThreshold;
          const node = nodeRefs.current[i];
          const label = labelRefs.current[i];
          const step = TIMELINE_STEPS[i];
          if (!node || !label) continue;

          const tag = tagRefs.current[i];

          // Token-driven, not literal hex: these three states used to be
          // hardcoded light-mode-only greys/greens (#ecfdf5, #e5e7eb, ...) set
          // via direct style writes, so they never adapted to Night — a
          // dark-mode regression regardless of which V2.1 direction ships
          // (verified: Night rendered these as bright unthemed boxes punched
          // into the near-black ground). CSS custom properties resolve live
          // against whichever theme is active, so plain var() references here
          // fix it for both themes at once.
          if (active && step.automated) {
            node.style.backgroundColor = "color-mix(in srgb, var(--color-success) 12%, var(--surface))";
            node.style.borderColor = "var(--color-success)";
            node.style.color = "var(--color-success)";
            label.style.opacity = "1";
            if (tag) { tag.style.transform = "scale(1)"; tag.style.opacity = "1"; }
          } else if (active && !step.automated) {
            node.style.backgroundColor = "var(--surface)";
            node.style.borderColor = "var(--border-strong)";
            node.style.color = "var(--glass-text-muted)";
            label.style.opacity = "1";
            if (tag) { tag.style.transform = "scale(1)"; tag.style.opacity = "1"; }
          } else {
            node.style.backgroundColor = "var(--surface-secondary)";
            node.style.borderColor = "var(--hairline)";
            node.style.color = "var(--glass-text-dim)";
            label.style.opacity = "0.4";
            if (tag) { tag.style.transform = "scale(0)"; tag.style.opacity = "0"; }
          }
        }
      });
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <motion.div variants={fadeUp} ref={containerRef} className="relative hidden md:block">
      {/* Background track */}
      <div className="absolute top-[32px] left-0 right-0 h-0.5 bg-[var(--hairline)] z-0" />
      {/* Animated fill */}
      <div
        ref={fillRef}
        className="absolute top-[32px] left-0 right-0 h-0.5 z-[1] origin-left"
        style={{
          background: "var(--color-primary)",
          transform: "scaleX(0)",
        }}
      />

      <div className="grid grid-cols-6 gap-0 relative z-10">
        {TIMELINE_STEPS.map((item, i) => {
          const Icon = item.icon;
          return (
            <div key={item.step} className="flex flex-col items-center text-center">
              <div
                ref={(el) => { nodeRefs.current[i] = el; }}
                className="w-16 h-16 flex items-center justify-center mb-3 border-2 bg-[var(--surface)] border-[var(--hairline)] text-themed-dim"
                style={{ transition: "all 0.4s ease" }}
              >
                <Icon className="w-6 h-6" />
              </div>
              <div
                ref={(el) => { labelRefs.current[i] = el; }}
                style={{ opacity: 0.4, transition: "opacity 0.4s ease" }}
              >
                <p className={`text-sm font-medium mb-1.5 ${item.automated ? "text-themed" : "text-themed-muted"}`}>{item.step}</p>
                {item.automated ? (
                  <span
                    ref={(el) => { tagRefs.current[i] = el; }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 border border-[var(--color-success)] font-mono text-micro uppercase text-[var(--color-success)]"
                    style={{ transform: "scale(0)", opacity: 0, transition: "transform 0.5s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.3s ease" }}
                  ><Check className="w-3 h-3" />Automated</span>
                ) : (
                  <span
                    ref={(el) => { tagRefs.current[i] = el; }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 border border-[var(--hairline)] font-mono text-micro uppercase text-themed-muted"
                    style={{ transform: "scale(0)", opacity: 0, transition: "transform 0.5s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.3s ease" }}
                  >You</span>
                )}
                {"note" in item && item.note ? (
                  <p className="mt-1.5 text-[10px] text-themed-muted">{item.note}</p>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </motion.div>
  );
}

/* ─── Horizontal scroll feature carousel ─────────────────────────── */
function FeatureCarousel({ features, renderCard }: {
  features: typeof smallFeatures;
  renderCard: (f: typeof smallFeatures[number], idx: number) => React.ReactNode;
}) {
  const sectionRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [isMobile, setIsMobile] = useState(false);
  const seenRef = useRef<Set<number>>(new Set());
  const [cardH, setCardH] = useState<number>(0);
  const [sectionHeight, setSectionHeight] = useState<string>("280vh");

  useEffect(() => {
    setIsMobile(window.innerWidth < 768);
  }, []);

  // Measure tallest card and calculate needed section height
  useEffect(() => {
    if (isMobile) return;
    const measure = () => {
      let maxH = 0;
      cardRefs.current.forEach((c) => {
        if (c) maxH = Math.max(maxH, c.offsetHeight);
      });
      if (maxH > 0) setCardH(maxH);

      // Calculate how tall the section needs to be so the track can scroll fully
      const cardW = cardRefs.current[0]?.offsetWidth ?? 380;
      const viewW = window.innerWidth;
      const viewH = window.innerHeight;
      const gap = viewW * 0.02;
      const totalTrackW = features.length * (cardW + gap) - gap;
      const plOffset = viewW * 0.1;
      const lastCardCenter = plOffset + totalTrackW - cardW / 2;
      const maxTranslate = lastCardCenter - viewW * 0.45;
      // Section height = viewport + offset + enough scroll for full track traverse
      // Add extra buffer (1.3x) so last card comfortably clears the spotlight
      const offset = viewH * 0.4;
      const neededHeight = maxTranslate * 1.3 + viewH + offset;
      setSectionHeight(`${Math.max(neededHeight, maxH + 32 + viewH * 2)}px`);
    };
    const t = setTimeout(measure, 100);
    window.addEventListener("resize", measure);
    return () => { clearTimeout(t); window.removeEventListener("resize", measure); };
  }, [isMobile, features.length]);

  useEffect(() => {
    if (isMobile) return;
    const section = sectionRef.current;
    const track = trackRef.current;
    if (!section || !track) return;

    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const rect = section.getBoundingClientRect();
        const viewH = window.innerHeight;
        const sectionH = section.offsetHeight;

        // Scroll progress — start when section is well into view
        const offset = viewH * 0.4;
        const scrolled = Math.max(0, -rect.top - offset);
        const maxScroll = sectionH - viewH - offset;
        const progress = Math.max(0, Math.min(1, scrolled / maxScroll));

        // Horizontal scroll: move track left based on progress
        const cardW = cardRefs.current[0]?.offsetWidth ?? 380;
        const viewW = window.innerWidth;
        const gap = viewW * 0.02; // matches gap-[2vw]
        const totalTrackW = features.length * (cardW + gap) - gap;
        const plOffset = viewW * 0.1; // pl-[10vw]
        // Ensure last card's center reaches the spotlight center (viewW * 0.45)
        const lastCardCenter = plOffset + totalTrackW - cardW / 2;
        const maxTranslate = lastCardCenter - viewW * 0.45;

        track.style.transform = `translateX(${-progress * maxTranslate}px)`;

        // Per-card effects — center of viewport is the "spotlight"
        const centerX = viewW * 0.45;

        // When near the end of scroll, reveal all remaining cards
        if (progress >= 0.85) {
          for (let j = 0; j < features.length; j++) seenRef.current.add(j);
        }

        cardRefs.current.forEach((card, i) => {
          if (!card) return;
          const cardRect = card.getBoundingClientRect();
          const cardCenter = cardRect.left + cardRect.width / 2;
          const distFromCenter = Math.abs(cardCenter - centerX);
          const normalizedDist = Math.min(1, distFromCenter / (viewW * 0.35));

          // Track which cards have been in the center spotlight
          if (normalizedDist < 0.5) seenRef.current.add(i);
          const hasBeenSeen = seenRef.current.has(i);

          // Currently centered card gets scale bump — but not at the end
          const isFocused = progress < 0.85 && normalizedDist < 0.3;

          // Blur: 0 if seen, up to 4px if unseen and far
          const blur = hasBeenSeen ? 0 : normalizedDist * 4;
          // Scale: 1.06 when focused, 1 otherwise. At end, all cards same size.
          const cardScale = isFocused ? 1.06 : 1;
          // Opacity: dim if unseen
          const opacity = hasBeenSeen ? 1 : 0.35 + (1 - normalizedDist) * 0.65;
          // Saturation: greyed out until seen
          const saturate = hasBeenSeen ? 1 : 0.3 + (1 - normalizedDist) * 0.7;

          card.style.filter = `blur(${blur}px) saturate(${saturate})`;
          card.style.transform = `scale(${cardScale})`;
          card.style.opacity = String(opacity);
        });
      });
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [isMobile, features.length]);

  // Mobile: just render the grid directly
  if (isMobile) {
    return (
      <div className="grid grid-cols-1 gap-6">
        {features.map((f, i) => (
          <div key={f.title}>{renderCard(f, i)}</div>
        ))}
      </div>
    );
  }

  return (
    <div
      ref={sectionRef}
      className="relative"
      style={{ height: sectionHeight }}
    >
      <div className="sticky overflow-visible" style={{ top: "max(15vh, 120px)", height: cardH > 0 ? `${cardH + 32}px` : "auto" }}>
        <div
          ref={trackRef}
          className="flex gap-[2vw] pl-[10vw] items-stretch"
          style={{ willChange: "transform" }}
        >
          {features.map((f, i) => (
            <div
              key={f.title}
              ref={(el) => { cardRefs.current[i] = el; }}
              className="shrink-0 flex"
              style={{
                width: "clamp(300px, 28vw, 500px)",
                transition: "filter 0.4s ease, transform 0.4s ease, opacity 0.4s ease",
              }}
            >
              {renderCard(f, i)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ─── Scroll-reveal chart lines ──────────────────────────────────── */
function ScrollRevealChart() {
  const svgRef = useRef<SVGSVGElement>(null);
  const blueLineRef = useRef<SVGPathElement>(null);
  const amberLineRef = useRef<SVGPathElement>(null);
  const blueFillRef = useRef<SVGPathElement>(null);
  const amberFillRef = useRef<SVGPathElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // No scroll-reveal effect on mobile
    if (window.innerWidth < 768) { setReady(true); return; }
    const blue = blueLineRef.current;
    const amber = amberLineRef.current;
    if (!blue || !amber) return;

    const blueLen = blue.getTotalLength();
    const amberLen = amber.getTotalLength();
    blue.style.strokeDasharray = `${blueLen}`;
    blue.style.strokeDashoffset = `${blueLen}`;
    amber.style.strokeDasharray = `${amberLen}`;
    amber.style.strokeDashoffset = `${amberLen}`;
    setReady(true);

    const svg = svgRef.current;
    if (!svg) return;

    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const rect = svg.getBoundingClientRect();
        const viewH = window.innerHeight;
        const start = viewH * 0.85;
        const end = viewH * 0.45;
        const p = Math.max(0, Math.min(1, (start - rect.top) / (start - end)));

        blue.style.strokeDashoffset = `${blueLen * (1 - p)}`;
        amber.style.strokeDashoffset = `${amberLen * (1 - p)}`;

        if (blueFillRef.current) blueFillRef.current.style.opacity = `${p * 0.15}`;
        if (amberFillRef.current) amberFillRef.current.style.opacity = `${p * 0.15}`;
      });
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <svg ref={svgRef} className="absolute inset-0 w-full h-full" viewBox="0 0 400 160" preserveAspectRatio="none" fill="none">
      {/* Token-driven, not literal hex: these were #3b82f6/#f59e0b (off-palette
          blue/amber matching nothing in --chart-*) and never adapted to Night.
          Now keyed to the same tokens the legend below already uses — Base Pay
          = --accent-fill (Klein), View Bonus = --color-warning — so the lines
          and the legend swatches finally agree, in both themes. */}
      <path ref={blueLineRef} d="M40,120 C80,115 120,110 160,105 S240,90 280,70 S340,60 380,55" stroke="var(--accent-fill)" strokeWidth="2" fill="none" strokeLinecap="round" />
      <path ref={blueFillRef} d="M40,120 C80,115 120,110 160,105 S240,90 280,70 S340,60 380,55 V160 H40 Z" fill="url(#blueGrad)" style={{ opacity: ready ? 0 : 0.15 }} />
      <path ref={amberLineRef} d="M40,130 C80,125 120,115 160,95 S240,60 280,40 S340,30 380,35" stroke="var(--color-warning)" strokeWidth="2" fill="none" strokeLinecap="round" />
      <path ref={amberFillRef} d="M40,130 C80,125 120,115 160,95 S240,60 280,40 S340,30 380,35 V160 H40 Z" fill="url(#amberGrad)" style={{ opacity: ready ? 0 : 0.15 }} />
      <defs>
        <linearGradient id="blueGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--accent-fill)" /><stop offset="100%" stopColor="var(--accent-fill)" stopOpacity="0" /></linearGradient>
        <linearGradient id="amberGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--color-warning)" /><stop offset="100%" stopColor="var(--color-warning)" stopOpacity="0" /></linearGradient>
      </defs>
    </svg>
  );
}

/* ─── Small feature card data ───────────────────────────────────── */
const smallFeatures = [
  {
    icon: LayoutGrid,
    title: "Visual Content Calendar",
    desc: "See your entire content schedule at a glance. Month, week, or day view. Drag and drop to reschedule.",
    image: "/features/content-calendar.webp",
    placeholder: "Visual content calendar with month view showing scheduled Instagram and TikTok posts",
    iconBg: "bg-[var(--sel)]",
    iconColor: "text-[var(--color-primary)]",
  },
  {
    icon: Sparkles,
    title: "Video Inspiration Scraper",
    desc: "Scrape competitor accounts to see what's going viral. View counts, likes, engagement. Find what works.",
    image: "/features/inspiration-scraper.webp",
    placeholder: "Video inspiration scraper showing competitor TikTok and Instagram videos with view counts and engagement",
    iconBg: "bg-[var(--surface-secondary)]",
    iconColor: "text-[var(--color-warning)]",
  },
  {
    icon: CloudUpload,
    title: "Cloud Video Library",
    desc: "Upload once, reuse forever. All your videos stored securely, ready to schedule to any account.",
    image: "/features/video-library.webp",
    placeholder: "Cloud video library with uploaded UGC videos ready to schedule across social accounts",
    iconBg: "bg-[var(--surface-secondary)]",
    iconColor: "text-[var(--color-success)]",
  },
  {
    icon: Layers,
    title: "Batch Upload from Google Drive",
    desc: "Paste a Drive folder link, scan all videos, and schedule in bulk with auto-spaced times.",
    image: "/features/batch-upload.webp",
    placeholder: "Batch upload videos from Google Drive with auto-spaced scheduling times",
    iconBg: "bg-[var(--sel)]",
    iconColor: "text-[var(--color-primary)]",
  },
  {
    icon: Library,
    title: "Inspiration Library & Research Agent",
    desc: "Save trending videos to your library and ask the AI research agent what's working: winning formats, hooks, and niches pulled from real creators.",
    image: "/features/inspiration-scraper.webp",
    placeholder: "Inspiration library of saved trending videos with an AI research agent answering what's working",
    iconBg: "bg-[var(--sel)]",
    iconColor: "text-[var(--color-primary)]",
  },
];

/* ─── Brand logos ──────────────────────────────────────────────── */
const brandLogos = [
  { src: "/slider/sideshift-logo.webp", alt: "SideShift" },
  { src: "/slider/turbolearn-logo.webp", alt: "Turbo AI" },
  { src: "/slider/polymarket-logo.webp", alt: "Polymarket" },
  { src: "/slider/Manus-logo.webp", alt: "Manus" },
  { src: "/slider/Kalshi-logo.webp", alt: "Kalshi" },
  { src: "/slider/jobright-logo .webp", alt: "Jobright" },
  { src: "/slider/ape-logo.webp", alt: "Ape" },
  { src: "/slider/bloom-logo.webp", alt: "Bloom" },
  { src: "/slider/methods-logo.webp", alt: "Methods" },
];

/* ─── Image placeholder ─────────────────────────────────────────── */
function ImgPlaceholder({ label, className = "", dark = false }: { label: string; className?: string; dark?: boolean }) {
  return (
    <div
      className={`flex items-center justify-center text-sm font-medium ${
        dark
          ? "bg-[var(--loud)] text-[var(--loud-muted)]"
          : "bg-[var(--surface-secondary)] border border-[var(--hairline)] text-themed-muted"
      } ${className}`}
    >
      {label}
    </div>
  );
}

/* ─── Feature image with fallback ───────────────────────────────── */
function FeatureImg({
  src,
  placeholder,
  className = "",
  dark = false,
  width,
  height,
}: {
  src: string;
  placeholder: string;
  className?: string;
  dark?: boolean;
  width?: number;
  height?: number;
}) {
  const [err, setErr] = useState(false);
  if (err) return <ImgPlaceholder label={placeholder} className={className} dark={dark} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={placeholder}
      className={className}
      loading="lazy"
      width={width ?? 800}
      height={height ?? 450}
      onError={() => setErr(true)}
    />
  );
}

/* ════════════════════════════════════════════════════════════════════
   LANDING PAGE
   ════════════════════════════════════════════════════════════════════ */
export default function LandingPage() {
  const { setTheme } = useTheme();
  // Prevent scroll-in animations from firing during initial hydration
  const [mounted, setMounted] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    setMounted(true);
    setIsMobile(window.innerWidth < 768);
  }, []);
  const [yearly, setYearly] = useState(true);
  const [showContact, setShowContact] = useState(false);
  // Earning-potential headline uses the Max plan (highest capacity).
  const maxEarnings = computePlanEarnings("max");
  const [contactForm, setContactForm] = useState({ name: "", email: "", company: "", message: "" });
  const [contactStatus, setContactStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");

  // ── Hero mouse tracking ──────────────────────────────────────
  const heroRef = useRef<HTMLElement>(null);
  const mouseNormRef = useRef({ x: 0, y: 0 });
  const [mouseNorm, setMouseNorm] = useState({ x: 0, y: 0 });
  const [demoHovered, setDemoHovered] = useState(false);
  const throttleRef = useRef(0);

  const handleHeroMouseMove = useCallback((e: React.MouseEvent) => {
    if (!heroRef.current) return;
    const rect = heroRef.current.getBoundingClientRect();
    mouseNormRef.current = {
      x: ((e.clientX - rect.left) / rect.width - 0.5) * 2,
      y: ((e.clientY - rect.top) / rect.height - 0.5) * 2,
    };
    // Throttle state updates to ~30fps
    const now = Date.now();
    if (now - throttleRef.current > 33) {
      throttleRef.current = now;
      setMouseNorm(mouseNormRef.current);
    }
  }, []);

  const handleHeroMouseLeave = useCallback(() => {
    mouseNormRef.current = { x: 0, y: 0 };
    setMouseNorm({ x: 0, y: 0 });
  }, []);

  // ── Nav scroll state ─────────────────────────────────────────
  const [navScrolled, setNavScrolled] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  useEffect(() => {
    const onScroll = () => setNavScrolled(window.scrollY > 20);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Force light mode on landing page
  useEffect(() => {
    const previous = localStorage.getItem("theme") as "dark" | "light" | null;
    setTheme("light");
    return () => {
      if (previous && previous !== "light") setTheme(previous);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // JSON-LD structured data lives in app/layout.tsx (the SoftwareApplication
  // schema is site-wide, and it carries the CSP nonce there). Keeping a second
  // copy here would duplicate the entity and — with the strict CSP — would need
  // its own nonce, which a client component cannot read.

  return (
    <div className="min-h-screen bg-[var(--background)] text-themed">
      {/* ── SECTION 1: Nav (scroll-aware) ────────────────────────── */}
      <nav
        className={`fixed top-0 inset-x-0 z-50 flex items-center justify-between px-6 h-14 transition-all duration-300 ${
          navScrolled
            ? "bg-[var(--surface)] border-b border-[var(--border-strong)]"
            : "bg-transparent border-b border-transparent"
        }`}
      >
        {/* Black lockup with NO dark: swap is correct here: this page force-lights
            itself on mount (see "Force light mode on landing page" above), so the
            nav never sits on a dark ground. Adding `dark:hidden` + `hidden dark:block`
            would render the WHITE lockup on the light nav — invisible. If the
            force-light effect is ever removed, both logos on this page need the swap. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo-black.webp" alt="RippleUGC logo" className="h-7 w-auto" width={1353} height={341} />

        <div className="hidden md:flex items-center gap-7 text-[13px] text-themed-muted absolute left-1/2 -translate-x-1/2">
          <a href="#features" className="hover:text-themed transition-colors">
            Features
          </a>
          <a href="#how-it-works" className="hover:text-themed transition-colors">
            How It Works
          </a>
          <a href="#pricing" className="hover:text-themed transition-colors">
            Pricing
          </a>
          {/* Marketplace disabled (owner directive 2026-07-17 — /marketplace route killed). Restore this link when the route is re-enabled.
          <Link href="/marketplace" className="hover:text-themed transition-colors">
            Marketplace
          </Link>
          */}
          <Link href="/editors" className="hover:text-themed transition-colors">
            For Editors
          </Link>
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden md:flex items-center gap-3">
            <Link href="/login" className="px-3 py-1.5 text-[13px] text-themed-muted hover:text-themed transition-colors">
              Sign In
            </Link>
            <Link
              href="/register"
              className="px-4 py-1.5 text-[13px] font-semibold text-white bg-[var(--accent-fill)] hover:bg-[var(--color-primary-hover)] transition-colors"
            >
              Get Started
            </Link>
          </div>
          <button
            type="button"
            className="md:hidden p-2 text-themed-muted hover:text-themed transition-colors"
            onClick={() => setMobileNavOpen(prev => !prev)}
            aria-label="Toggle navigation menu"
          >
            {mobileNavOpen ? (
              <X className="w-5 h-5" />
            ) : (
              <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24"><path d="M3 12h18M3 6h18M3 18h18" /></svg>
            )}
          </button>
        </div>
      </nav>

      <AnimatePresence>
        {mobileNavOpen && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.2 }}
            className="fixed top-14 inset-x-0 z-40 bg-[var(--surface)] border-b border-[var(--border-strong)] md:hidden"
          >
            <div className="flex flex-col px-6 py-4 gap-1">
              <a href="#features" onClick={() => setMobileNavOpen(false)} className="text-sm text-themed-muted hover:text-themed py-2 transition-colors">Features</a>
              <a href="#how-it-works" onClick={() => setMobileNavOpen(false)} className="text-sm text-themed-muted hover:text-themed py-2 transition-colors">How It Works</a>
              <a href="#pricing" onClick={() => setMobileNavOpen(false)} className="text-sm text-themed-muted hover:text-themed py-2 transition-colors">Pricing</a>
              {/* Marketplace disabled (owner directive 2026-07-17 — /marketplace route killed). Restore when re-enabled.
              <Link href="/marketplace" onClick={() => setMobileNavOpen(false)} className="text-sm text-themed-muted hover:text-themed py-2 transition-colors">Marketplace</Link>
              */}
              <Link href="/editors" onClick={() => setMobileNavOpen(false)} className="text-sm text-themed-muted hover:text-themed py-2 transition-colors">For Editors</Link>
              <div className="border-t border-[var(--hairline)] my-2" />
              <Link href="/login" onClick={() => setMobileNavOpen(false)} className="text-sm text-themed-muted hover:text-themed py-2 transition-colors">Sign In</Link>
              <Link href="/register" onClick={() => setMobileNavOpen(false)} className="block text-sm font-semibold text-white bg-[var(--accent-fill)] py-2.5 text-center hover:bg-[var(--color-primary-hover)] transition-colors">Get Started</Link>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── SECTION 2: Hero (Interactive) ─────────────────────────── */}
      {/* Hero text area — icon field covers only this part */}
      <section
        ref={heroRef}
        className="relative pt-20 pb-10 px-6"
        onMouseMove={handleHeroMouseMove}
        onMouseLeave={handleHeroMouseLeave}
      >
        {/* Interactive social icon field */}
        <HeroIconField />

        {/* Text content — centered in first viewport */}
        {/* Everything: pill, heading, paragraph, CTA, demo — one container, vertically centered */}
        <div
          className="relative z-10 flex flex-col items-center text-center w-[90vw] max-w-[1200px] mx-auto"
          style={mounted && isMobile ? undefined : { paddingTop: "clamp(0px, calc((100vh - 5rem - 750px) / 2), 10vh)" }}
        >
          {/* Status pill */}
          <motion.div
            initial={mounted && !isMobile ? { opacity: 0, y: 20, filter: "blur(8px)" } : false}
            animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
            transition={{ duration: 0.6, delay: 0.1 }}
            className="inline-flex items-center gap-2 border border-[var(--hairline)] bg-[var(--surface-secondary)] px-4 py-1.5 font-mono text-micro uppercase text-themed-muted mb-5"
          >
            {/* 7px status square + micro mono label — typographic status, per
                the spec. The old dot carried `animate-pulse`, an infinite
                ambient loop; V2.1 allows none outside RippleLoader. */}
            <span className="w-[7px] h-[7px] bg-[var(--color-success)]" aria-hidden="true" />
            Now posting to Instagram, TikTok, YouTube &amp; Facebook
          </motion.div>

          {/* Headline — morphing accent word on desktop, static on mobile */}
          <motion.h1
            className="text-4xl md:text-6xl font-extrabold tracking-tight max-w-4xl leading-[1.12] text-themed"
          >
            {mounted && isMobile ? (
              <><span className="font-display italic text-shimmer text-[1.12em]">Automate</span>{" "}</>
            ) : (
              <MorphingWord />
            )}
            {[" your", " UGC"].map((word, i) => (
              <motion.span
                key={word}
                className="inline-block mr-[0.28em]"
                initial={mounted && !isMobile ? { opacity: 0, y: 40, filter: "blur(8px)" } : false}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                transition={{ duration: 0.5, delay: 0.15 + i * 0.08, ease: [0.25, 0.4, 0.25, 1] }}
              >
                {word}
              </motion.span>
            ))}
            <br />
            {["content", "workflow."].map((word, i) => (
              <motion.span
                key={word}
                className="inline-block mr-[0.28em]"
                initial={mounted && !isMobile ? { opacity: 0, y: 40, filter: "blur(8px)" } : false}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                transition={{ duration: 0.5, delay: 0.39 + i * 0.08, ease: [0.25, 0.4, 0.25, 1] }}
              >
                {word}
              </motion.span>
            ))}
          </motion.h1>

          {/* Subheadline */}
          <motion.p
            initial={mounted && !isMobile ? { opacity: 0, y: 20, filter: "blur(6px)" } : false}
            animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
            transition={{ duration: 0.6, delay: 0.5 }}
            className="mt-4 text-sm md:text-base text-themed-muted max-w-2xl leading-relaxed"
          >
            Schedule videos to Instagram, TikTok, YouTube and Facebook across all your accounts. Upload
            once, set your time, and let RippleUGC handle the rest, even while you sleep.
          </motion.p>

          {/* CTA with glow-follow */}
          <HeroCTA />

          {/* Interactive demo */}
          <InteractiveDemo mouseX={mouseNorm.x} mouseY={mouseNorm.y} onHoverChange={setDemoHovered} />
        </div>
      </section>

      {/* ── SECTION 3: Logo Bar (Auto-Scrolling) ──────────────────── */}
      <section className="py-12">
        <motion.p
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={fadeIn}
          className="text-center font-mono text-micro uppercase text-themed-muted mb-8"
        >
          Used by creators from these brands
        </motion.p>
        <div className="overflow-hidden logo-fade">
          <div className="flex animate-scroll w-max items-center">
            {[...brandLogos, ...brandLogos, ...brandLogos, ...brandLogos].map((logo, i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={i}
                src={logo.src}
                alt={logo.alt}
                width={148}
                height={32}
                className="mx-10 h-8 w-auto object-contain shrink-0 grayscale opacity-50 hover:grayscale-0 hover:opacity-100 transition-all duration-300"
              />
            ))}
          </div>
        </div>
      </section>

      {/* ── Workflow Automation Timeline ─────────────────────────────── */}
      <section className="py-[6vh] md:py-[10vh] noise-bg">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[1200px] mx-auto flex flex-col"
        >
          <motion.div variants={fadeUp} className="text-center mb-10 md:mb-14">
            <div className="inline-flex items-center gap-2 bg-[var(--surface-secondary)] border border-[var(--hairline)] px-3 py-1 font-mono text-micro uppercase text-[var(--color-success)] mb-4">
              WORKFLOW
            </div>
            <h2 className="text-fluid-heading font-bold tracking-[-0.03em] text-themed mb-4">
              You create. We handle <span className="font-display italic text-shimmer text-[1.12em]">the rest.</span>
            </h2>
            <p className="text-themed-muted text-base md:text-lg max-w-2xl mx-auto leading-relaxed">
              RippleUGC automates every step of your content workflow except the creative part, so you can focus on what matters.
            </p>
          </motion.div>

          {/* ── Mobile: stats row then compact timeline ────────────── */}
          <motion.div variants={fadeUp} className="md:hidden">
            {/* Stats row */}
            <div className="grid grid-cols-3 gap-2">
              <div className="bg-[var(--surface)] border border-[var(--hairline)] px-2 py-3 text-center">
                <p className="text-lg font-bold text-themed"><AnimatedCounter value={5} /> of 6</p>
                <p className="text-[9px] text-themed-muted">automated</p>
              </div>
              <div className="bg-[var(--surface)] border border-[var(--hairline)] px-2 py-3 text-center">
                <p className="nums text-lg font-bold text-themed">{formatHours(maxEarnings.hoursSavedPerMonth)} hrs</p>
                <p className="text-[9px] text-themed-muted">saved / mo</p>
              </div>
              <div className="bg-[var(--surface)] border border-[var(--hairline)] px-2 py-3 text-center">
                <p className="text-lg font-bold text-[var(--color-success)]"><AnimatedCounter value={maxEarnings.monthlyEarnings} prefix="$" suffix="+" /></p>
                <p className="text-[9px] text-themed-muted">extra / mo</p>
              </div>
            </div>
            <p className="text-[9px] text-themed-dim text-center mt-1.5 mb-6">
              Max plan: {maxEarnings.videosPerDay} videos/day. Not including view bonuses.
            </p>

            {/* Compact vertical timeline */}
            <div className="relative pl-8">
              {/* Vertical line */}
              <div className="absolute left-[15px] top-2 bottom-2 w-0.5 bg-[var(--hairline)]" />

              <div className="flex flex-col gap-3">
                {[
                  { step: "Finding Inspiration", icon: Sparkles, automated: true },
                  { step: "Filming", icon: Play, automated: false },
                  { step: "Editing", icon: LayoutGrid, automated: true },
                  { step: "Warming Up Account", icon: Zap, automated: true },
                  { step: "Posting", icon: CloudUpload, automated: true, note: "Doesn't affect views" },
                  { step: "Tracking Payment", icon: DollarSign, automated: true },
                ].map((item) => {
                  const Icon = item.icon;
                  return (
                    <div key={item.step} className="flex items-center gap-3 relative">
                      {/* Dot on the line */}
                      <div className={`absolute -left-8 w-[9px] h-[9px] rounded-full border-2 ${
                        item.automated ? "border-[var(--color-success)] bg-[var(--surface-secondary)]" : "border-[var(--border-strong)] bg-[var(--surface)]"
                      }`} style={{ top: "50%", transform: "translateY(-50%) translateX(11px)" }} />
                      <div className={`w-9 h-9 flex items-center justify-center shrink-0 ${
 item.automated ? "bg-[var(--surface-secondary)] text-[var(--color-success)]" : "bg-[var(--surface)] border border-[var(--hairline)] text-themed-dim"
 }`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="flex flex-col min-w-0">
                        <p className={`text-sm font-medium ${item.automated ? "text-themed" : "text-themed-dim"}`}>{item.step}</p>
                        {"note" in item && item.note ? (
                          <p className="text-[10px] text-themed-muted mt-0.5">{item.note}</p>
                        ) : null}
                      </div>
                      {item.automated && <Check className="w-3.5 h-3.5 text-[var(--color-success)] ml-auto shrink-0" />}
                    </div>
                  );
                })}
              </div>
            </div>
          </motion.div>

          {/* Desktop: horizontal timeline with scroll-driven activation */}
          <ScrollTimeline />

          {/* Desktop stats row — below timeline */}
          <motion.div variants={fadeUp} className="hidden md:block mt-14">
            <div className="flex items-center justify-center gap-3">
              <div className="bg-[var(--surface)] border border-[var(--hairline)] px-6 py-5 text-center transition-all duration-300 conic-border">
                <p className="text-4xl font-bold text-themed"><AnimatedCounter value={5} /> of 6</p>
                <p className="text-sm text-themed-muted mt-1">steps automated</p>
              </div>
              <div className="bg-[var(--surface)] border border-[var(--hairline)] px-6 py-5 text-center transition-all duration-300 conic-border">
                <p className="nums text-4xl font-bold text-themed">{formatHours(maxEarnings.hoursSavedPerMonth)} hrs</p>
                <p className="text-sm text-themed-muted mt-1">saved per month</p>
              </div>
              <div className="bg-[var(--surface)] border border-[var(--hairline)] px-6 py-5 text-center transition-all duration-300 conic-border">
                <p className="text-4xl font-bold text-[var(--color-success)]"><AnimatedCounter value={maxEarnings.monthlyEarnings} prefix="$" suffix="+" /></p>
                <p className="text-sm text-themed-muted mt-1">extra earning potential/mo</p>
              </div>
            </div>
            <p className="text-center text-xs text-themed-dim mt-4 max-w-lg mx-auto">
              Max earnings: {maxEarnings.videosPerDay} videos/day × {maxEarnings.minutesSavedPerVideo} min automated × {DAYS_PER_MONTH} days = {formatHours(maxEarnings.hoursSavedPerMonth)} hrs back. Reinvested at your own pace, that&apos;s ~{maxEarnings.extraVideosPerMonth.toLocaleString()} more videos/mo. Not including view bonuses.
            </p>
          </motion.div>
        </motion.div>
      </section>

      {/* ════════════════════════════════════════════════════════════════
          SOLO FEATURE SECTIONS
          ════════════════════════════════════════════════════════════════ */}

      {/* ── SOLO 1: Scheduling ─────────────────────────────────────── */}
      <section id="features" className="py-[6vh] md:py-[10vh]">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[1400px] mx-auto grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-16 items-center"
        >
          <motion.div variants={fadeUp}>
            <div className="inline-flex items-center gap-2 bg-[var(--sel)] border border-[var(--hairline)] px-3 py-1 font-mono text-micro uppercase text-[var(--color-primary)] mb-4">
              SCHEDULING
            </div>
            <h2 className="text-fluid-heading font-bold tracking-[-0.03em] text-themed mb-6">
              Schedule once, publish <span className="font-display italic text-shimmer text-[1.12em]">everywhere</span>
            </h2>
            <p className="text-themed-muted text-sm md:text-base leading-relaxed mb-8">
              Connect all your Instagram, TikTok, YouTube and Facebook accounts. Pick your video, write your caption,
              choose the time, and RippleUGC posts it automatically across every account you select. Drag
              and drop in the calendar to reschedule instantly. Posts publish through the platforms&apos;
              official APIs, so auto-posting <span className="font-medium text-themed">never affects your view count or reach</span>.
            </p>
            <ul className="space-y-3">
              {[
                "Auto-posting never affects your view count or reach",
                "Post to multiple accounts simultaneously",
                "Visual calendar with month, week, and day views",
                "Drag and drop to reschedule posts",
                "Automatic retry on temporary failures",
              ].map((b) => (
                <li key={b} className="flex items-start gap-3 text-themed-muted">
                  <Check className="w-5 h-5 text-[var(--color-primary)] mt-0.5 shrink-0" />
                  {b}
                </li>
              ))}
            </ul>
          </motion.div>
          <motion.div variants={fadeUp} className="relative hidden md:block h-[580px]">
            {/* Card 1 (back-left): Caption + Script + Hashtags */}
            <ParallaxLayer speed={-0.04} className="absolute left-0 top-0 w-[65%] z-0">
            <div className="bg-[var(--surface)] border border-[var(--hairline)] p-6 transition-all duration-300 conic-border">
              <div className="flex items-center justify-between mb-5">
                <h3 className="text-base font-semibold text-themed">New Post</h3>
                <div className="w-6 h-6 rounded-full bg-[var(--surface-secondary)] flex items-center justify-center">
                  <X className="w-3.5 h-3.5 text-themed-dim" />
                </div>
              </div>

              {/* Caption */}
              <div className="mb-4">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-themed-muted">Caption</label>
                  <span className="text-[10px] text-themed-dim">0 / 5000</span>
                </div>
                <p className="text-[10px] text-themed-dim mb-1.5">This will be posted as the caption on Instagram, TikTok, YouTube & Facebook</p>
                <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2.5">
                  <p className="text-xs text-themed-dim">Write an engaging caption...</p>
                </div>
              </div>

              {/* Script */}
              <div className="mb-4">
                <label className="text-xs font-medium text-themed-muted flex items-center gap-1.5 mb-1.5">
                  <MessageSquare className="w-3 h-3" /> Script
                </label>
                <p className="text-[10px] text-themed-dim mb-1.5">Personal notes only, not included when posting</p>
                <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2.5">
                  <p className="text-xs text-themed-dim">Your talking points, script notes...</p>
                </div>
              </div>

              {/* Hashtags */}
              <div className="mb-4">
                <label className="text-xs font-medium text-themed-muted flex items-center gap-1.5 mb-1.5">
                  # Hashtags
                </label>
                <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2.5">
                  <p className="text-xs text-themed">#studying #college #essays #midterms #student</p>
                </div>
                <p className="text-[10px] text-themed-dim mt-1">Appended to description at posting time</p>
              </div>

              {/* Video (partial) */}
              <div>
                <label className="text-xs font-medium text-themed-muted flex items-center gap-1.5 mb-1.5">
                  <CalendarDays className="w-3 h-3" /> Video
                </label>
                <div className="flex gap-1 p-0.5 bg-[var(--surface-secondary)] w-fit">
                  <span className="px-3 py-1 text-[10px] font-medium bg-[var(--surface)] text-[var(--color-primary)]">File</span>
                  <span className="px-3 py-1 text-[10px] font-medium text-themed-dim">Drive</span>
                </div>
              </div>
            </div>
            </ParallaxLayer>

            {/* Card 2 (front-right): Video + Schedule + Accounts */}
            <ParallaxLayer speed={0.03} className="absolute right-0 top-10 w-[65%] z-10">
            <div className="bg-[var(--surface)] border border-[var(--hairline)] p-5 md:p-6 transition-all duration-300 conic-border">
              {/* Video upload */}
              <div className="mb-4">
                <label className="text-xs font-medium text-themed-muted flex items-center gap-1.5 mb-1.5">
                  <CalendarDays className="w-3 h-3" /> Video
                </label>
                <div className="flex gap-1 p-0.5 bg-[var(--surface-secondary)] w-fit mb-2">
                  <span className="px-3 py-1 text-[10px] font-medium bg-[var(--surface)] text-[var(--color-primary)]">File</span>
                  <span className="px-3 py-1 text-[10px] font-medium text-themed-dim">Drive</span>
                </div>
                <div className="border-2 border-dashed border-[var(--hairline)] bg-[var(--surface-secondary)] py-6 flex flex-col items-center gap-1">
                  <CloudUpload className="w-5 h-5 text-themed-dim" />
                  <p className="text-xs font-medium text-themed-muted">Click or drag to upload</p>
                  <p className="text-[10px] text-themed-dim">MP4, MOV, WebM up to 500MB</p>
                </div>
              </div>

              {/* Schedule */}
              <div className="mb-4">
                <label className="text-xs font-medium text-themed-muted flex items-center gap-1.5 mb-1.5">
                  <Clock className="w-3 h-3" /> Schedule
                </label>
                <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2.5">
                  <p className="text-xs text-themed">Apr 1, 2026 at 9:00 AM</p>
                </div>
              </div>

              {/* Accounts */}
              <div className="mb-4">
                <label className="text-xs font-medium text-themed-muted mb-2 block">Accounts</label>
                <div className="space-y-2">
                  <div className="flex items-center justify-between bg-[var(--sel)] border border-[var(--color-primary)]/40 px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-[var(--color-tiktok)] flex items-center justify-center">
                        <svg className="w-3 h-3 fill-white" viewBox="0 0 448 512"><path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" /></svg>
                      </div>
                      <div>
                        <p className="text-xs font-medium text-themed">@writingwitheason</p>
                        <p className="text-[10px] text-themed-dim">TIKTOK</p>
                      </div>
                    </div>
                    <div className="w-5 h-5 rounded-full border-2 border-[var(--color-primary)] bg-[var(--accent-fill)] flex items-center justify-center">
                      <Check className="w-3 h-3 text-white" />
                    </div>
                  </div>
                  <div className="flex items-center justify-between bg-[var(--sel)] border border-[var(--color-primary)]/40 px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-[var(--color-instagram)] flex items-center justify-center">
                        <Instagram className="w-3 h-3 text-white" />
                      </div>
                      <div>
                        <p className="text-xs font-medium text-themed">@writingwitheason</p>
                        <p className="text-[10px] text-themed-dim">INSTAGRAM</p>
                      </div>
                    </div>
                    <div className="w-5 h-5 rounded-full border-2 border-[var(--color-primary)] bg-[var(--accent-fill)] flex items-center justify-center">
                      <Check className="w-3 h-3 text-white" />
                    </div>
                  </div>
                </div>
              </div>

              {/* Submit */}
              <div className="w-full py-2.5 bg-[var(--surface-secondary)] text-center">
                <span className="text-xs font-semibold text-themed-muted">Submit for Approval</span>
              </div>
            </div>
            </ParallaxLayer>
          </motion.div>

          {/* Mobile: single card (no overlap) */}
          <motion.div variants={fadeUp} className="md:hidden">
            <div className="bg-[var(--surface)] border border-[var(--hairline)] p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-base font-semibold text-themed">New Post</h3>
                <div className="w-6 h-6 rounded-full bg-[var(--surface-secondary)] flex items-center justify-center">
                  <X className="w-3.5 h-3.5 text-themed-dim" />
                </div>
              </div>
              <div className="space-y-3">
                <div>
                  <label className="text-xs font-medium text-themed-muted mb-1 block">Caption</label>
                  <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2.5">
                    <p className="text-xs text-themed-dim">Write an engaging caption...</p>
                  </div>
                </div>
                <div>
                  <label className="text-xs font-medium text-themed-muted mb-1 block"># Hashtags</label>
                  <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2.5">
                    <p className="text-xs text-themed">#studying #college #essays #midterms</p>
                  </div>
                </div>
                <div>
                  <label className="text-xs font-medium text-themed-muted mb-1 block flex items-center gap-1.5">
                    <Clock className="w-3 h-3" /> Schedule
                  </label>
                  <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2.5">
                    <p className="text-xs text-themed">Apr 1, 2026 at 9:00 AM</p>
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-xs font-medium text-themed-muted block">Accounts</label>
                  <div className="flex items-center justify-between bg-[var(--sel)] border border-[var(--color-primary)]/40 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-[var(--color-tiktok)] flex items-center justify-center">
                        <svg className="w-3 h-3 fill-white" viewBox="0 0 448 512"><path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" /></svg>
                      </div>
                      <span className="text-xs font-medium text-themed">@writingwitheason</span>
                    </div>
                    <Check className="w-4 h-4 text-[var(--color-primary)]" />
                  </div>
                  <div className="flex items-center justify-between bg-[var(--sel)] border border-[var(--color-primary)]/40 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-[var(--color-instagram)] flex items-center justify-center">
                        <Instagram className="w-3 h-3 text-white" />
                      </div>
                      <span className="text-xs font-medium text-themed">@writingwitheason</span>
                    </div>
                    <Check className="w-4 h-4 text-[var(--color-primary)]" />
                  </div>
                </div>
                <div className="w-full py-2.5 bg-[var(--accent-fill)] text-center">
                  <span className="text-xs font-semibold text-white">Schedule Post</span>
                </div>
              </div>
            </div>
          </motion.div>
        </motion.div>
      </section>

      {/* ── SOLO 2: Earnings ──────────────────────────────────────── */}
      <section className="py-[6vh] md:py-[10vh] noise-bg">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[1400px] mx-auto"
        >
          <motion.div variants={fadeUp} className="text-center mb-12">
            <div className="inline-flex items-center gap-2 bg-[var(--surface-secondary)] border border-[var(--hairline)] px-3 py-1 font-mono text-micro uppercase text-[var(--color-warning)] mb-4">
              EARNINGS
            </div>
            <h2 className="text-fluid-heading font-bold tracking-[-0.03em] text-themed mb-6">
              Track <span className="font-display italic text-shimmer text-[1.12em]">every</span> dollar you earn
            </h2>
            <p className="text-gray-500 text-sm md:text-base leading-relaxed max-w-2xl mx-auto">
              See exactly how much you&apos;ve made: per video, per UGC deal, per month. RippleUGC
              automatically calculates base pay plus view-based bonuses, so you always know what
              you&apos;re owed.
            </p>
          </motion.div>
          <motion.div variants={fadeUp}>
            <div className="bg-[var(--surface)] border border-[var(--hairline)] p-5 md:p-7 w-[80vw] max-w-[1100px] mx-auto transition-all duration-300 conic-border">
              {/* Header */}
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h3 className="text-lg font-bold text-gray-900">Finances</h3>
                  <p className="text-xs text-gray-400 mt-0.5">Track your earnings across all UGC deals and videos.</p>
                </div>
                <div className="flex items-center gap-1.5 px-3 py-1.5 border border-[var(--hairline)] text-xs text-themed-muted">
                  <CloudUpload className="w-3 h-3" /> Export CSV
                </div>
              </div>

              {/* Stat cards */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
                {[
                  { label: "Total Earned", value: "$1,847.10", icon: DollarSign, color: "text-[var(--color-success)]", bg: "bg-[var(--surface-secondary)]" },
                  { label: "This Month", value: "$625.10", icon: BarChart3, color: "text-[var(--color-primary)]", bg: "bg-[var(--sel)]" },
                  { label: "Avg per Video", value: "$39.30", icon: DollarSign, color: "text-[var(--color-warning)]", bg: "bg-[var(--surface-secondary)]" },
                  { label: "Total Videos", value: "47", icon: CalendarDays, color: "text-[var(--color-primary)]", bg: "bg-[var(--sel)]" },
                ].map((s) => (
                  <div key={s.label} className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3 flex items-center gap-3">
                    <div className={`w-8 h-8 ${s.bg} flex items-center justify-center`}>
                      <s.icon className={`w-4 h-4 ${s.color}`} />
                    </div>
                    <div>
                      <p className="text-[10px] text-themed-dim">{s.label}</p>
                      <p className="text-sm font-bold text-themed">{s.value}</p>
                    </div>
                  </div>
                ))}
              </div>

              {/* Chart mockup */}
              <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-4">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-themed-dim" />
                    <span className="text-sm font-semibold text-themed">Earnings Over Time</span>
                  </div>
                  <div className="flex gap-0.5 p-0.5 bg-[var(--surface-secondary)]">
                    <span className="px-2.5 py-1 text-[10px] font-medium text-themed-dim">Week</span>
                    <span className="px-2.5 py-1 text-[10px] font-medium bg-[var(--surface)] text-[var(--color-primary)]">Month</span>
                    <span className="px-2.5 py-1 text-[10px] font-medium text-themed-dim">Year</span>
                  </div>
                </div>
                {/* SVG chart lines */}
                <div className="relative h-40 md:h-48">
                  {/* Grid lines */}
                  <div className="absolute inset-0 flex flex-col justify-between">
                    {["$800", "$600", "$400", "$200", "$0"].map((label) => (
                      <div key={label} className="flex items-center gap-2">
                        <span className="text-[9px] text-themed-dim w-7 text-right shrink-0">{label}</span>
                        <div className="flex-1 border-t border-dashed border-[var(--hairline)]" />
                      </div>
                    ))}
                  </div>
                  {/* Chart lines - scroll-reveal from left to right */}
                  <ScrollRevealChart />
                  {/* X-axis labels */}
                  <div className="absolute bottom-0 left-9 right-0 flex justify-between">
                    {["Oct", "Nov", "Dec", "Jan", "Feb", "Mar", "Apr"].map((m) => (
                      <span key={m} className="text-[9px] text-themed-dim">{m}</span>
                    ))}
                  </div>
                </div>
                {/* Legend */}
                <div className="flex items-center gap-5 mt-3">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 bg-[var(--accent-fill)]" />
                    <span className="text-[10px] text-themed-muted">Base Pay</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 bg-[var(--color-warning)]" />
                    <span className="text-[10px] text-themed-muted">View Bonus</span>
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
          <motion.div variants={fadeUp} className="flex flex-wrap justify-center gap-x-8 gap-y-3 mt-10">
            {[
              "Base pay + view bonus tracking per video",
              "Filter by UGC deal, time period, or platform",
              "Export your earnings to CSV anytime",
            ].map((b) => (
              <div key={b} className="flex items-center gap-2 text-themed-muted">
                <Check className="w-5 h-5 text-[var(--color-primary)] shrink-0" />
                <span className="text-sm">{b}</span>
              </div>
            ))}
          </motion.div>
        </motion.div>
      </section>

      {/* ── SOLO 3: Live Dashboard ─────────────────────────────────── */}
      <section className="py-[6vh] md:py-[10vh]">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[1400px] mx-auto grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-16 items-center"
        >
          <motion.div variants={fadeUp}>
            <div className="inline-flex items-center gap-2 bg-[var(--surface-secondary)] border border-[var(--hairline)] px-3 py-1 font-mono text-micro uppercase text-[var(--color-success)] mb-4">
              DASHBOARD
            </div>
            <h2 className="text-fluid-heading font-bold tracking-[-0.03em] text-themed mb-6">
              Your <span className="font-display italic text-shimmer text-[1.12em]">command center</span><br />at a glance
            </h2>
            <p className="text-themed-muted text-sm md:text-base leading-relaxed mb-8">
              See exactly how many posts are scheduled, how many went live today, and flag any failures,
              all from one dashboard. Real-time stats, recent activity, and actionable insights
              without digging through menus.
            </p>
            <ul className="space-y-3">
              {[
                "Scheduled, published, and failed post counts",
                "Recent post activity with live status",
                "Instant failure alerts so nothing slips through",
              ].map((b) => (
                <li key={b} className="flex items-start gap-3 text-themed-muted">
                  <Check className="w-5 h-5 text-[var(--color-primary)] mt-0.5 shrink-0" />
                  {b}
                </li>
              ))}
            </ul>
          </motion.div>
          <motion.div variants={fadeUp}>
            <div className="bg-[var(--surface)] border border-[var(--hairline)] p-4 md:p-5 transition-all duration-300 conic-border">
              <div className="grid grid-cols-3 gap-2.5">
                {[
                  { label: "Total Posted", value: "847", icon: CheckCircle2, color: "text-[var(--color-success)]", bg: "bg-[var(--surface-secondary)]" },
                  { label: "Scheduled", value: "12", icon: CalendarDays, color: "text-[var(--color-primary)]", bg: "bg-[var(--sel)]" },
                  { label: "Total Views", value: "2,483,219", icon: Eye, color: "text-[var(--color-primary)]", bg: "bg-[var(--sel)]" },
                  { label: "Earnings", value: "$18,725", icon: DollarSign, color: "text-[var(--color-warning)]", bg: "bg-[var(--surface-secondary)]" },
                  { label: "This Week", value: "23", icon: BarChart3, color: "text-[var(--color-primary)]", bg: "bg-[var(--sel)]" },
                  { label: "Failed", value: "1", icon: AlertCircle, color: "text-[var(--color-danger)]", bg: "bg-[var(--surface-secondary)]" },
                ].map((s) => (
                  <div key={s.label} className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3 flex items-center gap-2.5">
                    <div className={`w-7 h-7 ${s.bg} flex items-center justify-center shrink-0`}>
                      <s.icon className={`w-3.5 h-3.5 ${s.color}`} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[9px] text-themed-dim truncate">{s.label}</p>
                      <p className="text-sm font-bold text-themed tabular-nums">{s.value}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </motion.div>
        </motion.div>
      </section>

      {/* ── SOLO 4: Google Drive Auto-Schedule ─────────────────────── */}
      <section className="py-[6vh] md:py-[10vh] noise-bg">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[1400px] mx-auto grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-16 items-center"
        >
          <motion.div variants={fadeUp} className="order-2 lg:order-1 justify-self-start lg:justify-self-auto">
            <ParallaxLayer speed={0.04} className="w-full">
            <div className="relative aspect-[4/5] max-w-md lg:max-w-[480px]">
              <div className="absolute inset-0 bg-[var(--surface-secondary)]" />
              <div className="absolute inset-6 bg-[var(--surface)] border border-[var(--hairline)] p-6 flex flex-col justify-center conic-border">
                <div className="flex items-center gap-3 mb-6">
                  <div className="w-10 h-10 bg-[var(--sel)] flex items-center justify-center">
                    <HardDrive className="w-5 h-5 text-[var(--color-primary)]" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-themed">Google Drive</p>
                    <p className="text-xs text-themed-muted">Connected</p>
                  </div>
                  <div className="ml-auto w-2 h-2 rounded-full bg-[var(--color-success)]" />
                </div>
                <div className="space-y-3">
                  {["Morning_Routine.mp4", "GRWM_Date_Night.mp4", "Product_Review.mp4"].map((name, i) => (
                    <div key={name} className="flex items-center gap-3 p-3 bg-[var(--surface-secondary)] border border-[var(--hairline)]">
                      <div className="w-8 h-8 bg-[var(--sel)] flex items-center justify-center text-xs font-bold text-[var(--color-primary)]">{i + 1}</div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium text-themed truncate">{name}</p>
                        <p className="text-[10px] text-themed-muted">{["9:00 AM", "12:00 PM", "6:00 PM"][i]} · Auto-scheduled</p>
                      </div>
                      <Check className="w-4 h-4 text-[var(--color-success)]" />
                    </div>
                  ))}
                </div>
              </div>
            </div>
            </ParallaxLayer>
          </motion.div>
          <motion.div variants={fadeUp} className="order-1 lg:order-2">
            <div className="inline-flex items-center gap-2 bg-[var(--sel)] border border-[var(--hairline)] px-3 py-1 font-mono text-micro uppercase text-[var(--color-primary)] mb-4">
              AUTO-SCHEDULE
            </div>
            <h2 className="text-fluid-heading font-bold tracking-[-0.03em] text-themed mb-6">
              <span className="block whitespace-nowrap">Drop videos in Drive,</span>
              <span className="block whitespace-nowrap">we handle <span className="font-display italic text-shimmer text-[1.12em]">the&nbsp;rest</span></span>
            </h2>
            <p className="text-gray-500 text-sm md:text-base leading-relaxed mb-8">
              Connect a Google Drive folder to any UGC deal. Every time you add a new video,
              RippleUGC automatically detects it, uploads it, and schedules it across your accounts,
              with smart time spacing based on your daily posting target.
            </p>
            <ul className="space-y-3">
              {[
                "Auto-detects new videos every 2 minutes",
                "Smart scheduling based on your daily post target",
                "Uses filename as caption + UGC deal default hashtags",
                "Supports personal and shared Google Drive folders",
              ].map((b) => (
                <li key={b} className="flex items-start gap-3 text-themed-muted">
                  <Check className="w-5 h-5 text-[var(--color-primary)] mt-0.5 shrink-0" />
                  {b}
                </li>
              ))}
            </ul>
          </motion.div>
        </motion.div>
      </section>

      {/* ════════════════════════════════════════════════════════════════
          SMALL FEATURES CARD GRID
          ════════════════════════════════════════════════════════════════ */}
      <section id="how-it-works" className="py-[6vh] md:py-[10vh] noise-bg">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[1400px] mx-auto"
        >
          <motion.div variants={fadeUp} className="text-center mb-16">
            <div className="inline-flex items-center gap-2 bg-[var(--surface-secondary)] border border-[var(--hairline)] px-3 py-1 font-mono text-micro uppercase text-themed-muted mb-3">
              AND MORE
            </div>
            <h2 className="text-fluid-heading font-bold tracking-[-0.03em] text-themed max-w-3xl mx-auto">
              Everything <span className="font-display italic text-shimmer text-[1.12em]">else</span> you need
            </h2>
            <p className="mt-3 text-sm md:text-base text-themed-muted max-w-2xl mx-auto">
              Powerful tools that round out your content workflow.
            </p>
          </motion.div>

          <FeatureCarousel
            features={smallFeatures}
            renderCard={(f) => (
              <div
                className="bg-[var(--surface)] border border-[var(--hairline)] transition-shadow duration-300 flex flex-col conic-border h-full"
              >
                <div className="p-6 flex-shrink-0">
                  <div className={`w-10 h-10 ${f.iconBg} flex items-center justify-center mb-4`}>
                    <f.icon className={`w-5 h-5 ${f.iconColor}`} />
                  </div>
                  <h3 className="text-base font-semibold text-themed mb-2">{f.title}</h3>
                  <p className="text-themed-muted text-sm leading-relaxed">{f.desc}</p>
                </div>
                <div className="flex-1 px-4 pb-4">
                  {f.title === "Visual Content Calendar" && (
                    <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3 text-[10px]">
                      <div className="flex items-center justify-between mb-2">
                        <span className="font-semibold text-themed">April 2026</span>
                        <div className="flex gap-1">
                          <span className="px-1.5 py-0.5 bg-[var(--surface)] text-themed-dim border border-[var(--hairline)]">Week</span>
                          <span className="px-1.5 py-0.5 bg-[var(--accent-fill)] text-white">Month</span>
                        </div>
                      </div>
                      <div className="grid grid-cols-7 gap-px bg-[var(--hairline)] overflow-hidden">
                        {["M","T","W","T","F","S","S"].map((d,i) => (
                          <div key={i} className="bg-[var(--surface-secondary)] py-1 text-center text-[8px] text-themed-dim font-medium">{d}</div>
                        ))}
                        {Array.from({length: 28}, (_, i) => (
                          <div key={i} className={`bg-[var(--surface)] py-2 text-center ${i === 7 || i === 14 ? "relative" : ""}`}>
                            <span className="text-themed-muted">{i + 1}</span>
                            {(i === 3 || i === 10 || i === 17 || i === 22) && <div className="mx-auto mt-0.5 w-4 h-0.5 bg-[var(--accent-fill)]" />}
                            {(i === 5 || i === 12 || i === 19) && <div className="mx-auto mt-0.5 w-4 h-0.5 bg-[var(--color-primary)]/40" />}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {f.title === "Video Inspiration Scraper" && (
                    <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3">
                      <div className="flex items-center gap-2 mb-2">
                        <span className="text-[10px] font-semibold text-themed">Trending Videos</span>
                        <span className="text-[9px] text-themed-dim">@competitor</span>
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {[
                          { views: "2.1M", color: "bg-[var(--sel)]" },
                          { views: "847K", color: "bg-[var(--surface-secondary)]" },
                          { views: "1.5M", color: "bg-[var(--sel)]" },
                          { views: "523K", color: "bg-[var(--surface-secondary)]" },
                          { views: "3.2M", color: "bg-[var(--surface-secondary)]" },
                          { views: "978K", color: "bg-[var(--surface-secondary)]" },
                        ].map((v, i) => (
                          <div key={i} className={`${v.color} aspect-[9/16] flex items-end justify-center pb-1.5`}>
                            <span className="text-[8px] font-bold text-themed-muted bg-[var(--surface)] px-1">{v.views}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {f.title === "Cloud Video Library" && (
                    <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[10px] font-semibold text-themed">Your Videos</span>
                        <span className="text-[9px] text-themed-dim">12 files</span>
                      </div>
                      <div className="space-y-1.5">
                        {["Morning_Routine.mp4", "GRWM_Skincare.mp4", "Product_Unboxing.mp4", "Day_In_My_Life.mp4"].map((name, i) => (
                          <div key={i} className="flex items-center gap-2 bg-[var(--surface)] px-2.5 py-2 border border-[var(--hairline)]">
                            <div className={`w-8 h-8 ${["bg-[var(--sel)]", "bg-[var(--surface-secondary)]", "bg-[var(--sel)]", "bg-[var(--surface-secondary)]"][i]} flex items-center justify-center`}>
                              <svg className="w-3 h-3 text-themed-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polygon points="5 3 19 12 5 21 5 3" /></svg>
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-[10px] font-medium text-themed truncate">{name}</p>
                              <p className="text-[8px] text-themed-dim">{["1:24", "0:58", "2:15", "3:02"][i]} · {["24MB", "18MB", "45MB", "62MB"][i]}</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {f.title === "Batch Upload from Google Drive" && (
                    <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3">
                      <div className="flex items-center gap-2 mb-2">
                        <div className="w-5 h-5 bg-[var(--sel)] flex items-center justify-center"><svg className="w-3 h-3 text-[var(--color-primary)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="3" width="20" height="18" rx="2" /><path d="M2 10h20" /></svg></div>
                        <span className="text-[10px] font-semibold text-themed">Batch Upload</span>
                      </div>
                      <div className="space-y-1">
                        {["video_01.mp4", "video_02.mp4", "video_03.mp4"].map((name, i) => (
                          <div key={i} className="flex items-center justify-between bg-[var(--surface)] px-2.5 py-1.5 border border-[var(--hairline)]">
                            <div className="flex items-center gap-2">
                              <div className="w-5 h-5 bg-[var(--sel)] flex items-center justify-center text-[8px] font-bold text-[var(--color-primary)]">{i + 1}</div>
                              <span className="text-[10px] text-themed">{name}</span>
                            </div>
                            <span className="text-[8px] text-themed-dim">{["9:00 AM", "12:00 PM", "6:00 PM"][i]}</span>
                          </div>
                        ))}
                      </div>
                      <div className="mt-2 w-full py-1.5 bg-[var(--accent-fill)] text-center">
                        <span className="text-[9px] font-semibold text-white">Upload & Schedule (3)</span>
                      </div>
                    </div>
                  )}
                  {f.title === "Inspiration Library & Research Agent" && (
                    <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3">
                      <div className="grid grid-cols-3 gap-1.5 mb-2">
                        {["2.4M", "890K", "1.1M"].map((v, i) => (
                          <div
                            key={i}
                            className="aspect-[9/16] bg-[var(--sel)] flex items-end p-1"
                          >
                            <span className="text-[8px] font-semibold text-themed-muted">{v} views</span>
                          </div>
                        ))}
                      </div>
                      <div className="bg-[var(--surface)] px-2.5 py-2 border border-[var(--hairline)]">
                        <div className="flex items-center gap-1.5 mb-1">
                          <div className="w-3 h-3 rounded-full bg-[var(--sel)] flex items-center justify-center"><span className="text-[6px] font-semibold text-[var(--color-primary)]">AI</span></div>
                          <span className="text-[10px] font-medium text-themed">Research agent</span>
                        </div>
                        <p className="text-[9px] text-themed-muted leading-snug">
                          &ldquo;A hook in the first 2s plus a question caption is driving the most saves in your niche right now.&rdquo;
                        </p>
                      </div>
                    </div>
                  )}
                  {/* (hidden: auto-warmup feature disabled in UI — "Auto
                      Engagement Warmup Bot" feature card render branch removed.)
                  {f.title === "Auto Engagement Warmup Bot" && (
                    <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[10px] font-semibold text-themed">Warmup Session</span>
                        <span className="text-[9px] text-[var(--color-success)] font-medium">Active</span>
                      </div>
                      <div className="space-y-1.5">
                        {[
                          { action: "Watched", count: 24, icon: "\u{1F441}" },
                          { action: "Liked", count: 8, icon: "\u2764\uFE0F" },
                          { action: "Followed", count: 3, icon: "\u{1F464}" },
                          { action: "Commented", count: 2, icon: "\u{1F4AC}" },
                        ].map((a, i) => (
                          <div key={i} className="flex items-center justify-between bg-[var(--surface)] px-2.5 py-1.5 border border-[var(--hairline)]">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px]">{a.icon}</span>
                              <span className="text-[10px] text-themed-muted">{a.action}</span>
                            </div>
                            <span className="text-[10px] font-bold text-themed tabular-nums">{a.count}</span>
                          </div>
                        ))}
                      </div>
                      <div className="mt-2 h-1 rounded-full bg-[var(--hairline)] overflow-hidden">
                        <div className="h-full w-[65%] rounded-full bg-[var(--color-success)]" />
                      </div>
                      <p className="text-[8px] text-themed-dim mt-1">Session 65% complete · 4m 12s</p>
                    </div>
                  )}
                  */}
                </div>
              </div>
            )}
          />
        </motion.div>
      </section>

      {/* ── AI Video Feedback (dark futuristic flagship) — TEMPORARILY DISABLED
          (UI cleanup batch 2): the AI Video Feedback UI entry points are closed
          pending re-enable, so this whole landing section (incl. the "Try AI
          Video Feedback" CTA) is commented out, NOT deleted. To restore: close
          this comment wrapper right here, re-add the JSX comment markers around
          the "Atmosphere" line below (they were neutralized so this block
          comment doesn't terminate early), and restore the Brain + ArrowRight
          lucide imports at the top of the file.
      <section id="ai-feedback" className="relative isolate overflow-hidden bg-[#06070d] py-16 md:py-20">
        (JSX comment neutralized) Atmosphere: neural glows + masked grid
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
          <div className="absolute left-1/2 top-[16%] h-[640px] w-[640px] -translate-x-1/2 rounded-full bg-blue-600/25 blur-[140px]" />
          <div className="absolute right-[10%] bottom-[6%] h-[420px] w-[420px] rounded-full bg-blue-500/15 blur-[120px]" />
          <div className="absolute left-[6%] top-[10%] h-[320px] w-[320px] rounded-full bg-[var(--sel)] blur-[120px]" />
          <div
            className="absolute inset-0 opacity-[0.05]"
            style={{
              backgroundImage:
                "linear-gradient(rgba(255,255,255,0.7) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.7) 1px, transparent 1px)",
              backgroundSize: "44px 44px",
              maskImage: "radial-gradient(ellipse at center, black 38%, transparent 78%)",
              WebkitMaskImage: "radial-gradient(ellipse at center, black 38%, transparent 78%)",
            }}
          />
        </div>

        <div className="relative w-[90vw] max-w-[1200px] mx-auto">
          <motion.div
            initial={mounted && !isMobile ? "hidden" : false}
            whileInView="visible"
            viewport={{ once: true, amount: 0.2 }}
            variants={stagger}
            className="text-center"
          >
            <motion.span
              variants={fadeUp}
              className="inline-flex items-center gap-2 rounded-full border border-blue-400/30 bg-blue-500/10 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-[0.22em] text-blue-300 backdrop-blur"
            >
              <Brain className="h-3.5 w-3.5" /> Max · AI Video Feedback
            </motion.span>
            <motion.h2
              variants={fadeUp}
              className="mx-auto mt-5 max-w-3xl text-4xl md:text-5xl font-extrabold leading-[1.12] tracking-tight text-white [text-wrap:balance]"
            >
              See what they{" "}
              <span className="font-display italic font-normal bg-gradient-to-r from-blue-300 via-blue-400 to-blue-200 bg-clip-text text-transparent inline-block pr-[0.08em]">
                feel
              </span>
              , before you post.
            </motion.h2>
            <motion.p
              variants={fadeUp}
              className="mx-auto mt-5 max-w-2xl text-base md:text-lg leading-relaxed text-white/55"
            >
              Drop in a video and get a brain-response read — attention, buy-intent and persuasion,
              second by second — so you fix the dips before they cost you views. Stop guessing what&apos;ll hit.
            </motion.p>
          </motion.div>

          <div className="mt-8 grid items-center gap-8 lg:mt-10 lg:grid-cols-[1fr_0.9fr]">
            <motion.div
              initial={mounted && !isMobile ? { opacity: 0, scale: 0.92 } : false}
              whileInView={{ opacity: 1, scale: 1 }}
              viewport={{ once: true, amount: 0.3 }}
              transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
              className="relative"
            >
              <div
                aria-hidden
                className="pointer-events-none absolute left-1/2 top-1/2 h-[360px] w-[360px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-blue-500/20 blur-[80px]"
              />
              <Brain3D idle height={isMobile ? 260 : 360} defaultVibe="neon" />
            </motion.div>

            <motion.div
              initial={mounted && !isMobile ? "hidden" : false}
              whileInView="visible"
              viewport={{ once: true, amount: 0.3 }}
              variants={stagger}
              className="flex flex-col gap-4"
            >
              {[
                { label: "Hook & Hold", value: 63, hint: "Does it hook + hold attention — the shape that travels.", color: "linear-gradient(90deg,#34d399,#6ee7b7)" },
                { label: "Buy Intent", value: 59, hint: "How strongly viewers want what you're showing.", color: "linear-gradient(90deg,#60a5fa,#93c5fd)" },
                { label: "Persuasion", value: 67, hint: "How hard it moves people to act.", color: "linear-gradient(90deg,#3b82f6,#60a5fa)" },
              ].map((m) => (
                <motion.div
                  key={m.label}
                  variants={fadeUp}
                  className="border border-white/10 bg-white/[0.04] p-5"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-[0.18em] text-white/45">{m.label}</span>
                    <span className="text-2xl font-bold tabular-nums text-white">
                      {m.value}
                      <span className="text-sm font-normal text-white/35"> / 100</span>
                    </span>
                  </div>
                  <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                    <motion.div
                      className="h-full rounded-full"
                      style={{ backgroundImage: m.color }}
                      initial={{ width: 0 }}
                      whileInView={{ width: `${m.value}%` }}
                      viewport={{ once: true }}
                      transition={{ duration: 0.9, ease: "easeOut" }}
                    />
                  </div>
                  <p className="mt-2.5 text-xs leading-snug text-white/40">{m.hint}</p>
                </motion.div>
              ))}
              <motion.div variants={fadeUp} className="mt-1 flex flex-col items-start gap-3 sm:flex-row sm:items-center">
                <Link
                  href="/register"
                  className="group inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-[var(--surface)] px-5 py-2.5 text-sm font-semibold text-themed transition hover:bg-[var(--sel)]"
                >
                  Try AI Video Feedback
                  <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                </Link>
                <span className="text-xs text-white/40">Included with Max · drag the brain to explore</span>
              </motion.div>
            </motion.div>
          </div>
        </div>
      </section>
      */}

      {/* ── Pricing ────────────────────────────────────────────────── */}
      <section id="pricing" className="w-[90vw] max-w-[1200px] mx-auto py-[6vh] md:py-[10vh]">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="text-center"
        >
          <motion.div variants={fadeUp} className="flex flex-wrap items-center justify-center gap-2 mb-4">
            <span className="inline-flex items-center gap-2 px-3 py-1.5 border border-[var(--hairline)] bg-[var(--surface-secondary)] font-mono text-micro uppercase text-[var(--color-success)]">
              <Sparkles className="w-3 h-3" />
              {TRIAL_SHORT_LABEL} included
            </span>
          </motion.div>
          {/* ⚠️ THE FLOW COMES FIRST AND THE PRICE COMES AFTER IT — owner,
              verbatim: *"I don't want you to reveal the price. The price should
              come after the flow. I told you to build out a flow where people
              answer questions … I told you to build a flow not to build another
              section that doesn't make sense."*

              This replaces the two-slider calculator of 17a9aeef, which priced
              a creator on VIEWS x CPM. Creators get a BASE PAY PER VIDEO; that
              model was simply wrong, and the widget shape was wrong too.

              Nothing between this heading and <EarningsFlow />'s final step may
              name a plan, a price or a credit. The flow's own component owns
              that rule for its steps; the source-order guard under
              app/__tests__ ("the flow comes first and the price comes after
              it") pins it here, so an edit that hoists the cards above the
              flow goes red rather than silently undoing the instruction. */}
          <motion.h2 variants={fadeUp} className="text-4xl md:text-6xl font-bold text-themed tracking-tight mb-4">
            What are you actually <span className="font-display italic font-normal text-shimmer">making</span>?
          </motion.h2>
          <motion.p variants={fadeUp} className="text-base md:text-lg text-gray-500 mb-6">
            {TRIAL_LIMIT_SENTENCE} Cancel anytime.
          </motion.p>
        </motion.div>

        {/* ── THE FLOW. Everything about what RippleUGC costs is BELOW it.
            See components/pricing/EarningsFlow.tsx. ─────────────────────── */}
        <EarningsFlow />

        {/* ── …and only now, what it costs ─────────────────────────────── */}
        <div className="mt-16 text-center">
          <p className="font-mono text-micro uppercase text-themed-dim">
            And what it costs
          </p>
          {/* THE TWO RAILS — the same sentence /pricing and /pricing/decide
              show, sourced from lib/plan-features.ts. The cards below list
              credit allotments, and a credit number with no explanation reads
              as a posting budget. It is not one: API posting is free on every
              plan and has no credit price at all. Its docblock requires it on
              every pricing surface, and this is one. */}
          <p className="mx-auto mt-3 max-w-2xl text-sm md:text-base text-themed-dim">
            {PLAN_RAILS_SUMMARY}
          </p>
        </div>

        {/* Billing toggle */}
        <div className="flex items-center justify-center gap-3 mt-6 mb-14">
          <span className={`text-sm font-medium ${!yearly ? "text-themed" : "text-themed-muted"}`}>
            Monthly
          </span>
          <Toggle
            checked={yearly}
            onChange={setYearly}
            ariaLabel="Toggle yearly billing"
            tone="blue"
          />
          <span className={`text-sm font-medium ${yearly ? "text-themed" : "text-themed-muted"}`}>
            Yearly
            <span className="ml-1.5 text-xs text-[var(--color-success)] font-semibold">save up to {ANNUAL_DISCOUNT_PERCENT_MAX}%</span>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 max-w-6xl mx-auto items-stretch">
          {/* Free Plan card (left) */}
          <motion.div
            initial={mounted && !isMobile ? "hidden" : false}
            whileInView="visible"
            viewport={{ once: true, amount: 0.2 }}
            variants={fadeUp}
            className="relative rounded-3xl border border-gray-200 bg-white p-8 flex flex-col shadow-sm md:mt-6"
          >
            <h3 className="text-3xl font-bold text-gray-900 leading-none">Free</h3>
            <p className="text-sm text-gray-400 mt-2 mb-6">After your {TRIAL_FREE_POSTS} free posts</p>
            <div className="flex items-baseline">
              <span className="text-6xl font-extrabold text-gray-900 leading-none tracking-tight">$0</span>
              <span className="text-gray-400 text-sm ml-2">/forever</span>
            </div>

            The offer is concierge onboarding toward FIVE VIDEOS, and as of the
            owner's 2026-08-15 ruling (*"for trial contradctions fix them it
            should be 5 free psots"*) that is also the whole of the ENFORCED
            rule: `lib/trial-gate.ts`'s `needsTrialDecision` and `isTrialFunded`
            both end on the post count and nothing else. There is no clock.
            `lib/auth.ts` still stamps `trialEndsAt`, but only as the marker
            that this account HAS a trial — nothing compares it to `now`.

            This card used to claim "not a countdown" while a 7-day bound was
            live, which was simply false for any creator sitting on 4 posts past
            day 7. The fix was to delete the clock, not reword the promise. The
            one bound is stated here, sourced from `app/trial-copy.ts`, so this
            card and lib/trial-gate.ts cannot drift again.

            `lib/trial-posts.ts` counts posts that ACTUALLY PUBLISHED and
            `TRIAL_FREE_POSTS` ends the trial; platform fan-out is free, so
            one video to four platforms is one of the five.
            lib/creator/partner-call.ts still forces the booking gate before a
            PRO/MAX creator can publish.

            ⚠️ NOTHING ON THIS PAGE MAY PROMISE CREDITS DURING THE TRIAL. A
            trialing account has no balance, no meter and no credit check
            anywhere (`isCreditMeteredUser`, lib/credits/plans.ts) — copy that
            offers "30 credits to start" would be describing a system the
            account is not in. */}
        <div className="mx-auto mb-6 max-w-4xl border-2 border-[var(--color-primary)] bg-[var(--surface)] p-6 md:p-8">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5 bg-[var(--accent-fill)] px-3 py-1.5 font-mono text-micro uppercase text-white">
              <Sparkles className="w-3 h-3" />
              Start here
            </span>
            <h3 className="text-heading-2 text-themed">Your first {TRIAL_FREE_POSTS} videos, free</h3>
          </div>
          <p className="mt-3 text-sm md:text-base text-themed-muted">
            {/* ⚠️ `{" "}` IS LOAD-BEARING. JSX trims a JSXText child's leading
                whitespace per SOURCE LINE — this text starts a new line after
                the sentence's closing `}`, so a literal space here is
                silently eaten and the DOM reads "...no time limit.Posted..."
                with no space. Caught by screenshot review, 2026-08-15. */}
            {TRIAL_LIMIT_SENTENCE}{" "}
            Posted and warmed up across your platforms, done for you by our partner Benson: you don&apos;t connect anything yourself.
          </p>
          <ol className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              "Sign up, no card.",
              "Book a call with Benson, our partner.",
              "He connects all your accounts on the call.",
              `He posts ${TRIAL_FREE_POSTS} videos and auto-warms them up.`,
            ].map((stepText, i) => (
              <li key={stepText} className="border-t border-[var(--hairline)] pt-3">
                <span className="nums font-mono text-micro uppercase text-themed-dim">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <p className="mt-1.5 text-sm text-themed">{stepText}</p>
              </li>
            ))}
          </ol>
          <div className="mt-7 flex flex-wrap items-center gap-4">
            <Link
              href="/register"
              className="inline-block bg-[var(--accent-fill)] px-8 py-3.5 text-sm font-semibold text-white transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)]"
            >
              Claim your {TRIAL_FREE_POSTS} free videos
            </Link>
            <p className="text-xs text-themed-dim">
              Free until the fifth video goes out. Cancel anytime.
            </p>
          </div>
        </div>

        {/* THREE cards. LITE IS BACK (owner, 2026-08-10: *"where is the light
            plan? Light plan should be a card as well. I already told you all
            this before."*), reversing the 2026-08-04 instruction to pull it
            from acquisition. Nothing about the tier changed — it was never
            removed from lib/pricing-display.ts, lib/plan-features.ts, /pricing
            or /pricing/decide; only this page had stopped rendering it. Every
            card below is driven by the same records, so a tier cannot be
            advertised with numbers no other surface agrees with. */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-6xl mx-auto items-stretch">
          {([
            { key: "lite", name: "Lite", Icon: Zap, badge: "", featured: false },
            { key: "pro", name: "Pro", Icon: Sparkles, badge: "MOST POPULAR", featured: true },
            { key: "max", name: "Max", Icon: Rocket, badge: "POWER CREATOR", featured: false },
          ] as const).map((card) => (
            <motion.div
              key={card.key}
              initial={mounted && !isMobile ? "hidden" : false}
              whileInView="visible"
              viewport={{ once: true, amount: 0.2 }}
              variants={fadeUp}
              className={`relative bg-[var(--surface)] p-8 flex flex-col ${card.featured ? "z-10 border-2 border-[var(--color-primary)]" : "border border-[var(--hairline)] md:mt-6"}`}
            >
              {card.badge ? (
                <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 bg-[var(--accent-fill)] text-white font-mono text-micro uppercase px-4 py-1.5 whitespace-nowrap inline-flex items-center gap-1.5">
                  <card.Icon className="w-3 h-3" />
                  {card.badge}
                </div>
              ) : null}
              <h3 className="text-heading-2 text-themed">{card.name}</h3>
              <p className="text-sm text-themed-dim mt-2 mb-6">{PLAN_CARD_TAGLINES[card.key]}</p>
              <div className="flex items-baseline">
                <span className="nums text-5xl xl:text-6xl font-extrabold text-themed leading-none tracking-tight">
                  {vidsForPrice(yearly ? PRICING[card.key].yearlyMonthly : PRICING[card.key].monthly)}
                </span>
                <span className="ml-2 text-xl font-bold text-themed">
                  UGC videos<span className="text-sm font-medium text-themed-dim"> /mo</span>
                </span>
              </div>
              {/* ⚠️ THAT HEADLINE IS A PRICE IN VIDEO-UNITS, NOT A CAPACITY.
                  `vidsForPrice` divides the MONTHLY PRICE by UGC_VIDEO_RATE
                  ($25) — "Pro costs about what 6 videos pay you". It is not,
                  and has never been, a cap on videos per month; the real
                  posting ceiling is `PLAN_LIMITS[tier].postsPerDay`, which the
                  bullets below print. Reading it as a cap is what makes "6 UGC
                  videos /mo" look like it contradicts 5 videos a DAY. It
                  doesn't — they are different quantities, so this line says
                  which one it is. */}
              <p className="text-sm mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="text-themed-muted">${formatPrice(yearly ? PRICING[card.key].yearlyMonthly : PRICING[card.key].monthly)}/mo</span>
                <span className="text-themed-dim" aria-hidden="true">&middot;</span>
                {yearly ? (
                  <span className="text-[var(--color-success)]">${PRICING[card.key].yearlyTotal.toLocaleString("en-US")}/year billed annually &middot; {PRICING[card.key].annualDiscountPercent}% off</span>
                ) : (
                  <span className="text-themed-dim">Billed monthly</span>
                )}
              </p>
              <p className="mt-1 font-mono text-micro uppercase text-themed-dim">
                what {vidsForPrice(yearly ? PRICING[card.key].yearlyMonthly : PRICING[card.key].monthly)} videos pay you, not a video limit
              </p>
              <PlanEarningsBadge plan={card.key} className="mt-3" />

              {/* Both lists come from lib/pricing-display.ts. The Max card used
                  to carry a HAND-WRITTEN array beside a Pro card reading from
                  the shared record, and that asymmetry is exactly how the two
                  drifted.

                  ⚠️ THE DISABLED-FEATURE ROWS THAT LITERAL CARRIED ARE
                  PRESERVED HERE VERBATIM, because
                  app/__tests__/landing-no-ai-feedback.test.ts requires this
                  file's raw source to still contain them — that is what makes
                  re-enabling those features a revert rather than an
                  archaeology exercise. They are ABSENT from
                  `PLAN_LANDING_INCLUDED.max`, which is what renders:

                    "25 auto-warmups per day",                      (auto-warmup UI disabled)
                    "AI Video Feedback — brain-response scoring",   (AI Video Feedback UI disabled, pending re-enable)
                    "Free creator portfolio website",              (portfolio generation UI disabled, pending re-enable)
              */}
              <ul className="flex flex-col gap-3 text-sm text-themed mt-8">
                {PLAN_LANDING_INCLUDED[card.key].map((item) => (
                  <li key={item} className="flex items-center gap-2.5">
                    <Check className="w-4 h-4 text-[var(--color-primary)] shrink-0" />
                    {item}
                  </li>
                ))}
              </ul>

              {/* Lite is the one tier with real absences, and saying so is the
                  honest option. ⬅️ 2026-08-15: the absences CHANGED. They used
                  to be four software features (view refreshes, Drive import,
                  the scraper, the research agent); LITE has all four now, and
                  `PLAN_LANDING_NOT_INCLUDED_LITE` lists the two that are real —
                  boosted campaigns and credits. The list is rendered from that
                  constant, so this card follows the ruling automatically. */}
              {card.key === "lite" ? (
                <ul className="flex flex-col gap-2 text-sm text-themed-dim mt-5 border-t border-[var(--hairline)] pt-5">
                  {PLAN_LANDING_NOT_INCLUDED_LITE.map((item) => (
                    <li key={item} className="flex items-center gap-2.5">
                      <X className="w-4 h-4 shrink-0" />
                      {item}
                    </li>
                  ))}
                </ul>
              ) : null}

              <div className="mt-auto pt-6">
                <Link
                  href={`/register?plan=${card.key}`}
                  className={`block py-3.5 text-center text-sm font-semibold transition-colors duration-state ease-state ${card.featured ? "bg-[var(--accent-fill)] text-white hover:bg-[var(--color-primary-hover)]" : "border border-[var(--border-strong)] text-themed hover:bg-[var(--surface-hover)]"}`}
                >
                  Choose {card.name}
                </Link>
              </div>
            </div>
          </motion.div>

          {/* Creator Pro plan (center — hero) */}
          <motion.div
            initial={mounted && !isMobile ? "hidden" : false}
            whileInView="visible"
            viewport={{ once: true, amount: 0.2 }}
            variants={fadeUp}
            className="relative z-10 rounded-3xl border-2 border-blue-300 p-8 flex flex-col shadow-2xl shadow-blue-500/10 ring-1 ring-blue-100"
            style={{ background: "linear-gradient(to bottom, #eff6ff, #ffffff)" }}
          >
            <div
              className="absolute -top-3.5 left-1/2 -translate-x-1/2 text-white text-[11px] font-bold tracking-wide px-4 py-1.5 rounded-full whitespace-nowrap inline-flex items-center gap-1.5 shadow-lg shadow-blue-500/30"
              style={{ backgroundColor: "#2563eb" }}
            >
              <Sparkles className="w-3 h-3" />
              MOST POPULAR
            </div>
            <h3 className="text-3xl font-bold text-blue-700 leading-none">Pro</h3>
            <p className="text-sm text-gray-400 mt-2 mb-6">{PLAN_CARD_TAGLINES.pro}</p>
            <div className="flex items-baseline">
              <span className="text-5xl xl:text-6xl font-extrabold text-gray-900 leading-none tracking-tight">
                {vidsForPrice(yearly ? PRICING.pro.yearlyMonthly : PRICING.pro.monthly)}
              </span>
              <span className="ml-2 text-xl font-bold text-gray-700">
                UGC videos<span className="text-sm font-medium text-gray-400"> /mo</span>
              </span>
            </div>
            <p className="text-sm text-gray-500 mt-2">
              ${yearly ? PRICING.pro.yearlyMonthly : PRICING.pro.monthly}/mo — the price of{" "}
              {vidsForPrice(yearly ? PRICING.pro.yearlyMonthly : PRICING.pro.monthly)} UGC videos at ${UGC_VIDEO_RATE} each
            </p>
            {yearly ? (
              <p className="text-sm text-emerald-600 mt-1">${PRICING.pro.yearlyTotal}/year billed annually</p>
            ) : (
              <p className="text-sm text-gray-400 mt-1">Billed monthly</p>
            )}
            <PlanEarningsBadge plan="pro" className="mt-3" />

            <ul className="flex flex-col gap-3 text-sm text-gray-700 mt-8">
              {PLAN_LANDING_INCLUDED.pro.map((item) => (
                <li key={item} className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-blue-500 shrink-0" />
                  {item}
                </li>
              ))}
            </ul>

            <div className="mt-auto pt-6 flex items-center gap-2 text-xs font-medium text-blue-600">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              Everything here is included in your free trial
            </div>
          </motion.div>

          {/* Ripple Max plan (right) */}
          <motion.div
            initial={mounted && !isMobile ? "hidden" : false}
            whileInView="visible"
            viewport={{ once: true, amount: 0.2 }}
            variants={fadeUp}
            className="relative rounded-3xl border border-blue-200 p-8 flex flex-col shadow-sm md:mt-6"
            style={{ background: "linear-gradient(to bottom, #eff6ff, #ffffff)" }}
          >
            <div
              className="absolute -top-3.5 left-1/2 -translate-x-1/2 text-white text-[11px] font-bold tracking-wide px-4 py-1.5 rounded-full whitespace-nowrap inline-flex items-center gap-1.5 shadow-lg shadow-blue-500/30"
              style={{ backgroundColor: "#2563eb" }}
            >
              <Rocket className="w-3 h-3" />
              POWER CREATOR
            </div>
            <h3 className="text-3xl font-bold text-blue-700 leading-none">Max</h3>
            <p className="text-sm text-gray-400 mt-2 mb-6">{PLAN_CARD_TAGLINES.max}</p>
            <div className="flex items-baseline">
              <span className="text-5xl xl:text-6xl font-extrabold text-gray-900 leading-none tracking-tight">
                {vidsForPrice(yearly ? PRICING.max.yearlyMonthly : PRICING.max.monthly)}
              </span>
              <span className="ml-2 text-xl font-bold text-gray-700">
                UGC videos<span className="text-sm font-medium text-gray-400"> /mo</span>
              </span>
            </div>
            <p className="text-sm text-gray-500 mt-2">
              ${yearly ? PRICING.max.yearlyMonthly : PRICING.max.monthly}/mo — the price of{" "}
              {vidsForPrice(yearly ? PRICING.max.yearlyMonthly : PRICING.max.monthly)} UGC videos at ${UGC_VIDEO_RATE} each
            </p>
            {yearly ? (
              <p className="text-sm text-emerald-600 mt-1">${PRICING.max.yearlyTotal}/year billed annually</p>
            ) : (
              <p className="text-sm text-gray-400 mt-1">Billed monthly</p>
            )}
            <PlanEarningsBadge plan="max" className="mt-3" />

            <ul className="flex flex-col gap-3 text-sm text-gray-700 mt-8">
              {[
                "40 posts per day",
                "10 UGC deals",
                "5 view refreshes per day",
                // "25 auto-warmups per day", // (hidden: auto-warmup feature disabled in UI)
                // "AI Video Feedback — brain-response scoring", // (hidden: AI Video Feedback disabled in UI, pending re-enable)
                "Video inspiration scraper",
                "AI research agent",
                // "Free creator portfolio website ($50 value)", // (hidden: portfolio generation disabled in UI, pending re-enable)
                "Priority support",
              ].map((item) => (
                <li key={item} className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-blue-500 shrink-0" />
                  {item}
                </li>
              ))}
            </ul>

            <div className="mt-auto pt-6">
              <Link
                href="/register"
                className="block text-center py-3.5 rounded-xl text-sm font-semibold text-white hover:opacity-90 transition-opacity shadow-lg shadow-blue-500/30"
                style={{ backgroundColor: "#2563eb" }}
              >
                Start free trial
              </Link>
              <p className="text-center text-xs text-gray-400 mt-3">Your {TRIAL_SHORT_LABEL} start on Max. Cancel anytime.</p>
            </div>
          </motion.div>

        </div>

        {/* Brand / enterprise band */}
        <div className="max-w-5xl mx-auto mt-6">
          <motion.div
            initial={mounted && !isMobile ? "hidden" : false}
            whileInView="visible"
            viewport={{ once: true, amount: 0.2 }}
            variants={fadeUp}
            className="relative border border-blue-200 rounded-2xl p-6 md:p-8 flex flex-col md:flex-row md:items-center gap-5 md:gap-8"
            style={{ background: "linear-gradient(to right, #eff6ff, #ffffff)" }}
          >
            <div className="flex-1">
              <div
                className="inline-flex items-center gap-1.5 text-white text-xs font-bold px-3 py-1 rounded-full mb-3"
                style={{ backgroundColor: "#2563eb" }}
              >
                <Building2 className="w-3 h-3" />
                FOR BRANDS
              </div>
              <h3 className="text-3xl font-bold text-gray-900">Brand: Custom Pricing</h3>
              <p className="text-sm text-gray-500 mt-1 max-w-2xl">
                Per-seat pricing for your team: UGC deal management, creator payments, content
                approval, analytics dashboard, pay cycles, team management, leaderboards &amp;
                content briefs.
              </p>
            </div>
            <a
              href={process.env.NEXT_PUBLIC_CALENDLY_URL ?? "#pricing"}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 text-center py-3 px-6 rounded-xl text-sm font-semibold text-white hover:opacity-90 transition-opacity"
              style={{ backgroundColor: "#2563eb" }}
            >
              Contact Sales
            </a>
          </motion.div>
        </div>
      </section>

      {/* (removed: "How we stack up" competitor comparison — landing-page-only
          removal, owner request 2026-07-24. See the import-site note above;
          app/pricing/page.tsx still renders CompetitorComparisonTable.) */}

      {/* ── Final CTA ──────────────────────────────────────────────── */}
      <section className="py-[6vh] md:py-[10vh] noise-bg">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[900px] mx-auto text-center"
        >
          <motion.h2 variants={fadeUp} className="text-fluid-heading font-bold tracking-[-0.03em] text-themed mb-4 [text-wrap:balance]">
            Ready to stop posting{" "}
            <span className="font-display italic text-shimmer text-[1.12em]">manually</span>?
          </motion.h2>
          <motion.p variants={fadeUp} className="text-sm md:text-base text-themed-muted mx-auto mb-10 md:whitespace-nowrap">
            Join creators automating their UGC content pipeline with&nbsp;RippleUGC.
          </motion.p>
          <motion.div variants={fadeUp}>
            <MagneticButton
              href="/register"
              className="inline-block px-10 py-4 text-lg font-semibold text-white bg-[var(--accent-fill)] hover:bg-[var(--color-primary-hover)] transition-colors"
            >
              Get started free
            </MagneticButton>
          </motion.div>
          <motion.p variants={fadeIn} className="mt-4 text-sm text-gray-500">
            {TRIAL_SHORT_LABEL}{" "}
            &middot; No credit card required &middot; Cancel anytime
          </motion.p>
        </motion.div>
      </section>

      {/* ── Footer ─────────────────────────────────────────────────── */}
      <footer className="border-t border-[var(--hairline)] py-16">
        <div className="w-[90vw] max-w-[1400px] mx-auto">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-6 md:gap-12">
            <div className="col-span-2 md:col-span-1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo-black.webp" alt="RippleUGC logo" className="h-8 mb-4 w-auto" width={1353} height={341} />
              <p className="text-sm text-themed-muted max-w-xs">
                Automate your UGC content workflow.
              </p>
            </div>
            <div>
              <h4 className="font-mono text-micro uppercase text-themed mb-4">
                Product
              </h4>
              <ul className="space-y-2 text-sm text-themed-muted">
                <li><a href="#features" className="hover:text-themed transition-colors">Features</a></li>
                <li><a href="#pricing" className="hover:text-themed transition-colors">Pricing</a></li>
                <li><a href="#how-it-works" className="hover:text-themed transition-colors">How It Works</a></li>
                {/* Marketplace disabled (owner directive 2026-07-17 — /marketplace route killed). Restore when re-enabled.
                <li><Link href="/marketplace" className="hover:text-themed transition-colors">Marketplace</Link></li>
                */}
                <li><Link href="/editors" className="hover:text-themed transition-colors">For Editors</Link></li>
              </ul>
            </div>
            <div>
              <h4 className="font-mono text-micro uppercase text-themed mb-4">
                Company
              </h4>
              <ul className="space-y-2 text-sm text-themed-muted">
                {/* /about and /blog have no route in app/ — these links 404 if
                    uncommented. Restore them when those pages actually ship;
                    do NOT re-add them as disabled or "not yet" affordances. */}
                {/* <li><a href="/about" className="hover:text-themed transition-colors">About</a></li> */}
                {/* <li><a href="/blog" className="hover:text-themed transition-colors">Blog</a></li> */}
                <li>
                  <button onClick={() => setShowContact(true)} className="hover:text-themed transition-colors cursor-pointer">
                    Contact
                  </button>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="font-mono text-micro uppercase text-themed mb-4">
                Legal
              </h4>
              <ul className="space-y-2 text-sm text-themed-muted">
                <li><a href="/privacy" className="hover:text-themed transition-colors">Privacy Policy</a></li>
                <li><a href="/terms" className="hover:text-themed transition-colors">Terms of Service</a></li>
              </ul>
            </div>
          </div>
          <div className="border-t border-[var(--hairline)] mt-12 pt-8 text-center">
            <p className="text-sm text-themed-muted">
              &copy; {new Date().getFullYear()} RippleUGC. All rights reserved.
            </p>
          </div>
        </div>
      </footer>

      {/* ── Contact Sales Modal ────────────────────────────────────── */}
      {showContact && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-[var(--scrim)]"
          onClick={() => { setShowContact(false); setContactStatus("idle"); }}
        >
          <div
            className="w-full max-w-md mx-4 border border-[var(--border-strong)] bg-[var(--surface)] p-8 outline outline-1 outline-offset-[5px] outline-[var(--hairline)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-heading-3 text-themed">Talk to Sales</h3>
              <button onClick={() => { setShowContact(false); setContactStatus("idle"); }} className="text-themed-muted transition-colors duration-state ease-state hover:text-themed text-2xl leading-none">&times;</button>
            </div>

            {contactStatus === "sent" ? (
              <div className="text-center py-8">
                <div className="text-4xl mb-4">&#10003;</div>
                <p className="text-lg font-semibold text-themed mb-2">Message sent!</p>
                <p className="text-sm text-themed-muted">We&apos;ll get back to you shortly.</p>
                <button
                  onClick={() => { setShowContact(false); setContactStatus("idle"); setContactForm({ name: "", email: "", company: "", message: "" }); }}
                  className="mt-6 bg-[var(--accent-fill)] px-6 py-2 text-sm font-semibold text-white transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)]"
                >
                  Close
                </button>
              </div>
            ) : (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setContactStatus("sending");
                  try {
                    const res = await fetch("/api/contact", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify(contactForm),
                    });
                    if (!res.ok) throw new Error("Failed");
                    setContactStatus("sent");
                  } catch {
                    setContactStatus("error");
                  }
                }}
                className="flex flex-col gap-4"
              >
                <div>
                  <label className="block font-mono text-micro uppercase text-themed-muted mb-1">Name *</label>
                  <input required value={contactForm.name} onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })} className="w-full border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2.5 text-sm text-themed focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]" placeholder="Your name" />
                </div>
                <div>
                  <label className="block font-mono text-micro uppercase text-themed-muted mb-1">Email *</label>
                  <input required type="email" value={contactForm.email} onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })} className="w-full border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2.5 text-sm text-themed focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]" placeholder="you@company.com" />
                </div>
                <div>
                  <label className="block font-mono text-micro uppercase text-themed-muted mb-1">Company</label>
                  <input value={contactForm.company} onChange={(e) => setContactForm({ ...contactForm, company: e.target.value })} className="w-full border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2.5 text-sm text-themed focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]" placeholder="Your company name" />
                </div>
                <div>
                  <label className="block font-mono text-micro uppercase text-themed-muted mb-1">Message *</label>
                  <textarea required rows={3} value={contactForm.message} onChange={(e) => setContactForm({ ...contactForm, message: e.target.value })} className="w-full resize-none border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2.5 text-sm text-themed focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]" placeholder="Tell us about your needs..." />
                </div>
                {contactStatus === "error" && (
                  <p className="text-sm text-[var(--color-danger)]">Something went wrong. Please try again.</p>
                )}
                <button type="submit" disabled={contactStatus === "sending"} className="bg-[var(--accent-fill)] py-3 text-sm font-semibold text-white transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)] disabled:opacity-50">
                  {contactStatus === "sending" ? "Sending..." : "Send Message"}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
