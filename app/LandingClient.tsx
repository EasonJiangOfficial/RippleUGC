"use client";

import Link from "next/link";
import { TRIAL_FREE_POSTS } from "@/app/trial-copy";
import dynamic from "next/dynamic";

// Draggable 3D brain (react-three-fiber) — client-only, no SSR. Powers the
// dark "AI Video Feedback" landing section.
const Brain3D = dynamic(() => import("@/components/sapient/Brain3D"), {
  ssr: false,
  loading: () => (
    <div className="mx-auto h-[420px] w-full max-w-[460px] animate-pulse rounded-3xl bg-white/[0.03]" />
  ),
});
import { useEffect, useState, useRef, useCallback } from "react";
import { useTheme } from "@/lib/theme-context";
// (removed: the "How we stack up" competitor comparison section — owner
// request 2026-07-24, LANDING PAGE ONLY. components/CompetitorComparisonTable
// stays in the tree and is still imported/rendered by app/pricing/page.tsx;
// do not delete it.)
import { InteractiveDemo } from "@/components/landing/InteractiveDemo";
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
  ArrowUp,
  // Brain, // (disabled: AI Video Feedback landing section commented out)
  // ArrowRight, // (disabled: AI Video Feedback landing section commented out)
} from "lucide-react";
import { useInView } from "framer-motion";
import { Toggle } from "@/components/ui/Toggle";
import { PRICING, EARNINGS_ASSUMPTIONS, computePlanEarnings, vidsForPrice, formatPrice, ANNUAL_DISCOUNT_PERCENT_MAX } from "@/lib/pricing-display";
// The plan prose moved into the `landing` namespace (the `plan.*` / `trial.*`
// fragment). These helpers read it through the SAME `t`, so there is still one
// shared source per tier and no per-card literal can come back.
import { planTagline, planIncludedDelta, planInheritLine, planNotIncludedLite, TRIAL_VARS } from "@/lib/i18n/en/landing/pricing";
import { EarningsFlow, NAV_HEIGHT_PX } from "@/components/pricing/EarningsFlow";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";
import {
  computePersonalizedPlanProjection,
  type EarningsFlowInput,
} from "@/lib/landing/earnings-flow";
import { isStale, readAnswers } from "@/components/pricing/flow/storage";
import {
  EditorDirection,
  EditorLocaleProvider,
  useEditorT,
} from "@/lib/i18n/useEditorLocale";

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

/* ─── Social icon SVG paths — all blue shades ─────────────────── */
const SOCIAL_ICONS = [
  { // Heart
    path: "M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z",
    color: "#3b82f6", fill: true,
  },
  { // Comment bubble
    path: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
    color: "#60a5fa", fill: true,
  },
  { // Share/repost
    path: "M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8 M16 6l-4-4-4 4 M12 2v13",
    color: "#2563eb", fill: false,
  },
  { // Send
    path: "M22 2L11 13 M22 2l-7 20-4-9-9-4z",
    color: "#93c5fd", fill: false,
  },
  { // Bookmark
    path: "M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z",
    color: "#1d4ed8", fill: true,
  },
  { // Eye/view
    path: "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    color: "#38bdf8", fill: false,
  },
  { // Thumbs up
    path: "M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3H14zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3",
    color: "#7dd3fc", fill: false,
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
      className="absolute top-0 inset-x-0 pointer-events-none overflow-hidden"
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
        {/* Reflection/glow under the image */}
        <div
          className="absolute -bottom-8 inset-x-[10%] h-32 rounded-full blur-3xl opacity-20"
          style={{ background: "linear-gradient(90deg, #93c5fd, #3b82f6, #1d4ed8)" }}
        />
        {imgErr ? (
          <ImgPlaceholder
            label={placeholder}
            className="w-full rounded-2xl aspect-video border border-gray-200"
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={placeholder}
            className="w-full rounded-2xl shadow-2xl shadow-gray-400/30 border border-gray-200 relative z-10"
            width={1200}
            height={722}
            onError={() => setImgErr(true)}
          />
        )}
      </motion.div>
    </motion.div>
  );
}

/* ─── Glow-follow CTA button ──────────────────────────────────── */
function HeroCTA() {
  const t = useEditorT("landing");
  const btnRef = useRef<HTMLAnchorElement>(null);
  const [glowPos, setGlowPos] = useState({ x: 50, y: 50 });

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (!btnRef.current) return;
    const rect = btnRef.current.getBoundingClientRect();
    setGlowPos({
      x: ((e.clientX - rect.left) / rect.width) * 100,
      y: ((e.clientY - rect.top) / rect.height) * 100,
    });
  }, []);

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, delay: 0.35, ease: [0.25, 0.4, 0.25, 1] }}
    >
      <MagneticButton
        href="/register"
        className="group mt-7 relative inline-block px-8 py-4 text-base font-bold text-white bg-gray-900 rounded-xl overflow-hidden transition-shadow hover:shadow-lg hover:shadow-gray-900/20"
      >
        {/* Radial glow that follows cursor */}
        <span
          className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none"
          style={{
            background: `radial-gradient(circle 80px at ${glowPos.x}% ${glowPos.y}%, rgba(255,255,255,0.15), transparent)`,
          }}
        />
        <span className="relative z-10 flex items-center gap-2">
          {t("hero.cta")}
          {/* The glyph points the way the reader reads, so it turns for Urdu. */}
          <span className="inline-block transition-transform duration-200 group-hover:translate-x-1 rtl:rotate-180">
            &rarr;
          </span>
        </span>
      </MagneticButton>
    </motion.div>
  );
}

/* ─── Morphing hero word ─────────────────────────────────────────── */
// The catalogue KEYS, not the words. The words themselves live in
// lib/i18n/en/landing/page.ts under `hero.morph1..4`.
const MORPH_WORD_KEYS = [
  "hero.morph1",
  "hero.morph2",
  "hero.morph3",
  "hero.morph4",
] as const;
function MorphingWord() {
  const t = useEditorT("landing");
  const [index, setIndex] = useState(0);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState<number | undefined>(undefined);

  useEffect(() => {
    const interval = setInterval(() => {
      setIndex((i) => (i + 1) % MORPH_WORD_KEYS.length);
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
      className="inline-block relative font-display italic text-[1.12em] me-[0.28em] align-baseline overflow-visible"
      style={{ width: width ? `${width}px` : "auto", transition: "width 0.35s cubic-bezier(0.25, 0.4, 0.25, 1)" }}
    >
      {/* Hidden measurer — renders current word offscreen to get its width */}
      <span ref={measureRef} className="invisible absolute whitespace-nowrap" aria-hidden="true">
        {t(MORPH_WORD_KEYS[index])}
      </span>
      <AnimatePresence mode="popLayout">
        <motion.span
          key={MORPH_WORD_KEYS[index]}
          initial={{ opacity: 0, y: 30, filter: "blur(8px)" }}
          animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
          exit={{ opacity: 0, y: -30, filter: "blur(8px)" }}
          transition={{ duration: 0.35, ease: [0.25, 0.4, 0.25, 1] }}
          className="absolute start-0 top-0 text-shimmer whitespace-nowrap"
        >
          {t(MORPH_WORD_KEYS[index])}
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

  // `dir="ltr"` because the content is a NUMBER with a currency prefix: an RTL
  // paragraph would otherwise push the `$` to the far side of the figure. Only
  // digits and symbols ever go in here; the translated unit ("hrs") is rendered
  // as a SIBLING, outside this isolate.
  return <span ref={ref} dir="ltr">{prefix}{display}{suffix}</span>;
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
      <div className="absolute inset-0 bg-gray-200 rounded-full" />
      {/* Animated fill */}
      <div
        ref={fillRef}
        className="absolute inset-0 rounded-full origin-left"
        style={{
          background: "linear-gradient(90deg, #93c5fd, #3b82f6, #1d4ed8)",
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
// "Editing" and "Warming Up Account" used to carry a `comingSoon: true` flag
// rendered as a 9px "Coming Soon" label UNDER the green "Automated" check —
// one row claiming both "included and automated" and "not available yet".
// Owner, 2026-08-08, with a screenshot of this exact strip: "in v2 remove
// commign soon from everything". The flag, its render guard and the label are
// gone from BOTH copies of this list (the desktop const below and the mobile
// compact timeline further down); they stay "Automated" like the other four.
// Guarded by __tests__/design/no-coming-soon.test.ts, which is derived from
// the tree so no new file can reintroduce the string either.
const TIMELINE_STEPS = [
  { step: "Finding Inspiration", icon: Sparkles, automated: true },
  { step: "Filming", icon: Play, automated: false },
  { step: "Editing", icon: LayoutGrid, automated: true },
  { step: "Warming Up Account", icon: Zap, automated: true },
  { step: "Posting", icon: CloudUpload, automated: true, note: "Doesn't affect views" },
  { step: "Tracking Payment", icon: DollarSign, automated: true },
];

/**
 * The English `step:` literal above is the JOIN KEY into the catalogue, not the
 * copy that renders. It stays English, byte for byte, because
 * app/__tests__/landing-workflow-strip-coming-soon.test.ts pins both step lists
 * verbatim to prove the retired `comingSoon` flag has not come back. Keying the
 * arrays in place would have broken that guard and bought nothing.
 */
const TIMELINE_STEP_KEYS = {
  "Finding Inspiration": "workflow.step.inspiration",
  Filming: "workflow.step.filming",
  Editing: "workflow.step.editing",
  "Warming Up Account": "workflow.step.warmup",
  Posting: "workflow.step.posting",
  "Tracking Payment": "workflow.step.payment",
} as const;

function ScrollTimeline() {
  const t = useEditorT("landing");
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

          if (active && step.automated) {
            node.style.backgroundColor = "#ecfdf5";
            node.style.borderColor = "#a7f3d0";
            node.style.color = "#059669";
            label.style.opacity = "1";
            if (tag) { tag.style.transform = "scale(1)"; tag.style.opacity = "1"; }
          } else if (active && !step.automated) {
            node.style.backgroundColor = "#ffffff";
            node.style.borderColor = "#e5e7eb";
            node.style.color = "#9ca3af";
            label.style.opacity = "1";
            if (tag) { tag.style.transform = "scale(1)"; tag.style.opacity = "1"; }
          } else {
            node.style.backgroundColor = "#f9fafb";
            node.style.borderColor = "#e5e7eb";
            node.style.color = "#d1d5db";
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
      <div className="absolute top-[32px] inset-x-0 h-0.5 bg-gray-200 z-0" />
      {/* Animated fill */}
      <div
        ref={fillRef}
        // `origin-left` has no logical form and needs none: it anchors a
        // scroll-driven scaleX fill, which grows with SCROLL PROGRESS rather
        // than with reading direction.
        className="absolute top-[32px] inset-x-0 h-0.5 z-[1] origin-left"
        style={{
          background: "linear-gradient(90deg, #93c5fd, #3b82f6, #1d4ed8)",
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
                className="w-16 h-16 rounded-2xl flex items-center justify-center mb-3 border-2 bg-gray-50 border-gray-200 text-gray-300"
                style={{ transition: "all 0.4s ease" }}
              >
                <Icon className="w-6 h-6" />
              </div>
              <div
                ref={(el) => { labelRefs.current[i] = el; }}
                style={{ opacity: 0.4, transition: "opacity 0.4s ease" }}
              >
                <p className={`text-sm font-medium mb-1.5 ${item.automated ? "text-gray-900" : "text-gray-500"}`}>{t(TIMELINE_STEP_KEYS[item.step as keyof typeof TIMELINE_STEP_KEYS])}</p>
                {item.automated ? (
                  <span
                    ref={(el) => { tagRefs.current[i] = el; }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-semibold"
                    style={{ transform: "scale(0)", opacity: 0, transition: "transform 0.5s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.3s ease" }}
                  ><Check className="w-3 h-3" />{t("workflow.tagAutomated")}</span>
                ) : (
                  <span
                    ref={(el) => { tagRefs.current[i] = el; }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-gray-100 text-gray-500 text-[10px] font-medium"
                    style={{ transform: "scale(0)", opacity: 0, transition: "transform 0.5s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.3s ease" }}
                  >{t("workflow.tagYou")}</span>
                )}
                {"note" in item && item.note ? (
                  <p className="mt-1.5 text-[10px] text-gray-500">{t("workflow.postingNote")}</p>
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
          <div key={f.id}>{renderCard(f, i)}</div>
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
          // This track is driven by a JS `translateX()` whose maths
          // (`plOffset`, `maxTranslate`, the spotlight at `viewW * 0.45`) is
          // measured from the physical left edge. The lead-in padding must sit
          // on the same side as that origin or the first card starts
          // off-screen; flipping it means flipping the scroll maths too, which
          // is a carousel rewrite rather than a class swap.
          className="flex gap-[2vw] pl-[10vw] items-stretch" /* rtl-physical-ok: lead-in for a JS translateX carousel measured from the physical left */
          style={{ willChange: "transform" }}
        >
          {features.map((f, i) => (
            <div
              key={f.id}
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
      <path ref={blueLineRef} d="M40,120 C80,115 120,110 160,105 S240,90 280,70 S340,60 380,55" stroke="#3b82f6" strokeWidth="2" fill="none" strokeLinecap="round" />
      <path ref={blueFillRef} d="M40,120 C80,115 120,110 160,105 S240,90 280,70 S340,60 380,55 V160 H40 Z" fill="url(#blueGrad)" style={{ opacity: ready ? 0 : 0.15 }} />
      <path ref={amberLineRef} d="M40,130 C80,125 120,115 160,95 S240,60 280,40 S340,30 380,35" stroke="#f59e0b" strokeWidth="2" fill="none" strokeLinecap="round" />
      <path ref={amberFillRef} d="M40,130 C80,125 120,115 160,95 S240,60 280,40 S340,30 380,35 V160 H40 Z" fill="url(#amberGrad)" style={{ opacity: ready ? 0 : 0.15 }} />
      <defs>
        <linearGradient id="blueGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#3b82f6" /><stop offset="100%" stopColor="#3b82f6" stopOpacity="0" /></linearGradient>
        <linearGradient id="amberGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#f59e0b" /><stop offset="100%" stopColor="#f59e0b" stopOpacity="0" /></linearGradient>
      </defs>
    </svg>
  );
}

/* ─── Small feature card data ───────────────────────────────────── */
/**
 * ⚠️ THIS IS DATA, SO AN AST SCAN OF THE JSX NEVER SAW IT. The titles, the
 * descriptions and the image `placeholder`s are all read by a human, so they
 * are catalogue KEYS here and resolved with `t()` at the render site.
 *
 * `id` replaces `title` as the identity: the carousel keys its React children
 * on it AND its per-card mock illustration is chosen by it, and neither may
 * depend on a string that changes with the reader's language.
 */
const smallFeatures = [
  {
    id: "calendar",
    icon: LayoutGrid,
    titleKey: "more.calendar.title",
    descKey: "more.calendar.desc",
    image: "/features/content-calendar.webp",
    placeholderKey: "more.calendar.placeholder",
    iconBg: "bg-blue-50",
    iconColor: "text-blue-600",
  },
  {
    id: "scraper",
    icon: Sparkles,
    titleKey: "more.scraper.title",
    descKey: "more.scraper.desc",
    image: "/features/inspiration-scraper.webp",
    placeholderKey: "more.scraper.placeholder",
    iconBg: "bg-amber-50",
    iconColor: "text-amber-600",
  },
  {
    id: "library",
    icon: CloudUpload,
    titleKey: "more.library.title",
    descKey: "more.library.desc",
    image: "/features/video-library.webp",
    placeholderKey: "more.library.placeholder",
    iconBg: "bg-emerald-50",
    iconColor: "text-emerald-600",
  },
  {
    id: "batch",
    icon: Layers,
    titleKey: "more.batch.title",
    descKey: "more.batch.desc",
    image: "/features/batch-upload.webp",
    placeholderKey: "more.batch.placeholder",
    iconBg: "bg-blue-50",
    iconColor: "text-blue-600",
  },
  {
    id: "inspiration",
    icon: Library,
    titleKey: "more.inspiration.title",
    descKey: "more.inspiration.desc",
    image: "/features/inspiration-scraper.webp",
    placeholderKey: "more.inspiration.placeholder",
    iconBg: "bg-blue-50",
    iconColor: "text-blue-600",
  },
] as const;

/* ─── Brand logos ──────────────────────────────────────────────── */
// i18n-exempt: brand names. A logo's `alt` is the company's own name, which is
// the same string in Hindi, Tagalog, Urdu and Indonesian.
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
          ? "bg-slate-800/50 text-slate-400"
          : "bg-gray-100 border border-gray-200 text-gray-500"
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
/**
 * THE LANDING PAGE, IN THE READER'S LANGUAGE.
 *
 * Owner, 2026-08-31: *"also have it on the landing page nav bar too to
 * translate the landing page"*. This is the SAME mechanism the editor
 * workspace uses — one provider, one catalogue, one `useEditorT` — mounted a
 * third time. Nothing about a second i18n system exists.
 *
 * ⚠️ THE SELECTOR IS GONE FROM THIS PAGE; THE PROVIDER IS NOT, AND THAT IS
 * NOT AN OVERSIGHT. Owner, 2026-09-01: *"I wante the language selector more on
 * the editing page not on the main landing page"*, then *"move it over"*. The
 * CONTROL moved to `/editing`. What stays is this provider, because:
 *
 *   · `LandingPageBody` and the three components it mounts (`InteractiveDemo`,
 *     `EarningsFlow`, `PlanEarningsBadge`) all call `useEditorT`. Without the
 *     provider every one of them silently falls back to English, and the four
 *     landing catalogues that were written on 2026-08-31 become dead files.
 *   · `EditorDirection` is what makes an Urdu reader's landing page read right
 *     to left, and it is the ONLY direction mechanism.
 *   · The store is `localStorage["ripple.editor.locale"]`, shared with
 *     `/editing` and `/become-editor`. So somebody who picks Urdu on the
 *     editing page still lands on an Urdu marketing page. Removing the
 *     provider would have thrown that away to delete four lines.
 *
 * ⚠️ `persist={false}` IS MANDATORY HERE, AND IT IS NOT A PREFERENCE.
 * A visitor to the marketing site has no account, and `/api/editor/locale`
 * sits behind the editor gate in middleware.ts: a GET would 403 and a PATCH
 * would 403-then-ROLL-BACK, so the selector would visibly snap back to English
 * the moment anyone used it. With the flag off, `localStorage` under
 * `ripple.editor.locale` IS the store — the SAME key `/become-editor` writes,
 * so somebody who picks Urdu on this page is still reading Urdu when they open
 * the application form, and still in Urdu on their first workspace load (until
 * the database, which then has a row, wins).
 *
 * `EditorDirection` puts `dir`, `lang` and the `locale-ur` Nastaliq class on
 * `<html>` while this page is mounted, and restores them on unmount. It is the
 * ONE direction mechanism; do not add a second.
 */
export default function LandingPage() {
  return (
    <EditorLocaleProvider persist={false}>
      <EditorDirection>
        <LandingPageBody />
      </EditorDirection>
    </EditorLocaleProvider>
  );
}

function LandingPageBody() {
  const t = useEditorT("landing");
  const { setTheme } = useTheme();
  // Prevent scroll-in animations from firing during initial hydration
  const [mounted, setMounted] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    setMounted(true);
    setIsMobile(window.innerWidth < 768);
  }, []);
  const [yearly, setYearly] = useState(true);
  /**
   * THE VISITOR'S OWN ANSWERS, once they finish the typeform — `null` until
   * then, and `null` again after Start over.
   *
   * ⚠️ THE STATE LIVES HERE, NOT INSIDE `<EarningsFlow />`. The cards are in
   * this file and the flow is a component; without a contract between them the
   * cards would have to reach into the flow's internals. The flow exposes
   * `onComplete(answers)` / `onReset()` and this holds the result, which is the
   * whole of the coupling.
   *
   * Restored from `localStorage` after mount, never during the first client
   * render — reading storage during render is a hydration mismatch. The
   * visible consequence is one frame of the generic badges before the
   * personalised ones appear, which is accepted.
   */
  const [flowAnswers, setFlowAnswers] = useState<EarningsFlowInput | null>(null);
  /**
   * ═══ THE FORM AND THE CARDS ARE ONE SECTION, SO THEY BOOT TOGETHER ══════
   *
   * ⚠️ THIS IS THE DEFECT THE OWNER REPORTED A THIRD TIME (2026-09-03):
   * *"When I scroll down from the type form on the landing page, I see the
   * cards. I see the pricing cards. That should not be happening. I should
   * only see it after the form has been done."*
   *
   * The gate below (`flowAnswers ? cards : the locked band`) was never broken.
   * What was broken is that a RETURNING visitor with fresh saved answers had
   * `flowAnswers` restored from `localStorage` on mount — which correctly
   * unlocked the cards — while `<EarningsFlow />` was mounted with no props at
   * all and so opened on QUESTION ONE. So the screen showed an unanswered
   * form with a fully priced set of cards under it: the two halves of one
   * section disagreeing about whether the form was done.
   *
   * `undefined` here means "we have not read storage yet". The flow does not
   * mount until we have, because `initialAnswers` / `startOnReveal` are read
   * ONCE at its mount; setting them later would leave it on question one.
   * The section is far below the fold, so the one frame costs nothing visible.
   */
  const [flowBoot, setFlowBoot] = useState<
    { answers: EarningsFlowInput; startOnReveal: true } | { startOnReveal: false } | undefined
  >(undefined);
  useEffect(() => {
    const saved = readAnswers();
    // ⚠️ STALE ANSWERS ARE NOT SHOWN AS CURRENT. Over 90 days old and the
    // badges stay generic until the visitor re-runs the flow, rather than
    // presenting a projection from a job they may no longer have — so a stale
    // set boots the form at question one and keeps the cards locked, which is
    // the same state a first-time visitor gets.
    if (saved && !isStale(saved.answeredAt)) {
      setFlowAnswers(saved.answers);
      setFlowBoot({ answers: saved.answers, startOnReveal: true });
      return;
    }
    setFlowBoot({ startOnReveal: false });
  }, []);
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
    <div className="min-h-screen text-gray-900 bg-white">
      {/* ── SECTION 1: Nav (scroll-aware) ────────────────────────── */}
      <nav
        className={`fixed top-0 inset-x-0 z-50 flex items-center justify-between px-6 h-14 transition-all duration-300 ${
          navScrolled
            ? "bg-white/80 backdrop-blur-xl border-b border-gray-200 shadow-sm"
            : "bg-transparent border-b border-transparent"
        }`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {/* i18n-exempt: brand name — the product's own name is its alt text. */}
        <img src="/logo-black.webp" alt="RippleUGC logo" className="h-7 w-auto" width={1353} height={341} />

        {/* `left-1/2 -translate-x-1/2` is the centring idiom, not a side. */}
        <div className="hidden md:flex items-center gap-7 text-control text-gray-500 absolute left-1/2 -translate-x-1/2" /* rtl-physical-ok: left-1/2 + -translate-x-1/2 is horizontal centring, direction-independent */>
          <a href="#features" className="hover:text-gray-900 transition-colors">
            {t("nav.features")}
          </a>
          <a href="#how-it-works" className="hover:text-gray-900 transition-colors">
            {t("nav.howItWorks")}
          </a>
          <a href="#pricing" className="hover:text-gray-900 transition-colors">
            {t("nav.pricing")}
          </a>
          {/* Marketplace disabled (owner directive 2026-07-17 — /marketplace route killed). Restore this link when the route is re-enabled.
          <Link href="/marketplace" className="hover:text-gray-900 transition-colors">
            Marketplace
          </Link>
          */}
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden md:flex items-center gap-3">
            {/* ⛔ NO LANGUAGE SELECTOR IN THIS NAV. Owner, 2026-09-01: *"I
                wante the language selector more on the editing page not on the
                main landing page"*, then *"move it over"*. It shipped here on
                2026-08-31 and lasted a day.

                ⚠️ THE SLOT IS NOT EMPTY — READ THE `/editors` LINK BELOW
                BEFORE ADDING ANYTHING BACK HERE.

                The reason it reads wrong here: the five locales (en/hi/tl/ur/id)
                were written for EDITORS, who are in Pakistan, India, the
                Philippines and Indonesia. A visitor reading the marketing page
                is not that audience. The control now sits on `/editing`, where
                the translated work actually happens — see the header of
                `components/creator-editing/EditingQueueView.tsx`.

                ⚠️ THE PROVIDER STAYS (see `LandingPage` below). This page and
                the three components it mounts all call `useEditorT`, and the
                language somebody chose on `/editing` or `/become-editor` is in
                the SAME `localStorage` key, so the landing still renders in
                their language. Only the CONTROL moved. */}
            {/* ═══ THE EDITORS' DOOR ═══════════════════════════════════════
                Owner, 2026-09-01: *"add an editors item in the nav bar on the
                landing page to get to the editors landing page"*.

                ⚠️ `/editors`, THE PITCH — NOT `/become-editor`, THE FORM. The
                plural path is the public front door (see the docblock in
                `app/editors/page.tsx`); the application is the step it leads
                to. Pointing the nav at the form skips the pitch, which is the
                only thing that would make somebody fill the form in. And it
                cannot be `/editor` at all: middleware confines that surface to
                accounts that already hold a seat, which no prospect does.

                ⚠️ WHY IT SITS HERE AND NOT IN THE CENTRE GROUP. Features / How
                It Works / Pricing is ONE funnel for ONE audience — the creator
                or brand who will pay. A video editor is a different person
                arriving for a different reason, and dropping their link into
                the middle of that run makes the primary path read as four
                choices instead of three. This right-hand group is already the
                "who are you and what now" group (Sign In, Get Started), so an
                audience switch belongs at its head. It is also the exact slot
                the language selector just vacated, so the nav width is known
                to hold it at every breakpoint. */}
            <Link href="/editors" className="px-3 py-1.5 text-control text-gray-500 hover:text-gray-900 transition-colors">
              {t("nav.forEditors")}
            </Link>
            <Link href="/login" className="px-3 py-1.5 text-control text-gray-500 hover:text-gray-900 transition-colors">
              {t("nav.signIn")}
            </Link>
            <Link
              href="/register"
              className="px-4 py-1.5 text-control font-semibold text-white bg-gray-900 rounded-xl hover:bg-gray-800 transition-colors"
            >
              {t("nav.getStarted")}
            </Link>
          </div>
          <button
            type="button"
            className="md:hidden p-2 text-gray-500 hover:text-gray-900 transition-colors"
            onClick={() => setMobileNavOpen(prev => !prev)}
            aria-label={t("nav.toggleMenu")}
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
            className="fixed top-14 inset-x-0 z-40 bg-white/95 backdrop-blur-xl border-b border-gray-200 md:hidden"
          >
            <div className="flex flex-col px-6 py-4 gap-1">
              <a href="#features" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">{t("nav.features")}</a>
              <a href="#how-it-works" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">{t("nav.howItWorks")}</a>
              <a href="#pricing" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">{t("nav.pricing")}</a>
              {/* Marketplace disabled (owner directive 2026-07-17 — /marketplace route killed). Restore when re-enabled.
              <Link href="/marketplace" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">Marketplace</Link>
              */}
              {/* The divider stays. It used to separate the section links
                  from the language selector; it now separates them from the
                  two account actions, which is the grouping it was always
                  really drawing. No language selector here — see the note in
                  the desktop nav above. */}
              <div className="border-t border-gray-200 my-2" />
              {/* Same audience switch as the desktop nav, in the same place
                  relative to the account actions: below the divider, at the
                  head of the "who are you" group. See the long note there. */}
              <Link href="/editors" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">{t("nav.forEditors")}</Link>
              <Link href="/login" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">{t("nav.signIn")}</Link>
              <Link href="/register" onClick={() => setMobileNavOpen(false)} className="block text-sm font-semibold text-white bg-gray-900 rounded-xl py-2.5 text-center hover:bg-gray-800 transition-colors">{t("nav.getStarted")}</Link>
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
            className="inline-flex items-center gap-2 bg-gray-100 border border-gray-200 px-4 py-1.5 rounded-full text-sm text-gray-600 mb-5"
          >
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            {t("hero.pill")}
          </motion.div>

          {/* Headline — morphing accent word on desktop, static on mobile */}
          <motion.h1
            className="text-4xl md:text-6xl font-extrabold tracking-tight max-w-4xl leading-[1.12] text-gray-900"
          >
            {mounted && isMobile ? (
              <><span className="font-display italic text-shimmer text-[1.12em]">{t("hero.morph1")}</span>{" "}</>
            ) : (
              <MorphingWord />
            )}
            {/* ONE key per visual line, split on whitespace only to drive the
                per-word entrance. A translator reorders inside the line; they
                are never handed a bag of single words. */}
            {t("hero.headlineLine1").split(/\s+/).map((word, i) => (
              <motion.span
                key={word}
                className="inline-block me-[0.28em]"
                initial={mounted && !isMobile ? { opacity: 0, y: 40, filter: "blur(8px)" } : false}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                transition={{ duration: 0.5, delay: 0.15 + i * 0.08, ease: [0.25, 0.4, 0.25, 1] }}
              >
                {word}
              </motion.span>
            ))}
            <br />
            {t("hero.headlineLine2").split(/\s+/).map((word, i) => (
              <motion.span
                key={word}
                className="inline-block me-[0.28em]"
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
            className="mt-4 text-sm md:text-base text-gray-500 max-w-2xl leading-relaxed"
          >
            {t("hero.subhead")}
          </motion.p>

          {/* CTA with glow-follow */}
          <HeroCTA />

          {/* Interactive demo */}
          <InteractiveDemo mouseX={mouseNorm.x} mouseY={mouseNorm.y} onHoverChange={setDemoHovered} />
        </div>
      </section>

      {/* ── SECTION 3: Logo Bar (Auto-Scrolling) ──────────────────── */}
      <section className="py-12 bg-white">
        <motion.p
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={fadeIn}
          className="text-center text-micro text-gray-500 uppercase font-medium mb-8"
        >
          {t("logos.heading")}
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
      <section className="py-[6vh] md:py-[10vh] bg-gray-50 noise-bg">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[1200px] mx-auto flex flex-col"
        >
          <motion.div variants={fadeUp} className="text-center mb-10 md:mb-14">
            <div className="inline-flex items-center gap-2 bg-emerald-50 border border-emerald-100 px-3 py-1 rounded-full text-xs text-emerald-600 uppercase tracking-widest mb-4">
              {t("workflow.eyebrow")}
            </div>
            <h2 className="text-fluid-heading font-bold text-gray-900 mb-4">
              {t("workflow.headingLead")} <span className="font-display italic text-shimmer text-[1.12em]">{t("workflow.headingAccent")}</span>
            </h2>
            <p className="text-gray-500 text-base md:text-lg max-w-2xl mx-auto leading-relaxed">
              {t("workflow.subhead")}
            </p>
          </motion.div>

          {/* ── Mobile: stats row then compact timeline ────────────── */}
          <motion.div variants={fadeUp} className="md:hidden">
            {/* Stats row */}
            <div className="grid grid-cols-3 gap-2">
              <div className="bg-white rounded-xl border border-gray-200 px-2 py-3 text-center shadow-sm">
                <p className="text-lg font-bold text-gray-900"><AnimatedCounter value={5} /> {t("workflow.ofSix")}</p>
                <p className="text-[9px] text-gray-500">{t("workflow.automatedShort")}</p>
              </div>
              <div className="bg-white rounded-xl border border-gray-200 px-2 py-3 text-center shadow-sm">
                <p className="text-lg font-bold text-gray-900"><AnimatedCounter value={maxEarnings.hoursSavedPerMonth} /> {t("workflow.hrs")}</p>
                <p className="text-[9px] text-gray-500">{t("workflow.savedShort")}</p>
              </div>
              <div className="bg-white rounded-xl border border-emerald-200 px-2 py-3 text-center shadow-sm">
                <p className="text-lg font-bold text-emerald-600"><AnimatedCounter value={maxEarnings.monthlyEarnings} prefix="$" suffix="+" /></p>
                <p className="text-[9px] text-gray-500">{t("workflow.extraShort")}</p>
              </div>
            </div>
            <p className="text-[9px] text-gray-400 text-center mt-1.5 mb-6">
              {t("workflow.maxNote", {
                brands: maxEarnings.brands,
                perDay: EARNINGS_ASSUMPTIONS.videosPerBrandPerDay,
              })}
            </p>

            {/* Compact vertical timeline */}
            <div className="relative ps-8">
              {/* Vertical line */}
              <div className="absolute start-[15px] top-2 bottom-2 w-0.5 bg-gray-200" />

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
                      {/* Dot on the line. The old form was `-left-8` plus an
                          inline `translateX(11px)`; CSS has no logical
                          translate, so the offset is folded into ONE logical
                          inset (-32px + 11px) that lands on the rail in both
                          directions. */}
                      <div className={`absolute -start-[21px] w-[9px] h-[9px] rounded-full border-2 ${
                        item.automated ? "border-emerald-400 bg-emerald-100" : "border-gray-300 bg-white"
                      }`} style={{ top: "50%", transform: "translateY(-50%)" }} />
                      <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                        item.automated ? "bg-emerald-50 text-emerald-600" : "bg-gray-50 text-gray-400"
                      }`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="flex flex-col min-w-0">
                        <p className={`text-sm font-medium ${item.automated ? "text-gray-900" : "text-gray-400"}`}>{t(TIMELINE_STEP_KEYS[item.step as keyof typeof TIMELINE_STEP_KEYS])}</p>
                        {"note" in item && item.note ? (
                          <p className="text-[10px] text-gray-500 mt-0.5">{t("workflow.postingNote")}</p>
                        ) : null}
                      </div>
                      {item.automated && <Check className="w-3.5 h-3.5 text-emerald-500 ms-auto shrink-0" />}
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
              <div className="bg-white rounded-2xl border border-gray-200 px-6 py-5 text-center shadow-sm hover:shadow-lg hover:-translate-y-2 transition-all duration-300 conic-border">
                <p className="text-4xl font-bold text-gray-900"><AnimatedCounter value={5} /> {t("workflow.ofSix")}</p>
                <p className="text-sm text-gray-500 mt-1">{t("workflow.stepsAutomated")}</p>
              </div>
              <div className="bg-white rounded-2xl border border-gray-200 px-6 py-5 text-center shadow-sm hover:shadow-lg hover:-translate-y-2 transition-all duration-300 conic-border">
                <p className="text-4xl font-bold text-gray-900"><AnimatedCounter value={maxEarnings.hoursSavedPerMonth} /> {t("workflow.hrs")}</p>
                <p className="text-sm text-gray-500 mt-1">{t("workflow.savedPerMonth")}</p>
              </div>
              <div className="bg-white rounded-2xl border border-emerald-200 px-6 py-5 text-center shadow-sm hover:shadow-lg hover:-translate-y-2 transition-all duration-300 conic-border">
                <p className="text-4xl font-bold text-emerald-600"><AnimatedCounter value={maxEarnings.monthlyEarnings} prefix="$" suffix="+" /></p>
                <p className="text-sm text-gray-500 mt-1">{t("workflow.extraEarning")}</p>
              </div>
            </div>
            {/* ONE key with six tokens, not six fragments: the sentence is
                broken only by numbers, so a translator gets the whole thing. */}
            <p className="text-center text-xs text-gray-400 mt-4 max-w-lg mx-auto">
              {t("workflow.maxEarningsNote", {
                brands: maxEarnings.brands,
                perBrandPerDay: EARNINGS_ASSUMPTIONS.videosPerBrandPerDay,
                perDay: maxEarnings.videosPerDay,
                minutes: EARNINGS_ASSUMPTIONS.minutesSavedPerVideo,
                extraVideos: maxEarnings.extraVideosPerMonth.toLocaleString(),
                pay: EARNINGS_ASSUMPTIONS.payPerVideo,
              })}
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
            <div className="inline-flex items-center gap-2 bg-blue-50 border border-blue-100 px-3 py-1 rounded-full text-xs text-blue-600 uppercase tracking-widest mb-4">
              {t("scheduling.eyebrow")}
            </div>
            <h2 className="text-fluid-heading font-bold text-gray-900 mb-6">
              {t("scheduling.headingLead")} <span className="font-display italic text-shimmer text-[1.12em]">{t("scheduling.headingAccent")}</span>
            </h2>
            <p className="text-gray-500 text-sm md:text-base leading-relaxed mb-8">
              {t("scheduling.body")} <span className="font-medium text-gray-700">{t("scheduling.bodyEmphasis")}</span>.
            </p>
            <ul className="space-y-3">
              {([
                "scheduling.bullet1",
                "scheduling.bullet2",
                "scheduling.bullet3",
                "scheduling.bullet4",
                "scheduling.bullet5",
              ] as const).map((k) => (
                <li key={k} className="flex items-start gap-3 text-gray-600">
                  <Check className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
                  {t(k)}
                </li>
              ))}
            </ul>
          </motion.div>
          <motion.div variants={fadeUp} className="relative hidden md:block h-[580px]">
            {/* Card 1 (back-left): Caption + Script + Hashtags */}
            <ParallaxLayer speed={-0.04} className="absolute start-0 top-0 w-[65%] z-0">
            <div className="bg-white rounded-2xl shadow-xl shadow-gray-200/60 border border-gray-200 p-6 hover:shadow-2xl hover:shadow-gray-300/40 hover:-translate-y-2 transition-all duration-300 conic-border">
              <div className="flex items-center justify-between mb-5">
                <h3 className="text-base font-semibold text-gray-900">{t("scheduling.mock.newPost")}</h3>
                <div className="w-6 h-6 rounded-full bg-gray-100 flex items-center justify-center">
                  <X className="w-3.5 h-3.5 text-gray-400" />
                </div>
              </div>

              {/* Caption */}
              <div className="mb-4">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-gray-500">{t("scheduling.mock.caption")}</label>
                  <span className="text-[10px] text-gray-400">0 / 5000</span>
                </div>
                <p className="text-[10px] text-gray-400 mb-1.5">{t("scheduling.mock.captionHint")}</p>
                <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
                  <p className="text-xs text-gray-400">{t("scheduling.mock.captionPlaceholder")}</p>
                </div>
              </div>

              {/* Script */}
              <div className="mb-4">
                <label className="text-xs font-medium text-gray-500 flex items-center gap-1.5 mb-1.5">
                  <MessageSquare className="w-3 h-3" /> {t("scheduling.mock.script")}
                </label>
                <p className="text-[10px] text-gray-400 mb-1.5">{t("scheduling.mock.scriptHint")}</p>
                <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
                  <p className="text-xs text-gray-400">{t("scheduling.mock.scriptPlaceholder")}</p>
                </div>
              </div>

              {/* Hashtags */}
              <div className="mb-4">
                <label className="text-xs font-medium text-gray-500 flex items-center gap-1.5 mb-1.5">
                  {t("scheduling.mock.hashtags")}
                </label>
                <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
                  {/* i18n-exempt: hashtag strings are posted verbatim. */}
                  <p className="text-xs text-gray-700" dir="ltr">#studying #college #essays #midterms #student</p>
                </div>
                <p className="text-[10px] text-gray-400 mt-1">{t("scheduling.mock.hashtagsHint")}</p>
              </div>

              {/* Video (partial) */}
              <div>
                <label className="text-xs font-medium text-gray-500 flex items-center gap-1.5 mb-1.5">
                  <CalendarDays className="w-3 h-3" /> {t("scheduling.mock.video")}
                </label>
                <div className="flex gap-1 p-0.5 bg-gray-100 rounded-lg w-fit">
                  <span className="px-3 py-1 text-[10px] font-medium rounded-md bg-white text-blue-600 shadow-sm">{t("scheduling.mock.file")}</span>
                  {/* i18n-exempt: brand name (Google Drive). */}
                  <span className="px-3 py-1 text-[10px] font-medium rounded-md text-gray-400">Drive</span>
                </div>
              </div>
            </div>
            </ParallaxLayer>

            {/* Card 2 (front-right): Video + Schedule + Accounts */}
            <ParallaxLayer speed={0.03} className="absolute end-0 top-10 w-[65%] z-10">
            <div className="bg-white rounded-2xl shadow-2xl shadow-gray-300/50 border border-gray-200 p-5 md:p-6 hover:shadow-2xl hover:shadow-gray-300/40 hover:-translate-y-2 transition-all duration-300 conic-border">
              {/* Video upload */}
              <div className="mb-4">
                <label className="text-xs font-medium text-gray-500 flex items-center gap-1.5 mb-1.5">
                  <CalendarDays className="w-3 h-3" /> {t("scheduling.mock.video")}
                </label>
                <div className="flex gap-1 p-0.5 bg-gray-100 rounded-lg w-fit mb-2">
                  <span className="px-3 py-1 text-[10px] font-medium rounded-md bg-white text-blue-600 shadow-sm">{t("scheduling.mock.file")}</span>
                  {/* i18n-exempt: brand name (Google Drive). */}
                  <span className="px-3 py-1 text-[10px] font-medium rounded-md text-gray-400">Drive</span>
                </div>
                <div className="rounded-xl border-2 border-dashed border-gray-200 bg-gray-50 py-6 flex flex-col items-center gap-1">
                  <CloudUpload className="w-5 h-5 text-gray-300" />
                  <p className="text-xs font-medium text-gray-500">{t("scheduling.mock.uploadCta")}</p>
                  <p className="text-[10px] text-gray-400">{t("scheduling.mock.uploadFormats")}</p>
                </div>
              </div>

              {/* Schedule */}
              <div className="mb-4">
                <label className="text-xs font-medium text-gray-500 flex items-center gap-1.5 mb-1.5">
                  <Clock className="w-3 h-3" /> {t("scheduling.mock.schedule")}
                </label>
                <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
                  <p className="text-xs text-gray-700">{t("scheduling.mock.scheduleValue")}</p>
                </div>
              </div>

              {/* Accounts */}
              <div className="mb-4">
                <label className="text-xs font-medium text-gray-500 mb-2 block">{t("scheduling.mock.accounts")}</label>
                <div className="space-y-2">
                  <div className="flex items-center justify-between rounded-xl bg-blue-50 border border-blue-200 px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-gray-900 flex items-center justify-center">
                        <svg className="w-3 h-3 fill-white" viewBox="0 0 448 512"><path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" /></svg>
                      </div>
                      <div dir="ltr">
                        {/* i18n-exempt: social handle. */}
                        <p className="text-xs font-medium text-gray-900">@writingwitheason</p>
                        {/* i18n-exempt: platform name. */}
                        <p className="text-[10px] text-gray-400">TIKTOK</p>
                      </div>
                    </div>
                    <div className="w-5 h-5 rounded-full border-2 border-blue-500 bg-blue-500 flex items-center justify-center">
                      <Check className="w-3 h-3 text-white" />
                    </div>
                  </div>
                  <div className="flex items-center justify-between rounded-xl bg-blue-50 border border-blue-200 px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-blue-600 flex items-center justify-center">
                        <Instagram className="w-3 h-3 text-white" />
                      </div>
                      <div dir="ltr">
                        {/* i18n-exempt: social handle. */}
                        <p className="text-xs font-medium text-gray-900">@writingwitheason</p>
                        {/* i18n-exempt: platform name. */}
                        <p className="text-[10px] text-gray-400">INSTAGRAM</p>
                      </div>
                    </div>
                    <div className="w-5 h-5 rounded-full border-2 border-blue-500 bg-blue-500 flex items-center justify-center">
                      <Check className="w-3 h-3 text-white" />
                    </div>
                  </div>
                </div>
              </div>

              {/* Submit */}
              <div className="w-full py-2.5 rounded-xl bg-gray-100 text-center">
                <span className="text-xs font-semibold text-gray-500">{t("scheduling.mock.submit")}</span>
              </div>
            </div>
            </ParallaxLayer>
          </motion.div>

          {/* Mobile: single card (no overlap) */}
          <motion.div variants={fadeUp} className="md:hidden">
            <div className="bg-white rounded-2xl shadow-xl shadow-gray-200/60 border border-gray-200 p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-base font-semibold text-gray-900">{t("scheduling.mock.newPost")}</h3>
                <div className="w-6 h-6 rounded-full bg-gray-100 flex items-center justify-center">
                  <X className="w-3.5 h-3.5 text-gray-400" />
                </div>
              </div>
              <div className="space-y-3">
                <div>
                  <label className="text-xs font-medium text-gray-500 mb-1 block">{t("scheduling.mock.caption")}</label>
                  <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
                    <p className="text-xs text-gray-400">{t("scheduling.mock.captionPlaceholder")}</p>
                  </div>
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-500 mb-1 block">{t("scheduling.mock.hashtags")}</label>
                  <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
                    {/* i18n-exempt: hashtag strings are posted verbatim. */}
                    <p className="text-xs text-gray-700" dir="ltr">#studying #college #essays #midterms</p>
                  </div>
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-500 mb-1 block flex items-center gap-1.5">
                    <Clock className="w-3 h-3" /> {t("scheduling.mock.schedule")}
                  </label>
                  <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
                    <p className="text-xs text-gray-700">{t("scheduling.mock.scheduleValue")}</p>
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-xs font-medium text-gray-500 block">{t("scheduling.mock.accounts")}</label>
                  <div className="flex items-center justify-between rounded-xl bg-blue-50 border border-blue-200 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-gray-900 flex items-center justify-center">
                        <svg className="w-3 h-3 fill-white" viewBox="0 0 448 512"><path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" /></svg>
                      </div>
                      {/* i18n-exempt: social handle. */}
                      <span className="text-xs font-medium text-gray-900" dir="ltr">@writingwitheason</span>
                    </div>
                    <Check className="w-4 h-4 text-blue-500" />
                  </div>
                  <div className="flex items-center justify-between rounded-xl bg-blue-50 border border-blue-200 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-blue-600 flex items-center justify-center">
                        <Instagram className="w-3 h-3 text-white" />
                      </div>
                      {/* i18n-exempt: social handle. */}
                      <span className="text-xs font-medium text-gray-900" dir="ltr">@writingwitheason</span>
                    </div>
                    <Check className="w-4 h-4 text-blue-500" />
                  </div>
                </div>
                <div className="w-full py-2.5 rounded-xl bg-gray-900 text-center">
                  <span className="text-xs font-semibold text-white">{t("scheduling.mock.schedulePost")}</span>
                </div>
              </div>
            </div>
          </motion.div>
        </motion.div>
      </section>

      {/* ── SOLO 2: Earnings ──────────────────────────────────────── */}
      <section className="py-[6vh] md:py-[10vh] bg-gray-50 noise-bg">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[1400px] mx-auto"
        >
          <motion.div variants={fadeUp} className="text-center mb-12">
            <div className="inline-flex items-center gap-2 bg-amber-50 border border-amber-100 px-3 py-1 rounded-full text-xs text-amber-600 uppercase tracking-widest mb-4">
              {t("earningsSection.eyebrow")}
            </div>
            {/* Three fragments because the shimmer span sits MID-sentence and
                `{token}` substitution cannot produce JSX. Splitting at the span
                is what lets a translator move the emphasised word. */}
            <h2 className="text-fluid-heading font-bold text-gray-900 mb-6">
              {t("earningsSection.headingLead")} <span className="font-display italic text-shimmer text-[1.12em]">{t("earningsSection.headingAccent")}</span> {t("earningsSection.headingTail")}
            </h2>
            <p className="text-gray-500 text-sm md:text-base leading-relaxed max-w-2xl mx-auto">
              {t("earningsSection.subhead")}
            </p>
          </motion.div>
          <motion.div variants={fadeUp}>
            <div className="bg-white rounded-2xl shadow-xl shadow-gray-200/60 border border-gray-200 p-5 md:p-7 w-[80vw] max-w-[1100px] mx-auto hover:shadow-2xl hover:shadow-gray-300/40 hover:-translate-y-2 transition-all duration-300 conic-border">
              {/* Header */}
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h3 className="text-lg font-bold text-gray-900">{t("earningsSection.mock.title")}</h3>
                  <p className="text-xs text-gray-400 mt-0.5">{t("earningsSection.mock.subtitle")}</p>
                </div>
                <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 text-xs text-gray-500">
                  <CloudUpload className="w-3 h-3" /> {t("earningsSection.mock.exportCsv")}
                </div>
              </div>

              {/* Stat cards. The figures are money literals in a mock and stay
                  as they are; only the LABELS are copy. */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
                {([
                  { labelKey: "earningsSection.mock.totalEarned", value: "$1,847.10", icon: DollarSign, color: "text-emerald-500", bg: "bg-emerald-50" },
                  { labelKey: "earningsSection.mock.thisMonth", value: "$625.10", icon: BarChart3, color: "text-blue-500", bg: "bg-blue-50" },
                  { labelKey: "earningsSection.mock.avgPerVideo", value: "$39.30", icon: DollarSign, color: "text-amber-500", bg: "bg-amber-50" },
                  { labelKey: "earningsSection.mock.totalVideos", value: "47", icon: CalendarDays, color: "text-blue-500", bg: "bg-blue-50" },
                ] as const).map((s) => (
                  <div key={s.labelKey} className="rounded-xl border border-gray-100 bg-gray-50/50 p-3 flex items-center gap-3">
                    <div className={`w-8 h-8 rounded-lg ${s.bg} flex items-center justify-center`}>
                      <s.icon className={`w-4 h-4 ${s.color}`} />
                    </div>
                    <div>
                      <p className="text-[10px] text-gray-400">{t(s.labelKey)}</p>
                      <p className="text-sm font-bold text-gray-900" dir="ltr">{s.value}</p>
                    </div>
                  </div>
                ))}
              </div>

              {/* Chart mockup */}
              <div className="rounded-xl border border-gray-100 bg-gray-50/30 p-4">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-gray-400" />
                    <span className="text-sm font-semibold text-gray-700">{t("earningsSection.mock.chartTitle")}</span>
                  </div>
                  <div className="flex gap-0.5 p-0.5 bg-gray-100 rounded-lg">
                    <span className="px-2.5 py-1 text-[10px] font-medium rounded-md text-gray-400">{t("earningsSection.mock.week")}</span>
                    <span className="px-2.5 py-1 text-[10px] font-medium rounded-md bg-white text-blue-600 shadow-sm">{t("earningsSection.mock.month")}</span>
                    <span className="px-2.5 py-1 text-[10px] font-medium rounded-md text-gray-400">{t("earningsSection.mock.year")}</span>
                  </div>
                </div>
                {/* SVG chart lines */}
                <div className="relative h-40 md:h-48">
                  {/* Grid lines */}
                  <div className="absolute inset-0 flex flex-col justify-between">
                    {/* Currency + digits: punctuation, not copy. */}
                    {["$800", "$600", "$400", "$200", "$0"].map((label) => (
                      <div key={label} className="flex items-center gap-2">
                        <span className="text-[9px] text-gray-400 w-7 text-right shrink-0" dir="ltr" /* rtl-physical-ok: y-axis tick labels are right-aligned against the plot area, which the ScrollRevealChart SVG draws left-to-right in both locales */>{label}</span>
                        <div className="flex-1 border-t border-dashed border-gray-200" />
                      </div>
                    ))}
                  </div>
                  {/* Chart lines - scroll-reveal from left to right */}
                  <ScrollRevealChart />
                  {/* X-axis labels */}
                  <div className="absolute bottom-0 left-9 right-0 flex justify-between" /* rtl-physical-ok: x-axis label row, inset past the y-axis gutter of an SVG plot the chart always draws left-to-right */>
                    {([
                      "earningsSection.mock.monthOct",
                      "earningsSection.mock.monthNov",
                      "earningsSection.mock.monthDec",
                      "earningsSection.mock.monthJan",
                      "earningsSection.mock.monthFeb",
                      "earningsSection.mock.monthMar",
                      "earningsSection.mock.monthApr",
                    ] as const).map((m) => (
                      <span key={m} className="text-[9px] text-gray-400">{t(m)}</span>
                    ))}
                  </div>
                </div>
                {/* Legend */}
                <div className="flex items-center gap-5 mt-3">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-blue-500" />
                    <span className="text-[10px] text-gray-500">{t("earningsSection.mock.basePay")}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-amber-500" />
                    <span className="text-[10px] text-gray-500">{t("earningsSection.mock.viewBonus")}</span>
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
          <motion.div variants={fadeUp} className="flex flex-wrap justify-center gap-x-8 gap-y-3 mt-10">
            {([
              "earningsSection.bullet1",
              "earningsSection.bullet2",
              "earningsSection.bullet3",
            ] as const).map((k) => (
              <div key={k} className="flex items-center gap-2 text-gray-600">
                <Check className="w-5 h-5 text-blue-600 shrink-0" />
                <span className="text-sm">{t(k)}</span>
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
            <div className="inline-flex items-center gap-2 bg-emerald-50 border border-emerald-100 px-3 py-1 rounded-full text-xs text-emerald-600 uppercase tracking-widest mb-4">
              {t("dashboard.eyebrow")}
            </div>
            <h2 className="text-fluid-heading font-bold text-gray-900 mb-6">
              {t("dashboard.headingLead")} <span className="font-display italic text-shimmer text-[1.12em]">{t("dashboard.headingAccent")}</span><br />{t("dashboard.headingTail")}
            </h2>
            <p className="text-gray-500 text-sm md:text-base leading-relaxed mb-8">
              {t("dashboard.subhead")}
            </p>
            <ul className="space-y-3">
              {([
                "dashboard.bullet1",
                "dashboard.bullet2",
                "dashboard.bullet3",
              ] as const).map((k) => (
                <li key={k} className="flex items-start gap-3 text-gray-600">
                  <Check className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
                  {t(k)}
                </li>
              ))}
            </ul>
          </motion.div>
          <motion.div variants={fadeUp}>
            <div className="bg-white rounded-2xl shadow-xl shadow-gray-200/60 border border-gray-200 p-4 md:p-5 hover:shadow-2xl hover:shadow-gray-300/40 hover:-translate-y-2 transition-all duration-300 conic-border">
              <div className="grid grid-cols-3 gap-2.5">
                {([
                  { labelKey: "dashboard.mock.totalPosted", value: "847", icon: CheckCircle2, color: "text-emerald-500", bg: "bg-emerald-50" },
                  { labelKey: "dashboard.mock.scheduled", value: "12", icon: CalendarDays, color: "text-blue-500", bg: "bg-blue-50" },
                  { labelKey: "dashboard.mock.totalViews", value: "2,483,219", icon: Eye, color: "text-blue-500", bg: "bg-blue-50" },
                  { labelKey: "dashboard.mock.earnings", value: "$18,725", icon: DollarSign, color: "text-amber-500", bg: "bg-amber-50" },
                  { labelKey: "dashboard.mock.thisWeek", value: "23", icon: BarChart3, color: "text-blue-500", bg: "bg-blue-50" },
                  { labelKey: "dashboard.mock.failed", value: "1", icon: AlertCircle, color: "text-red-400", bg: "bg-red-50" },
                ] as const).map((s) => (
                  <div key={s.labelKey} className="rounded-xl border border-gray-100 bg-gray-50/50 p-3 flex items-center gap-2.5">
                    <div className={`w-7 h-7 rounded-lg ${s.bg} flex items-center justify-center shrink-0`}>
                      <s.icon className={`w-3.5 h-3.5 ${s.color}`} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[9px] text-gray-400 truncate">{t(s.labelKey)}</p>
                      <p className="text-sm font-bold text-gray-900 tabular-nums" dir="ltr">{s.value}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </motion.div>
        </motion.div>
      </section>

      {/* ── SOLO 4: Google Drive Auto-Schedule ─────────────────────── */}
      <section className="py-[6vh] md:py-[10vh] bg-gray-50 noise-bg">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[1400px] mx-auto grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-16 items-center"
        >
          <motion.div variants={fadeUp} className="order-2 lg:order-1 justify-self-start lg:justify-self-auto">
            <ParallaxLayer speed={0.04} className="w-full">
            <div className="relative aspect-[4/5] max-w-md lg:max-w-[480px] hover:-translate-y-2 transition-transform duration-300 rounded-3xl">
              <div className="absolute inset-0 bg-gradient-to-br from-blue-100 to-blue-50 rounded-3xl" />
              <div className="absolute inset-6 bg-white rounded-2xl shadow-lg border border-gray-100 p-6 flex flex-col justify-center conic-border">
                <div className="flex items-center gap-3 mb-6">
                  <div className="w-10 h-10 rounded-control bg-blue-50 flex items-center justify-center">
                    <HardDrive className="w-5 h-5 text-blue-600" />
                  </div>
                  <div>
                    {/* i18n-exempt: brand name (Google Drive). */}
                    <p className="text-sm font-semibold text-gray-900">Google Drive</p>
                    <p className="text-xs text-gray-500">{t("drive.mock.connected")}</p>
                  </div>
                  <div className="ms-auto w-2 h-2 rounded-full bg-emerald-400" />
                </div>
                <div className="space-y-3">
                  {/* i18n-exempt: file names are file names in every language. */}
                  {["Morning_Routine.mp4", "GRWM_Date_Night.mp4", "Product_Review.mp4"].map((name, i) => (
                    <div key={name} className="flex items-center gap-3 p-3 rounded-xl bg-gray-50 border border-gray-100">
                      <div className="w-8 h-8 rounded-lg bg-blue-100 flex items-center justify-center text-xs font-bold text-blue-600">{i + 1}</div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium text-gray-900 truncate" dir="ltr">{name}</p>
                        <p className="text-[10px] text-gray-500">{t("drive.mock.slot", { time: ["9:00 AM", "12:00 PM", "6:00 PM"][i] })}</p>
                      </div>
                      <Check className="w-4 h-4 text-emerald-500" />
                    </div>
                  ))}
                </div>
              </div>
            </div>
            </ParallaxLayer>
          </motion.div>
          <motion.div variants={fadeUp} className="order-1 lg:order-2">
            <div className="inline-flex items-center gap-2 bg-blue-50 border border-blue-100 px-3 py-1 rounded-full text-xs text-blue-600 uppercase tracking-widest mb-4">
              {t("drive.eyebrow")}
            </div>
            <h2 className="text-fluid-heading font-bold text-gray-900 mb-6">
              <span className="block whitespace-nowrap">{t("drive.headingLine1")}</span>
              <span className="block whitespace-nowrap">{t("drive.headingLine2Lead")} <span className="font-display italic text-shimmer text-[1.12em]">{t("drive.headingLine2Accent")}</span></span>
            </h2>
            <p className="text-gray-500 text-sm md:text-base leading-relaxed mb-8">
              {t("drive.subhead")}
            </p>
            <ul className="space-y-3">
              {([
                "drive.bullet1",
                "drive.bullet2",
                "drive.bullet3",
                "drive.bullet4",
              ] as const).map((k) => (
                <li key={k} className="flex items-start gap-3 text-gray-600">
                  <Check className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
                  {t(k)}
                </li>
              ))}
            </ul>
          </motion.div>
        </motion.div>
      </section>

      {/* ════════════════════════════════════════════════════════════════
          SMALL FEATURES CARD GRID
          ════════════════════════════════════════════════════════════════ */}
      <section id="how-it-works" className="py-[6vh] md:py-[10vh] bg-gray-50 noise-bg">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[1400px] mx-auto"
        >
          <motion.div variants={fadeUp} className="text-center mb-16">
            <div className="inline-flex items-center gap-2 bg-gray-100 border border-gray-200 px-3 py-1 rounded-full text-xs text-gray-600 uppercase tracking-widest mb-3">
              {t("more.eyebrow")}
            </div>
            <h2 className="text-fluid-heading font-bold text-gray-900 max-w-3xl mx-auto">
              {t("more.headingLead")} <span className="font-display italic text-shimmer text-[1.12em]">{t("more.headingAccent")}</span> {t("more.headingTail")}
            </h2>
            <p className="mt-3 text-sm md:text-base text-gray-500 max-w-2xl mx-auto">
              {t("more.subhead")}
            </p>
          </motion.div>

          <FeatureCarousel
            features={smallFeatures}
            renderCard={(f) => (
              <div
                className="bg-white border border-gray-200 rounded-2xl hover:shadow-xl hover:shadow-gray-300/40 hover:-translate-y-2 transition-shadow duration-300 flex flex-col conic-border h-full"
              >
                <div className="p-6 flex-shrink-0">
                  <div className={`w-10 h-10 rounded-lg ${f.iconBg} flex items-center justify-center mb-4`}>
                    <f.icon className={`w-5 h-5 ${f.iconColor}`} />
                  </div>
                  <h3 className="text-base font-semibold text-gray-900 mb-2">{t(f.titleKey)}</h3>
                  <p className="text-gray-500 text-sm leading-relaxed">{t(f.descKey)}</p>
                </div>
                <div className="flex-1 px-4 pb-4">
                  {/* Each mock illustration is picked by the card's stable `id`,
                      never by its title. The title is now translated, so a
                      `f.title === "Video Inspiration Scraper"` comparison would
                      silently stop matching in Hindi/Urdu/Tagalog/Indonesian and
                      every mock would vanish. That was a real latent bug, not a
                      cosmetic rename. */}
                  {f.id === "calendar" && (
                    <div className="rounded-xl border border-gray-100 bg-gray-50 p-3 text-[10px]">
                      <div className="flex items-center justify-between mb-2">
                        <span className="font-semibold text-gray-700">{t("more.calendar.monthLabel")}</span>
                        <div className="flex gap-1">
                          <span className="px-1.5 py-0.5 rounded bg-white text-gray-400 border border-gray-200">{t("more.calendar.week")}</span>
                          <span className="px-1.5 py-0.5 rounded bg-blue-600 text-white">{t("more.calendar.month")}</span>
                        </div>
                      </div>
                      <div className="grid grid-cols-7 gap-px bg-gray-200 rounded overflow-hidden">
                        {/* i18n-exempt: single-letter weekday initials in a decorative calendar mock. */}
                        {["M","T","W","T","F","S","S"].map((d,i) => (
                          <div key={i} className="bg-gray-50 py-1 text-center text-[8px] text-gray-400 font-medium">{d}</div>
                        ))}
                        {Array.from({length: 28}, (_, i) => (
                          <div key={i} className={`bg-white py-2 text-center ${i === 7 || i === 14 ? "relative" : ""}`}>
                            <span className="text-gray-500">{i + 1}</span>
                            {(i === 3 || i === 10 || i === 17 || i === 22) && <div className="mx-auto mt-0.5 w-4 h-0.5 rounded-full bg-blue-500" />}
                            {(i === 5 || i === 12 || i === 19) && <div className="mx-auto mt-0.5 w-4 h-0.5 rounded-full bg-blue-300" />}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {f.id === "scraper" && (
                    <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                      <div className="flex items-center gap-2 mb-2">
                        <span className="text-[10px] font-semibold text-gray-700">{t("more.scraper.trending")}</span>
                        {/* i18n-exempt: social handle. */}
                        <span className="text-[9px] text-gray-400" dir="ltr">@competitor</span>
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {[
                          { views: "2.1M", color: "bg-blue-100" },
                          { views: "847K", color: "bg-gray-100" },
                          { views: "1.5M", color: "bg-blue-100" },
                          { views: "523K", color: "bg-amber-100" },
                          { views: "3.2M", color: "bg-emerald-100" },
                          { views: "978K", color: "bg-gray-100" },
                        ].map((v, i) => (
                          <div key={i} className={`${v.color} rounded-lg aspect-[9/16] flex items-end justify-center pb-1.5`}>
                            <span className="text-[8px] font-bold text-gray-600 bg-white/80 px-1 rounded">{v.views}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {f.id === "library" && (
                    <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[10px] font-semibold text-gray-700">{t("more.library.yourVideos")}</span>
                        <span className="text-[9px] text-gray-400">{t("more.library.fileCount", { count: 12 })}</span>
                      </div>
                      <div className="space-y-1.5">
                        {/* i18n-exempt: file names. */}
                        {["Morning_Routine.mp4", "GRWM_Skincare.mp4", "Product_Unboxing.mp4", "Day_In_My_Life.mp4"].map((name, i) => (
                          <div key={i} className="flex items-center gap-2 bg-white rounded-lg px-2.5 py-2 border border-gray-100">
                            <div className={`w-8 h-8 rounded ${["bg-blue-100", "bg-gray-100", "bg-blue-100", "bg-amber-100"][i]} flex items-center justify-center`}>
                              <svg className="w-3 h-3 text-gray-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polygon points="5 3 19 12 5 21 5 3" /></svg>
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-[10px] font-medium text-gray-700 truncate" dir="ltr">{name}</p>
                              <p className="text-[8px] text-gray-400">{["1:24", "0:58", "2:15", "3:02"][i]} · {["24MB", "18MB", "45MB", "62MB"][i]}</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {f.id === "batch" && (
                    <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                      <div className="flex items-center gap-2 mb-2">
                        <div className="w-5 h-5 rounded bg-blue-50 flex items-center justify-center"><svg className="w-3 h-3 text-blue-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="3" width="20" height="18" rx="2" /><path d="M2 10h20" /></svg></div>
                        <span className="text-[10px] font-semibold text-gray-700">{t("more.batch.mockTitle")}</span>
                      </div>
                      <div className="space-y-1">
                        {/* i18n-exempt: file names. */}
                        {["video_01.mp4", "video_02.mp4", "video_03.mp4"].map((name, i) => (
                          <div key={i} className="flex items-center justify-between bg-white rounded-lg px-2.5 py-1.5 border border-gray-100">
                            <div className="flex items-center gap-2">
                              <div className="w-5 h-5 rounded bg-blue-100 flex items-center justify-center text-[8px] font-bold text-blue-600">{i + 1}</div>
                              <span className="text-[10px] text-gray-700" dir="ltr">{name}</span>
                            </div>
                            <span className="text-[8px] text-gray-400">{["9:00 AM", "12:00 PM", "6:00 PM"][i]}</span>
                          </div>
                        ))}
                      </div>
                      <div className="mt-2 w-full py-1.5 rounded-lg bg-blue-600 text-center">
                        <span className="text-[9px] font-semibold text-white">{t("more.batch.uploadCta", { count: 3 })}</span>
                      </div>
                    </div>
                  )}
                  {f.id === "inspiration" && (
                    <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                      <div className="grid grid-cols-3 gap-1.5 mb-2">
                        {["2.4M", "890K", "1.1M"].map((v, i) => (
                          <div
                            key={i}
                            className="aspect-[9/16] rounded-md bg-blue-100 flex items-end p-1"
                          >
                            <span className="text-[8px] font-semibold text-gray-600">{t("more.inspiration.views", { count: v })}</span>
                          </div>
                        ))}
                      </div>
                      <div className="bg-white rounded-lg px-2.5 py-2 border border-gray-100">
                        <div className="flex items-center gap-1.5 mb-1">
                          <div className="w-3 h-3 rounded-full bg-blue-100 flex items-center justify-center"><span className="text-[6px] font-semibold text-blue-600">{t("more.inspiration.aiBadge")}</span></div>
                          <span className="text-[10px] font-medium text-gray-700">{t("more.inspiration.agent")}</span>
                        </div>
                        <p className="text-[9px] text-gray-500 leading-snug">
                          &ldquo;{t("more.inspiration.quote")}&rdquo;
                        </p>
                      </div>
                    </div>
                  )}
                  {/* (hidden: auto-warmup feature disabled in UI — "Auto
                      Engagement Warmup Bot" feature card render branch removed.)
                  {f.title === "Auto Engagement Warmup Bot" && (
                    <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[10px] font-semibold text-gray-700">Warmup Session</span>
                        <span className="text-[9px] text-emerald-500 font-medium">Active</span>
                      </div>
                      <div className="space-y-1.5">
                        {[
                          { action: "Watched", count: 24, icon: "\u{1F441}" },
                          { action: "Liked", count: 8, icon: "\u2764\uFE0F" },
                          { action: "Followed", count: 3, icon: "\u{1F464}" },
                          { action: "Commented", count: 2, icon: "\u{1F4AC}" },
                        ].map((a, i) => (
                          <div key={i} className="flex items-center justify-between bg-white rounded-lg px-2.5 py-1.5 border border-gray-100">
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px]">{a.icon}</span>
                              <span className="text-[10px] text-gray-600">{a.action}</span>
                            </div>
                            <span className="text-[10px] font-bold text-gray-900 tabular-nums">{a.count}</span>
                          </div>
                        ))}
                      </div>
                      <div className="mt-2 h-1 rounded-full bg-gray-200 overflow-hidden">
                        <div className="h-full w-[65%] rounded-full bg-emerald-400" />
                      </div>
                      <p className="text-[8px] text-gray-400 mt-1">Session 65% complete · 4m 12s</p>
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
          <div className="absolute left-[6%] top-[10%] h-[320px] w-[320px] rounded-full bg-blue-600/10 blur-[120px]" />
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
                  className="rounded-2xl border border-white/10 bg-white/[0.04] p-5"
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
                  className="group inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-gray-900 transition hover:bg-blue-50"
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
      {/* ⚠️ THE SECTION NO LONGER CARRIES THE 1200px COLUMN, AND THAT IS THE
          POINT. The typeform stage is FULL BLEED (owner: the question stage
          goes out of the column), and "full viewport" was already false
          HORIZONTALLY while the stage sat inside `w-[90vw] max-w-[1200px]`.
          The clamp moved DOWN onto the two children that still want it — the
          heading and the plans block — rather than being defeated with a
          `100vw` breakout, which would have added a horizontal scrollbar's
          width of overflow on every desktop that shows one. */}
      <section id="pricing" className="py-[6vh] md:py-[10vh]">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="mx-auto w-[90vw] max-w-[1200px] text-center"
        >
          {/* ⬅️ ══ THE EYEBROW PILL WAS HERE AND IS GONE (2026-09-02) ══════
              It read "✨ TRY MAX FREE, POSTED FOR YOU" in a hairline chip above
              the heading. Owner, pointing at it: *"remove this"*.

              ⚠️ THE ELEMENT WENT, NOT ONLY ITS TEXT. An empty flex row with
              `mb-4` would have left a 16px band of nothing between the section
              top and the heading, which is the failure mode this comment
              exists to make obvious. `pricing.trialPill` is deleted from all
              five catalogues.

              ⛔ THE HEADING AND SUBHEAD BELOW STAY. He framed the pill only.

              ⚠️ IT WAS THE LAST TRIAL MENTION ABOVE THE FLOW. See the
              tombstone in lib/i18n/en/landing/page.ts. */}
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
            {t("pricing.headingLead")} <span className="font-display italic font-normal text-shimmer">{t("pricing.headingAccent")}</span>?
          </motion.h2>
          <motion.p variants={fadeUp} className="text-base md:text-lg text-themed-muted mb-8">
            {t("pricing.flowSubhead")}
          </motion.p>
        </motion.div>

        {/* ── THE TYPEFORM STAGE. Everything about what RippleUGC costs is
            BELOW it, in #plans. Full bleed, one question per screen, a
            viewport tall — and NOTHING here touches the scroll position; see
            components/pricing/EarningsFlow.tsx. ────────────────────────── */}
        <div
          id="plan-questions"
          className="mt-10"
          style={{ scrollMarginTop: `${NAV_HEIGHT_PX}px` }}
        >
          {/* ⛔ NOT MOUNTED UNTIL STORAGE HAS BEEN READ. See `flowBoot`: the
              flow reads `initialAnswers` / `startOnReveal` once, at mount, so
              a returning visitor whose answers unlocked the cards would
              otherwise be looking at question one above them. */}
          {flowBoot ? (
            <EarningsFlow
              initialAnswers={
                flowBoot.startOnReveal ? flowBoot.answers : undefined
              }
              startOnReveal={flowBoot.startOnReveal}
              onComplete={setFlowAnswers}
              onReset={() => setFlowAnswers(null)}
            />
          ) : null}
        </div>

        {/* ══ …AND ONLY NOW, WHAT IT COSTS — BEHIND THE FLOW, NOT MERELY
            BELOW IT (2026-09-02) ══════════════════════════════════════════

            Owner, on a screenshot of Lite/Pro/Max fully priced without having
            answered anything: *"I already told you I shouldnt be able to see
            this unless I finish the typeform"*. TWICE — the first time
            (*"what happened to doing the form first before showing cards"*)
            was answered by deleting a "Skip to pricing" button, which closed
            ONE way past the flow. SCROLLING was the other, and scrolling is
            what he found.

            ⚠️ WHY NOTHING WENT RED. The pre-reveal guard
            (components/pricing/__tests__/EarningsFlow.test.tsx, "NO PRICE,
            PLAN NAME OR PLAN COST BEFORE THE REVEAL") renders `<EarningsFlow />`
            ALONE and asserts on ITS six screens; these cards are a sibling in
            this file and were never in the tree it inspected. The page-level
            guard only compared SOURCE ORDER — flow index < cost index < card
            index — which stayed true the whole time, because the cards were
            below the flow and simply always rendered. Nothing defaulted to
            true: `flowAnswers` starts `null` and always did. It was a gap in
            what was asserted, not a broken condition.

            ⚠️ IT IS A CONDITIONAL RENDER, NOT `hidden` OR `opacity-0`. A
            visually hidden card is still read aloud, still tab-stopped and
            still in the served HTML, which would have satisfied the
            screenshot and none of the instruction.

            ⛔ THE SPACE IS NOT LEFT BLANK. The `else` branch is a full-width
            statement band naming the way in, with a real `<a href>` to the
            stage above — so keyboard and screen-reader visitors reach the
            questions and, once `onComplete` fires, the cards mount into the
            accessibility tree like any other content. Nothing here is
            `aria-hidden`.

            ⚠️ CRAWLER COST, ACCEPTED KNOWINGLY. This page is client-rendered
            and the gated branch means LANDING-PAGE HTML NO LONGER CONTAINS A
            PRICE. `/pricing` and `/pricing/decide` are separate routes that
            render their own cards and are UNTOUCHED, so prices remain
            crawlable there — but link previews of `/` lose them. Flagged, not
            traded away silently.

            ⛔ SCOPE: the landing typeform only. Do not carry this gate to
            `/pricing`. ────────────────────────────────────────────────── */}
        <div
          id="plans"
          className="mx-auto w-[90vw] max-w-[1200px]"
          style={{ scrollMarginTop: `${NAV_HEIGHT_PX}px`, scrollSnapAlign: "start" }}
        >
        {flowAnswers ? (
          <>
        <div className="mt-16 text-center">
          <p className="font-mono text-micro uppercase text-themed-dim">
            {t("pricing.costEyebrow")}
          </p>
          {/* THE TWO RAILS — the same sentence /pricing and /pricing/decide
              show, sourced from lib/plan-features.ts. The cards below list
              credit allotments, and a credit number with no explanation reads
              as a posting budget. It is not one: API posting is free on every
              plan and has no credit price at all. Its docblock requires it on
              every pricing surface, and this is one. */}
          <p className="mx-auto mt-3 max-w-2xl text-sm md:text-base text-themed-dim">
            {t("plan.railsSummary")}
          </p>
          {/* ⬅️ THE BRIDGE LINE WAS HERE AND IS GONE (2026-09-01). It read
              "You'd post {n} a day. Here's what each plan actually gets you."
              Owner, pointing at this band: *"get rid of this sectoin since the
              teypform is covering it"*. It restated an answer the visitor had
              just given four questions above it.

              ⚠️ IT WAS NOT THE PREMISE OF THE NUMBERS, which is the only
              reason it was safe to delete. Every per-card figure is computed
              from `flowAnswers` in `computePersonalizedPlanProjection`, and
              each card DISCLOSES its own assumption inside `PlanEarningsBadge`
              (`badge.assumption` and the mandatory `badge.cap.*` sentence,
              which has no "omit" branch). So the volume is still stated
              wherever a figure rests on it — per card, next to the number,
              rather than once in a band above all three.

              ⛔ THE BILLING TOGGLE ABOVE STAYS. It is a functional control
              that rewrites every price on the page, and the typeform does not
              ask about billing period — its four questions are volume, base
              pay and minutes per leg. "The typeform is covering it" is true of
              the volume line and cannot be true of monthly/yearly. */}
        </div>

        {/* Billing toggle */}
        <div className="flex items-center justify-center gap-3 mt-6 mb-14">
          <span className={`text-sm font-medium ${!yearly ? "text-themed" : "text-themed-muted"}`}>
            {t("pricing.monthly")}
          </span>
          <Toggle
            checked={yearly}
            onChange={setYearly}
            ariaLabel={t("pricing.toggleAria")}
            tone="blue"
          />
          <span className={`text-sm font-medium ${yearly ? "text-themed" : "text-themed-muted"}`}>
            {t("pricing.yearly")}
            <span className="ms-1.5 text-xs text-[var(--color-success)] font-semibold">{t("pricing.saveUpTo", { percent: ANNUAL_DISCOUNT_PERCENT_MAX })}</span>
          </span>
        </div>

        {/* ⬅️ ══ THE FREE-TRIAL CARD WAS HERE AND IS GONE (2026-09-01) ═════
            Owner: *"get rid of this card and change button on max to 7 day
            free trial of max"*.

            It was a bordered START HERE block above the three cards, carrying
            the heading "Your first 5 videos, free", four numbered steps (sign
            up with no card, book a call with our partner Benson, he connects
            your accounts, he posts five videos and warms them up) and a
            "Claim your 5 free videos" button. Its keys went with it:
            `pricing.startHere`, `pricing.trialHeading`, `pricing.trialBody`,
            `pricing.trialStep1`–`4` and `pricing.trialCta`, in all five
            locales.

            ═══ ⚠️ WHAT MOVED, AND WHY NOTHING BROKE ═══════════════════════
            THE TRIAL ENTRY POINT IS NOW THE MAX BUTTON, and that is a relabel
            rather than a rewire, which is the one thing worth checking before
            trusting this comment. Both buttons already pointed at the SAME
            place: the deleted CTA was a bare `/register` and the cards are
            `/register?plan=${card.key}`. Neither is a Stripe checkout.
            `app/api/auth/register/route.ts` stamps EVERY new account
            `plan: "MAX"` + `trialEndsAt` (see `registrationDefaults`, and its
            own note that `plan` stays MAX even when the visitor clicked
            "Choose Lite"); `?plan=` is routing metadata for where to send them
            AFTER verification, never a tier grant. So "7 day free trial of
            Max" on the Max card is the literal truth about the button that was
            already there, and no card form stands between the click and the
            trial.

            ⚠️ THE BOUND IS THE CLOCK. `TRIAL_FREE_POSTS` is documented in
            lib/trial-gate.ts as a DESCRIPTION of what the credit grant buys and
            explicitly NOT a bound — publishing can never end a trial. The old
            card's heading and CTA both counted videos; the new button promises
            DAYS, which is the only thing `needsTrialDecision` enforces. That is
            why the count is absent from the new copy rather than shortened
            into it.

            ⚠️ "NO CARD REQUIRED" WAS THE CARD'S MOST LOAD-BEARING FACT and it
            did not survive by accident — it is the fine print under the Max
            button now (`pricing.trialFinePrint`, reused verbatim, plus
            `pricing.trialNoCard`). It is a promise, not a decoration: the
            register route takes no payment method.

            ⛔ WHAT DID NOT SURVIVE, AND SHOULD NOT BE RE-ADDED HERE. The
            partner-call concierge steps (Benson connecting accounts) are still
            TRUE and still enforced — `lib/creator/partner-call.ts` forces the
            booking gate before a PRO/MAX creator can publish — but they are a
            four-step story and a button is not the place for one. If they need
            a home again, that is a section, not this block returning. */}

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
            // i18n-exempt: `name` is the tier's PRODUCT NAME, the same word on
            // every surface and in every language. The badge beside it is copy,
            // so it is a catalogue key.
            { key: "lite", name: "Lite", Icon: Zap, badgeKey: null, featured: false },
            { key: "pro", name: "Pro", Icon: Sparkles, badgeKey: "pricing.badgeMostPopular", featured: true },
            { key: "max", name: "Max", Icon: Rocket, badgeKey: "pricing.badgePowerCreator", featured: false },
          ] as const).map((card) => (
            <motion.div
              key={card.key}
              initial={mounted && !isMobile ? "hidden" : false}
              whileInView="visible"
              viewport={{ once: true, amount: 0.2 }}
              variants={fadeUp}
              id={`plan-${card.key}`}
              style={{ scrollMarginTop: `${NAV_HEIGHT_PX}px` }}
              className={`relative bg-[var(--surface)] p-8 flex flex-col ${card.featured ? "z-10 border-2 border-[var(--color-primary)]" : "border border-[var(--hairline)] md:mt-6"}`}
            >
              {card.badgeKey ? (
                <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 bg-[var(--accent-fill)] text-white font-mono text-micro uppercase px-4 py-1.5 whitespace-nowrap inline-flex items-center gap-1.5" /* rtl-physical-ok: left-1/2 + -translate-x-1/2 is horizontal centring, direction-independent */>
                  <card.Icon className="w-3 h-3" />
                  {t(card.badgeKey)}
                </div>
              ) : null}
              <h3 className="text-heading-2 text-themed">{card.name}</h3>
              <p className="text-sm text-themed-dim mt-2 mb-6">{planTagline(t, card.key)}</p>
              <div className="flex items-baseline">
                <span className="nums text-5xl xl:text-6xl font-extrabold text-themed leading-none tracking-tight">
                  {vidsForPrice(yearly ? PRICING[card.key].yearlyMonthly : PRICING[card.key].monthly)}
                </span>
                <span className="ms-2 text-xl font-bold text-themed">
                  {t("pricing.ugcVideos")}<span className="text-sm font-medium text-themed-dim"> {t("pricing.perMonthUnit")}</span>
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
                {/* The `$` is INSIDE the catalogue value next to the token, so
                    translate()'s bidi isolate keeps it before the figure in Urdu. */}
                <span className="text-themed-muted">{t("pricing.perMonth", { price: formatPrice(yearly ? PRICING[card.key].yearlyMonthly : PRICING[card.key].monthly) })}</span>
                <span className="text-themed-dim" aria-hidden="true">&middot;</span>
                {yearly ? (
                  <span className="text-[var(--color-success)]">{t("pricing.yearlyBilling", { total: PRICING[card.key].yearlyTotal.toLocaleString("en-US"), percent: PRICING[card.key].annualDiscountPercent })}</span>
                ) : (
                  <span className="text-themed-dim">{t("pricing.billedMonthly")}</span>
                )}
              </p>
              <p className="mt-1 font-mono text-micro uppercase text-themed-dim">
                {t("pricing.priceExplainer", { count: vidsForPrice(yearly ? PRICING[card.key].yearlyMonthly : PRICING[card.key].monthly) })}
              </p>
              {/* Generic ceiling before the flow, THIS visitor's capped
                  projection after it — under a different label, so one number
                  is never silently swapped for another under the same words. */}
              <PlanEarningsBadge
                plan={card.key}
                className="mt-3"
                projection={
                  flowAnswers
                    ? computePersonalizedPlanProjection(flowAnswers, card.key)
                    : undefined
                }
              />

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
              {/* ⛳ PRO AND MAX NO LONGER RESTATE WHAT THEY INHERIT
                  (2026-09-03). Owner: *"There are too many items for Pro and
                  Max. Instead of restating everything that the previous plans
                  have, they should just say 'everything in Lite' or
                  'everything in Pro' and then whatever is different, obviously
                  list that."*

                  `planIncludedDelta` drops only the bullets the tier below
                  states WORD FOR WORD ("Google Drive batch import"). A bullet
                  whose NUMBER moved — 5 UGC Deals, 60 API posts, 3 refreshes —
                  is a difference and stays,
                  because "everything in Lite" would otherwise promise Lite's
                  numbers. The delta is computed on the ENGLISH source and
                  applied by index, so every locale drops the same bullets.

                  ⬅️ "Video inspiration scraper" USED TO BE IN THAT LIST OF
                  DROPPED BULLETS and is now the clearest example of the
                  opposite case (2026-09-03). The owner moved the library to Pro
                  — *"limit the inspiration page to pro and max plan no lite"* —
                  so Lite no longer states it, Pro still does, and the delta
                  PRINTS it under "Everything in Lite, plus:". Nothing here
                  changed to make that happen: one `false` in PLAN_FEATURES and
                  one deleted bullet in PLAN_LANDING_INCLUDED.lite did it. */}
              {planInheritLine(t, card.key) ? (
                <p
                  data-testid="plan-inherit-line"
                  className="mt-8 text-sm font-semibold text-themed"
                >
                  {planInheritLine(t, card.key)}
                </p>
              ) : null}
              <ul
                className={`flex flex-col gap-3 text-sm text-themed ${planInheritLine(t, card.key) ? "mt-4" : "mt-8"}`}
              >
                {planIncludedDelta(t, card.key).map((item) => (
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
                  {planNotIncludedLite(t).map((item) => (
                    <li key={item} className="flex items-center gap-2.5">
                      <X className="w-4 h-4 shrink-0" />
                      {item}
                    </li>
                  ))}
                </ul>
              ) : null}

              {/* ⚠️ THE MAX BUTTON IS THE TRIAL ENTRY POINT (owner,
                  2026-09-01: *"change button on max to 7 day free trial of
                  max"*), and it belongs on Max because the trial IS full Max
                  access — `registrationDefaults` in
                  app/api/auth/register/route.ts stamps `plan: "MAX"` on every
                  registration regardless of `?plan=`.

                  ⛔ THE HREF IS UNCHANGED AND MUST STAY UNCHANGED. It is the
                  same `/register?plan=${card.key}` every card uses, which is
                  registration and NOT a Stripe checkout — a button reading
                  "free trial" that opened a card form would be the worst
                  possible outcome on this page. The tier still rides in the
                  query so the label and the destination cannot disagree.

                  It also gets the emphasis treatment even though Pro is the
                  `featured` card: `featured` decides the MOST POPULAR badge
                  and the border, and this decides which button is the primary
                  action. Two cards with a filled button is the intended state
                  now that one of them is the free way in. */}
              <div className="mt-auto pt-6">
                <Link
                  href={`/register?plan=${card.key}`}
                  className={`block py-3.5 text-center text-sm font-semibold transition-colors duration-state ease-state ${card.featured || card.key === "max" ? "bg-[var(--accent-fill)] text-white hover:bg-[var(--color-primary-hover)]" : "border border-[var(--border-strong)] text-themed hover:bg-[var(--surface-hover)]"}`}
                >
                  {card.key === "max"
                    ? t("pricing.trialCtaMax", TRIAL_VARS)
                    : t("pricing.choose", { plan: card.name })}
                </Link>
                {/* The two facts the deleted card carried that the button
                    cannot. "No card" is conversion-critical AND a promise the
                    register route keeps; the fine print is the same key the
                    old card used, unedited. */}
                {card.key === "max" ? (
                  <p className="mt-3 text-center text-xs text-themed-dim">
                    {t("pricing.trialNoCard")}{" "}
                    {t("pricing.trialFinePrint", TRIAL_VARS)}
                  </p>
                ) : null}
              </div>
            </motion.div>
          ))}
        </div>
          </>
        ) : (
          /* THE GATE'S OWN FACE. ⛔ It may name no plan, no price and no
             credit — the same rule the flow's question screens keep, for the
             same reason: it sits before the reveal. The link is a plain
             `<a href="#plan-questions">`, so it works with JavaScript busy,
             on a keyboard, and under a screen reader's virtual cursor. */
          <div className="mt-16 border border-[var(--hairline)] bg-[var(--surface-secondary)] px-6 py-[12vh] text-center">
            <p className="font-mono text-micro uppercase text-themed-dim">
              {t("pricing.costEyebrow")}
            </p>
            {/* ⚠️ `text-shimmer` FORCES `display: inline-block` (it clips a
                gradient to the glyphs), so putting it on the <p> ITSELF turned
                the paragraph into an inline box and the button below flowed up
                alongside the sentence — caught in the 1440 screenshot. The
                shimmer goes on an inner <span>; the <p> stays a block. */}
            <p className="mx-auto mt-5 max-w-3xl text-4xl md:text-6xl font-normal tracking-tight">
              <span className="font-display italic text-shimmer">
                {t("pricing.lockedHeading")}
              </span>
            </p>
            <a
              href="#plan-questions"
              className="mt-10 inline-flex items-center gap-2 bg-[var(--accent-fill)] px-6 py-3.5 text-sm font-semibold text-white transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)]"
            >
              <ArrowUp className="h-4 w-4" aria-hidden="true" />
              {t("pricing.lockedCta")}
            </a>
          </div>
        )}
        </div>
      </section>

      {/* (removed: "How we stack up" competitor comparison — landing-page-only
          removal, owner request 2026-07-24. See the import-site note above;
          app/pricing/page.tsx still renders CompetitorComparisonTable.) */}

      {/* ── Final CTA ──────────────────────────────────────────────── */}
      <section className="py-[6vh] md:py-[10vh] bg-gray-50 noise-bg">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[900px] mx-auto text-center"
        >
          <motion.h2 variants={fadeUp} className="text-fluid-heading font-bold text-gray-900 mb-4 [text-wrap:balance]">
            {t("finalCta.headingLead")}{" "}
            <span className="font-display italic text-shimmer text-[1.12em]">{t("finalCta.headingAccent")}</span>?
          </motion.h2>
          <motion.p variants={fadeUp} className="text-sm md:text-base text-gray-500 mx-auto mb-10 md:whitespace-nowrap">
            {t("finalCta.subhead")}
          </motion.p>
          <motion.div variants={fadeUp}>
            <MagneticButton
              href="/register"
              className="inline-block px-10 py-4 text-lg font-semibold rounded-xl text-white bg-gray-900 hover:bg-gray-800 transition-colors"
            >
              {t("finalCta.button")}
            </MagneticButton>
          </motion.div>
          <motion.p variants={fadeIn} className="mt-4 text-sm text-gray-500">
            {t("trial.shortLabel", TRIAL_VARS)}{" "}
            &middot; {t("finalCta.fineprint")}
          </motion.p>
        </motion.div>
      </section>

      {/* ── Footer ─────────────────────────────────────────────────── */}
      <footer className="border-t border-gray-200 py-16">
        <div className="w-[90vw] max-w-[1400px] mx-auto">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-6 md:gap-12">
            <div className="col-span-2 md:col-span-1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {/* i18n-exempt: brand name — the product's own name is its alt text. */}
              <img src="/logo-black.webp" alt="RippleUGC logo" className="h-8 mb-4 w-auto" width={1353} height={341} />
              <p className="text-sm text-gray-500 max-w-xs">
                {t("footer.tagline")}
              </p>
            </div>
            <div>
              <h4 className="text-micro font-semibold text-gray-900 uppercase mb-4">
                {t("footer.product")}
              </h4>
              <ul className="space-y-2 text-sm text-gray-500">
                <li><a href="#features" className="hover:text-gray-900 transition-colors">{t("footer.features")}</a></li>
                <li><a href="#pricing" className="hover:text-gray-900 transition-colors">{t("footer.pricing")}</a></li>
                <li><a href="#how-it-works" className="hover:text-gray-900 transition-colors">{t("footer.howItWorks")}</a></li>
                {/* Marketplace disabled (owner directive 2026-07-17 — /marketplace route killed). Restore when re-enabled.
                <li><Link href="/marketplace" className="hover:text-gray-900 transition-colors">Marketplace</Link></li>
                */}
              </ul>
            </div>
            <div>
              <h4 className="text-micro font-semibold text-gray-900 uppercase mb-4">
                {t("footer.company")}
              </h4>
              <ul className="space-y-2 text-sm text-gray-500">
                {/* COMING SOON */}
                {/* <li><a href="/about" className="hover:text-gray-900 transition-colors">About</a></li> */}
                {/* <li><a href="/blog" className="hover:text-gray-900 transition-colors">Blog</a></li> */}
                <li>
                  <button onClick={() => setShowContact(true)} className="hover:text-gray-900 transition-colors cursor-pointer">
                    {t("footer.contact")}
                  </button>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="text-micro font-semibold text-gray-900 uppercase mb-4">
                {t("footer.legal")}
              </h4>
              <ul className="space-y-2 text-sm text-gray-500">
                <li><a href="/privacy" className="hover:text-gray-900 transition-colors">{t("footer.privacy")}</a></li>
                <li><a href="/terms" className="hover:text-gray-900 transition-colors">{t("footer.terms")}</a></li>
              </ul>
            </div>
          </div>
          <div className="border-t border-gray-100 mt-12 pt-8 text-center">
            <p className="text-sm text-gray-500">
              {t("footer.copyright", { year: new Date().getFullYear() })}
            </p>
          </div>
        </div>
      </footer>

      {/* ── Contact Sales Modal ────────────────────────────────────── */}
      {showContact && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-sm"
          onClick={() => { setShowContact(false); setContactStatus("idle"); }}
        >
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md mx-4 p-8" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xl font-bold text-gray-900">{t("contact.title")}</h3>
              <button onClick={() => { setShowContact(false); setContactStatus("idle"); }} aria-label={t("contact.close")} className="text-gray-500 hover:text-gray-600 text-2xl leading-none">&times;</button>
            </div>

            {contactStatus === "sent" ? (
              <div className="text-center py-8">
                <div className="text-4xl mb-4">&#10003;</div>
                <p className="text-lg font-semibold text-gray-900 mb-2">{t("contact.sent")}</p>
                <p className="text-sm text-gray-500">{t("contact.sentBody")}</p>
                <button
                  onClick={() => { setShowContact(false); setContactStatus("idle"); setContactForm({ name: "", email: "", company: "", message: "" }); }}
                  className="mt-6 px-6 py-2 text-sm font-semibold rounded-xl text-white"
                  style={{ backgroundColor: "#2563eb" }}
                >
                  {t("contact.close")}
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
                  <label className="block text-sm font-medium text-gray-700 mb-1">{t("contact.name")} *</label>
                  <input required value={contactForm.name} onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" placeholder={t("contact.namePlaceholder")} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">{t("contact.email")} *</label>
                  <input required type="email" value={contactForm.email} onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" placeholder={t("contact.emailPlaceholder")} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">{t("contact.company")}</label>
                  <input value={contactForm.company} onChange={(e) => setContactForm({ ...contactForm, company: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" placeholder={t("contact.companyPlaceholder")} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">{t("contact.message")} *</label>
                  <textarea required rows={3} value={contactForm.message} onChange={(e) => setContactForm({ ...contactForm, message: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-none" placeholder={t("contact.messagePlaceholder")} />
                </div>
                {contactStatus === "error" && (
                  <p className="text-sm text-red-600">{t("contact.error")}</p>
                )}
                <button type="submit" disabled={contactStatus === "sending"} className="py-3 rounded-xl text-sm font-semibold text-white hover:opacity-90 transition-opacity disabled:opacity-50" style={{ backgroundColor: "#2563eb" }}>
                  {contactStatus === "sending" ? t("contact.sending") : t("contact.send")}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
