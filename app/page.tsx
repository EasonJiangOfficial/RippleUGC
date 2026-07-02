"use client";

import Link from "next/link";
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
import { UltraApplyButton } from "@/components/pricing/UltraApplyButton";
const CompetitorComparisonTable = dynamic(
  () => import("@/components/CompetitorComparisonTable").then((m) => m.CompetitorComparisonTable),
  { ssr: false, loading: () => <div className="min-h-[420px]" /> },
);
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
  // Bot, // (hidden: auto-warmup feature disabled in UI — Auto Engagement Warmup Bot feature removed)
  Instagram,
  CheckCircle2,
  Eye,
  AlertCircle,
  Building2,
  Library,
  Brain,
  ArrowRight,
  Users,
  Bell,
  Trophy,
  Wallet,
  Calculator,
  CalendarClock,
} from "lucide-react";
import { useInView } from "framer-motion";
import { Toggle } from "@/components/ui/Toggle";
import { PRICING, EARNINGS_ASSUMPTIONS, computePlanEarnings, UGC_VIDEO_RATE, vidsForPrice } from "@/lib/pricing-display";
import { PlanEarningsBadge } from "@/components/pricing/PlanEarningsBadge";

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
        {/* Reflection/glow under the image */}
        <div
          className="absolute -bottom-8 left-[10%] right-[10%] h-32 rounded-full blur-3xl opacity-20"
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
const TIMELINE_STEPS = [
  { step: "Finding Inspiration", icon: Sparkles, automated: true },
  { step: "Filming", icon: Play, automated: false },
  { step: "Editing", icon: LayoutGrid, automated: true, note: "On the Ultra plan" },
  { step: "Warming Up Account", icon: Zap, automated: true, note: "On the Ultra plan" },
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
      <div className="absolute top-[32px] left-0 right-0 h-0.5 bg-gray-200 z-0" />
      {/* Animated fill */}
      <div
        ref={fillRef}
        className="absolute top-[32px] left-0 right-0 h-0.5 z-[1] origin-left"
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
                <p className={`text-sm font-medium mb-1.5 ${item.automated ? "text-gray-900" : "text-gray-500"}`}>{item.step}</p>
                {item.automated ? (
                  <span
                    ref={(el) => { tagRefs.current[i] = el; }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-semibold"
                    style={{ transform: "scale(0)", opacity: 0, transition: "transform 0.5s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.3s ease" }}
                  ><Check className="w-3 h-3" />Automated</span>
                ) : (
                  <span
                    ref={(el) => { tagRefs.current[i] = el; }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-gray-100 text-gray-500 text-[10px] font-medium"
                    style={{ transform: "scale(0)", opacity: 0, transition: "transform 0.5s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.3s ease" }}
                  >You</span>
                )}
                {"note" in item && item.note ? (
                  <p className="mt-1.5 text-[10px] text-gray-500">{item.note}</p>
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
const smallFeatures = [
  {
    icon: LayoutGrid,
    title: "Visual Content Calendar",
    desc: "See your entire content schedule at a glance. Month, week, or day view. Drag and drop to reschedule.",
    image: "/features/content-calendar.webp",
    placeholder: "Visual content calendar with month view showing scheduled Instagram and TikTok posts",
    iconBg: "bg-blue-50",
    iconColor: "text-blue-600",
  },
  {
    icon: Sparkles,
    title: "Video Inspiration Scraper",
    desc: "Scrape competitor accounts to see what's going viral. View counts, likes, engagement. Find what works.",
    image: "/features/inspiration-scraper.webp",
    placeholder: "Video inspiration scraper showing competitor TikTok and Instagram videos with view counts and engagement",
    iconBg: "bg-amber-50",
    iconColor: "text-amber-600",
  },
  {
    icon: CloudUpload,
    title: "Cloud Video Library",
    desc: "Upload once, reuse forever. All your videos stored securely, ready to schedule to any account.",
    image: "/features/video-library.webp",
    placeholder: "Cloud video library with uploaded UGC videos ready to schedule across social accounts",
    iconBg: "bg-emerald-50",
    iconColor: "text-emerald-600",
  },
  {
    icon: Layers,
    title: "Batch Upload from Google Drive",
    desc: "Paste a Drive folder link, scan all videos, and schedule in bulk with auto-spaced times.",
    image: "/features/batch-upload.webp",
    placeholder: "Batch upload videos from Google Drive with auto-spaced scheduling times",
    iconBg: "bg-blue-50",
    iconColor: "text-blue-600",
  },
  {
    icon: Library,
    title: "Inspiration Library & Research Agent",
    desc: "Save trending videos to your library and ask the AI research agent what's working: winning formats, hooks, and niches pulled from real creators.",
    image: "/features/inspiration-scraper.webp",
    placeholder: "Inspiration library of saved trending videos with an AI research agent answering what's working",
    iconBg: "bg-blue-50",
    iconColor: "text-blue-600",
  },
  // (hidden: auto-warmup feature disabled in UI — "Auto Engagement Warmup Bot"
  // landing feature removed.)
  // {
  //   icon: Bot,
  //   title: "Auto Engagement Warmup Bot",
  //   desc: "Automatically scrolls your feed, likes posts, follows accounts, and leaves comments — all with human-like timing and anti-detection built in.",
  //   image: "/features/engagement-bot.webp",
  //   placeholder: "Engagement warmup bot scrolling Instagram and TikTok feeds with automatic likes, follows, and comments",
  //   iconBg: "bg-rose-50",
  //   iconColor: "text-rose-600",
  // },
];

/* ─── Why section cards ─────────────────────────────────────────── */
const whyCards = [
  {
    icon: Clock,
    title: "Save hours every week",
    desc: "Stop logging into each app separately. Schedule all your posts from one dashboard and get your time back for creating.",
  },
  {
    icon: Zap,
    title: "Built for UGC, not generic social",
    desc: "Other tools are built for marketing teams posting graphics. RippleUGC is built for creators who post video content at scale across multiple accounts.",
  },
  {
    icon: LayoutGrid,
    title: "Real-time tracking, not static docs",
    desc: "No more tracking posts in Google Sheets. See live status of every post (scheduled, published, or failed) with automatic failure alerts.",
  },
  {
    icon: Rocket,
    title: "Start free in 60 seconds",
    desc: "No sales calls, no complex setup. Connect your accounts, upload a video, and schedule your first post, all in under a minute.",
  },
];

/* ─── Testimonials ──────────────────────────────────────────────── */
const testimonials = [
  {
    quote:
      "RippleUGC cut my posting time from 2 hours to 10 minutes. I manage 12 accounts and everything just runs on autopilot now.",
    name: "Alex Rivera",
    role: "UGC Creator, 12 accounts",
  },
  {
    quote:
      "The scheduling is dead simple. Upload, pick a time, done. I've tried Buffer and Later. Nothing else is built for video-first creators like this.",
    name: "Priya Sharma",
    role: "Content Creator",
  },
  {
    quote:
      "I was posting manually to 8 TikTok accounts every day. Now I batch everything on Sunday and the whole week runs itself.",
    name: "Marcus Chen",
    role: "UGC Creator, 8 accounts",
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
        <img src="/logo-black.webp" alt="RippleUGC logo" className="h-7 w-auto" width={1353} height={341} />

        <div className="hidden md:flex items-center gap-7 text-[13px] text-gray-500 absolute left-1/2 -translate-x-1/2">
          <a href="#features" className="hover:text-gray-900 transition-colors">
            Features
          </a>
          <a href="#how-it-works" className="hover:text-gray-900 transition-colors">
            How It Works
          </a>
          <a href="#pricing" className="hover:text-gray-900 transition-colors">
            Pricing
          </a>
          <Link href="/marketplace" className="hover:text-gray-900 transition-colors">
            Marketplace
          </Link>
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden md:flex items-center gap-3">
            <Link href="/login" className="px-3 py-1.5 text-[13px] text-gray-500 hover:text-gray-900 transition-colors">
              Sign In
            </Link>
            <Link
              href="/register"
              className="px-4 py-1.5 text-[13px] font-semibold text-white bg-gray-900 rounded-full hover:bg-gray-800 transition-colors"
            >
              Get Started
            </Link>
          </div>
          <button
            type="button"
            className="md:hidden p-2 text-gray-500 hover:text-gray-900 transition-colors"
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
            className="fixed top-14 inset-x-0 z-40 bg-white/95 backdrop-blur-xl border-b border-gray-200 md:hidden"
          >
            <div className="flex flex-col px-6 py-4 gap-1">
              <a href="#features" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">Features</a>
              <a href="#how-it-works" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">How It Works</a>
              <a href="#pricing" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">Pricing</a>
              <Link href="/marketplace" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">Marketplace</Link>
              <div className="border-t border-gray-200 my-2" />
              <Link href="/login" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">Sign In</Link>
              <Link href="/register" onClick={() => setMobileNavOpen(false)} className="block text-sm font-semibold text-white bg-gray-900 rounded-xl py-2.5 text-center hover:bg-gray-800 transition-colors">Get Started</Link>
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
            Now posting to Instagram, TikTok, YouTube &amp; Facebook
          </motion.div>

          {/* Headline — morphing accent word on desktop, static on mobile */}
          <motion.h1
            className="text-4xl md:text-6xl font-extrabold tracking-tight max-w-4xl leading-[1.12] text-gray-900"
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
            className="mt-4 text-sm md:text-base text-gray-500 max-w-2xl leading-relaxed"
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
      <section className="py-12 bg-white">
        <motion.p
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={fadeIn}
          className="text-center text-sm text-gray-500 uppercase tracking-widest font-medium mb-8"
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
              WORKFLOW
            </div>
            <h2 className="text-fluid-heading font-bold text-gray-900 mb-4">
              You create. We handle <span className="font-display italic text-shimmer text-[1.12em]">the rest.</span>
            </h2>
            <p className="text-gray-500 text-base md:text-lg max-w-2xl mx-auto leading-relaxed">
              RippleUGC automates every step of your content workflow except the creative part, so you can focus on what matters.
            </p>
          </motion.div>

          {/* ── Mobile: stats row then compact timeline ────────────── */}
          <motion.div variants={fadeUp} className="md:hidden">
            {/* Stats row */}
            <div className="grid grid-cols-3 gap-2">
              <div className="bg-white rounded-xl border border-gray-200 px-2 py-3 text-center shadow-sm">
                <p className="text-lg font-bold text-gray-900"><AnimatedCounter value={5} /> of 6</p>
                <p className="text-[9px] text-gray-500">automated</p>
              </div>
              <div className="bg-white rounded-xl border border-gray-200 px-2 py-3 text-center shadow-sm">
                <p className="text-lg font-bold text-gray-900"><AnimatedCounter value={maxEarnings.hoursSavedPerMonth} suffix=" hrs" /></p>
                <p className="text-[9px] text-gray-500">saved / mo</p>
              </div>
              <div className="bg-white rounded-xl border border-emerald-200 px-2 py-3 text-center shadow-sm">
                <p className="text-lg font-bold text-emerald-600"><AnimatedCounter value={maxEarnings.monthlyEarnings} prefix="$" suffix="+" /></p>
                <p className="text-[9px] text-gray-500">extra / mo</p>
              </div>
            </div>
            <p className="text-[9px] text-gray-400 text-center mt-1.5 mb-6">
              Max plan: {maxEarnings.brands} brands × {EARNINGS_ASSUMPTIONS.videosPerBrandPerDay}/day. Not including view bonuses.
            </p>

            {/* Compact vertical timeline */}
            <div className="relative pl-8">
              {/* Vertical line */}
              <div className="absolute left-[15px] top-2 bottom-2 w-0.5 bg-gray-200" />

              <div className="flex flex-col gap-3">
                {[
                  { step: "Finding Inspiration", icon: Sparkles, automated: true },
                  { step: "Filming", icon: Play, automated: false },
                  { step: "Editing", icon: LayoutGrid, automated: true, note: "On the Ultra plan" },
                  { step: "Warming Up Account", icon: Zap, automated: true, note: "On the Ultra plan" },
                  { step: "Posting", icon: CloudUpload, automated: true, note: "Doesn't affect views" },
                  { step: "Tracking Payment", icon: DollarSign, automated: true },
                ].map((item) => {
                  const Icon = item.icon;
                  return (
                    <div key={item.step} className="flex items-center gap-3 relative">
                      {/* Dot on the line */}
                      <div className={`absolute -left-8 w-[9px] h-[9px] rounded-full border-2 ${
                        item.automated ? "border-emerald-400 bg-emerald-100" : "border-gray-300 bg-white"
                      }`} style={{ top: "50%", transform: "translateY(-50%) translateX(11px)" }} />
                      <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                        item.automated ? "bg-emerald-50 text-emerald-600" : "bg-gray-50 text-gray-400"
                      }`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="flex flex-col min-w-0">
                        <p className={`text-sm font-medium ${item.automated ? "text-gray-900" : "text-gray-400"}`}>{item.step}</p>
                        {"note" in item && item.note ? (
                          <p className="text-[10px] text-gray-500 mt-0.5">{item.note}</p>
                        ) : null}
                      </div>
                      {item.automated && <Check className="w-3.5 h-3.5 text-emerald-500 ml-auto shrink-0" />}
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
                <p className="text-4xl font-bold text-gray-900"><AnimatedCounter value={5} /> of 6</p>
                <p className="text-sm text-gray-500 mt-1">steps automated</p>
              </div>
              <div className="bg-white rounded-2xl border border-gray-200 px-6 py-5 text-center shadow-sm hover:shadow-lg hover:-translate-y-2 transition-all duration-300 conic-border">
                <p className="text-4xl font-bold text-gray-900"><AnimatedCounter value={maxEarnings.hoursSavedPerMonth} suffix=" hrs" /></p>
                <p className="text-sm text-gray-500 mt-1">saved per month</p>
              </div>
              <div className="bg-white rounded-2xl border border-emerald-200 px-6 py-5 text-center shadow-sm hover:shadow-lg hover:-translate-y-2 transition-all duration-300 conic-border">
                <p className="text-4xl font-bold text-emerald-600"><AnimatedCounter value={maxEarnings.monthlyEarnings} prefix="$" suffix="+" /></p>
                <p className="text-sm text-gray-500 mt-1">extra earning potential/mo</p>
              </div>
            </div>
            <p className="text-center text-xs text-gray-400 mt-4 max-w-lg mx-auto">
              Max earnings: {maxEarnings.brands} brands × {EARNINGS_ASSUMPTIONS.videosPerBrandPerDay} videos/day = {maxEarnings.videosPerDay}/day. Automating upload &amp; posting saves ~{EARNINGS_ASSUMPTIONS.minutesSavedPerVideo} min/video. Reinvested into filming, that&apos;s ~{maxEarnings.extraVideosPerMonth.toLocaleString()} more videos/mo at ${EARNINGS_ASSUMPTIONS.payPerVideo} each. Not including view bonuses.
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
              SCHEDULING
            </div>
            <h2 className="text-fluid-heading font-bold text-gray-900 mb-6">
              Schedule once, publish <span className="font-display italic text-shimmer text-[1.12em]">everywhere</span>
            </h2>
            <p className="text-gray-500 text-sm md:text-base leading-relaxed mb-8">
              Connect all your Instagram, TikTok, YouTube and Facebook accounts. Pick your video, write your caption,
              choose the time, and RippleUGC posts it automatically across every account you select. Drag
              and drop in the calendar to reschedule instantly. Posts publish through the platforms&apos;
              official APIs, so auto-posting <span className="font-medium text-gray-700">never affects your view count or reach</span>.
            </p>
            <ul className="space-y-3">
              {[
                "Auto-posting never affects your view count or reach",
                "Post to multiple accounts simultaneously",
                "Visual calendar with month, week, and day views",
                "Drag and drop to reschedule posts",
                "Automatic retry on temporary failures",
              ].map((b) => (
                <li key={b} className="flex items-start gap-3 text-gray-600">
                  <Check className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
                  {b}
                </li>
              ))}
            </ul>
          </motion.div>
          <motion.div variants={fadeUp} className="relative hidden md:block h-[580px]">
            {/* Card 1 (back-left): Caption + Script + Hashtags */}
            <ParallaxLayer speed={-0.04} className="absolute left-0 top-0 w-[65%] z-0">
            <div className="bg-white rounded-2xl shadow-xl shadow-gray-200/60 border border-gray-200 p-6 hover:shadow-2xl hover:shadow-gray-300/40 hover:-translate-y-2 transition-all duration-300 conic-border">
              <div className="flex items-center justify-between mb-5">
                <h3 className="text-base font-semibold text-gray-900">New Post</h3>
                <div className="w-6 h-6 rounded-full bg-gray-100 flex items-center justify-center">
                  <X className="w-3.5 h-3.5 text-gray-400" />
                </div>
              </div>

              {/* Caption */}
              <div className="mb-4">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-gray-500">Caption</label>
                  <span className="text-[10px] text-gray-400">0 / 5000</span>
                </div>
                <p className="text-[10px] text-gray-400 mb-1.5">This will be posted as the caption on Instagram, TikTok, YouTube & Facebook</p>
                <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
                  <p className="text-xs text-gray-400">Write an engaging caption...</p>
                </div>
              </div>

              {/* Script */}
              <div className="mb-4">
                <label className="text-xs font-medium text-gray-500 flex items-center gap-1.5 mb-1.5">
                  <MessageSquare className="w-3 h-3" /> Script
                </label>
                <p className="text-[10px] text-gray-400 mb-1.5">Personal notes only, not included when posting</p>
                <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
                  <p className="text-xs text-gray-400">Your talking points, script notes...</p>
                </div>
              </div>

              {/* Hashtags */}
              <div className="mb-4">
                <label className="text-xs font-medium text-gray-500 flex items-center gap-1.5 mb-1.5">
                  # Hashtags
                </label>
                <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
                  <p className="text-xs text-gray-700">#studying #college #essays #midterms #student</p>
                </div>
                <p className="text-[10px] text-gray-400 mt-1">Appended to description at posting time</p>
              </div>

              {/* Video (partial) */}
              <div>
                <label className="text-xs font-medium text-gray-500 flex items-center gap-1.5 mb-1.5">
                  <CalendarDays className="w-3 h-3" /> Video
                </label>
                <div className="flex gap-1 p-0.5 bg-gray-100 rounded-lg w-fit">
                  <span className="px-3 py-1 text-[10px] font-medium rounded-md bg-white text-blue-600 shadow-sm">File</span>
                  <span className="px-3 py-1 text-[10px] font-medium rounded-md text-gray-400">Drive</span>
                </div>
              </div>
            </div>
            </ParallaxLayer>

            {/* Card 2 (front-right): Video + Schedule + Accounts */}
            <ParallaxLayer speed={0.03} className="absolute right-0 top-10 w-[65%] z-10">
            <div className="bg-white rounded-2xl shadow-2xl shadow-gray-300/50 border border-gray-200 p-5 md:p-6 hover:shadow-2xl hover:shadow-gray-300/40 hover:-translate-y-2 transition-all duration-300 conic-border">
              {/* Video upload */}
              <div className="mb-4">
                <label className="text-xs font-medium text-gray-500 flex items-center gap-1.5 mb-1.5">
                  <CalendarDays className="w-3 h-3" /> Video
                </label>
                <div className="flex gap-1 p-0.5 bg-gray-100 rounded-lg w-fit mb-2">
                  <span className="px-3 py-1 text-[10px] font-medium rounded-md bg-white text-blue-600 shadow-sm">File</span>
                  <span className="px-3 py-1 text-[10px] font-medium rounded-md text-gray-400">Drive</span>
                </div>
                <div className="rounded-xl border-2 border-dashed border-gray-200 bg-gray-50 py-6 flex flex-col items-center gap-1">
                  <CloudUpload className="w-5 h-5 text-gray-300" />
                  <p className="text-xs font-medium text-gray-500">Click or drag to upload</p>
                  <p className="text-[10px] text-gray-400">MP4, MOV, WebM up to 500MB</p>
                </div>
              </div>

              {/* Schedule */}
              <div className="mb-4">
                <label className="text-xs font-medium text-gray-500 flex items-center gap-1.5 mb-1.5">
                  <Clock className="w-3 h-3" /> Schedule
                </label>
                <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
                  <p className="text-xs text-gray-700">Apr 1, 2026 at 9:00 AM</p>
                </div>
              </div>

              {/* Accounts */}
              <div className="mb-4">
                <label className="text-xs font-medium text-gray-500 mb-2 block">Accounts</label>
                <div className="space-y-2">
                  <div className="flex items-center justify-between rounded-xl bg-blue-50 border border-blue-200 px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-gray-900 flex items-center justify-center">
                        <svg className="w-3 h-3 fill-white" viewBox="0 0 448 512"><path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" /></svg>
                      </div>
                      <div>
                        <p className="text-xs font-medium text-gray-900">@writingwitheason</p>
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
                      <div>
                        <p className="text-xs font-medium text-gray-900">@writingwitheason</p>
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
                <span className="text-xs font-semibold text-gray-500">Submit for Approval</span>
              </div>
            </div>
            </ParallaxLayer>
          </motion.div>

          {/* Mobile: single card (no overlap) */}
          <motion.div variants={fadeUp} className="md:hidden">
            <div className="bg-white rounded-2xl shadow-xl shadow-gray-200/60 border border-gray-200 p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-base font-semibold text-gray-900">New Post</h3>
                <div className="w-6 h-6 rounded-full bg-gray-100 flex items-center justify-center">
                  <X className="w-3.5 h-3.5 text-gray-400" />
                </div>
              </div>
              <div className="space-y-3">
                <div>
                  <label className="text-xs font-medium text-gray-500 mb-1 block">Caption</label>
                  <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
                    <p className="text-xs text-gray-400">Write an engaging caption...</p>
                  </div>
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-500 mb-1 block"># Hashtags</label>
                  <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
                    <p className="text-xs text-gray-700">#studying #college #essays #midterms</p>
                  </div>
                </div>
                <div>
                  <label className="text-xs font-medium text-gray-500 mb-1 block flex items-center gap-1.5">
                    <Clock className="w-3 h-3" /> Schedule
                  </label>
                  <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5">
                    <p className="text-xs text-gray-700">Apr 1, 2026 at 9:00 AM</p>
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-xs font-medium text-gray-500 block">Accounts</label>
                  <div className="flex items-center justify-between rounded-xl bg-blue-50 border border-blue-200 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-gray-900 flex items-center justify-center">
                        <svg className="w-3 h-3 fill-white" viewBox="0 0 448 512"><path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" /></svg>
                      </div>
                      <span className="text-xs font-medium text-gray-900">@writingwitheason</span>
                    </div>
                    <Check className="w-4 h-4 text-blue-500" />
                  </div>
                  <div className="flex items-center justify-between rounded-xl bg-blue-50 border border-blue-200 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <div className="w-5 h-5 rounded-full bg-blue-600 flex items-center justify-center">
                        <Instagram className="w-3 h-3 text-white" />
                      </div>
                      <span className="text-xs font-medium text-gray-900">@writingwitheason</span>
                    </div>
                    <Check className="w-4 h-4 text-blue-500" />
                  </div>
                </div>
                <div className="w-full py-2.5 rounded-xl bg-gray-900 text-center">
                  <span className="text-xs font-semibold text-white">Schedule Post</span>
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
              EARNINGS
            </div>
            <h2 className="text-fluid-heading font-bold text-gray-900 mb-6">
              Track <span className="font-display italic text-shimmer text-[1.12em]">every</span> dollar you earn
            </h2>
            <p className="text-gray-500 text-sm md:text-base leading-relaxed max-w-2xl mx-auto">
              See exactly how much you&apos;ve made: per video, per campaign, per month. RippleUGC
              automatically calculates base pay plus view-based bonuses, so you always know what
              you&apos;re owed.
            </p>
          </motion.div>
          <motion.div variants={fadeUp}>
            <div className="bg-white rounded-2xl shadow-xl shadow-gray-200/60 border border-gray-200 p-5 md:p-7 w-[80vw] max-w-[1100px] mx-auto hover:shadow-2xl hover:shadow-gray-300/40 hover:-translate-y-2 transition-all duration-300 conic-border">
              {/* Header */}
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h3 className="text-lg font-bold text-gray-900">Finances</h3>
                  <p className="text-xs text-gray-400 mt-0.5">Track your earnings across all campaigns and videos.</p>
                </div>
                <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 text-xs text-gray-500">
                  <CloudUpload className="w-3 h-3" /> Export CSV
                </div>
              </div>

              {/* Stat cards */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
                {[
                  { label: "Total Earned", value: "$1,847.10", icon: DollarSign, color: "text-emerald-500", bg: "bg-emerald-50" },
                  { label: "This Month", value: "$625.10", icon: BarChart3, color: "text-blue-500", bg: "bg-blue-50" },
                  { label: "Avg per Video", value: "$39.30", icon: DollarSign, color: "text-amber-500", bg: "bg-amber-50" },
                  { label: "Total Videos", value: "47", icon: CalendarDays, color: "text-blue-500", bg: "bg-blue-50" },
                ].map((s) => (
                  <div key={s.label} className="rounded-xl border border-gray-100 bg-gray-50/50 p-3 flex items-center gap-3">
                    <div className={`w-8 h-8 rounded-lg ${s.bg} flex items-center justify-center`}>
                      <s.icon className={`w-4 h-4 ${s.color}`} />
                    </div>
                    <div>
                      <p className="text-[10px] text-gray-400">{s.label}</p>
                      <p className="text-sm font-bold text-gray-900">{s.value}</p>
                    </div>
                  </div>
                ))}
              </div>

              {/* Chart mockup */}
              <div className="rounded-xl border border-gray-100 bg-gray-50/30 p-4">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-gray-400" />
                    <span className="text-sm font-semibold text-gray-700">Earnings Over Time</span>
                  </div>
                  <div className="flex gap-0.5 p-0.5 bg-gray-100 rounded-lg">
                    <span className="px-2.5 py-1 text-[10px] font-medium rounded-md text-gray-400">Week</span>
                    <span className="px-2.5 py-1 text-[10px] font-medium rounded-md bg-white text-blue-600 shadow-sm">Month</span>
                    <span className="px-2.5 py-1 text-[10px] font-medium rounded-md text-gray-400">Year</span>
                  </div>
                </div>
                {/* SVG chart lines */}
                <div className="relative h-40 md:h-48">
                  {/* Grid lines */}
                  <div className="absolute inset-0 flex flex-col justify-between">
                    {["$800", "$600", "$400", "$200", "$0"].map((label) => (
                      <div key={label} className="flex items-center gap-2">
                        <span className="text-[9px] text-gray-400 w-7 text-right shrink-0">{label}</span>
                        <div className="flex-1 border-t border-dashed border-gray-200" />
                      </div>
                    ))}
                  </div>
                  {/* Chart lines - scroll-reveal from left to right */}
                  <ScrollRevealChart />
                  {/* X-axis labels */}
                  <div className="absolute bottom-0 left-9 right-0 flex justify-between">
                    {["Oct", "Nov", "Dec", "Jan", "Feb", "Mar", "Apr"].map((m) => (
                      <span key={m} className="text-[9px] text-gray-400">{m}</span>
                    ))}
                  </div>
                </div>
                {/* Legend */}
                <div className="flex items-center gap-5 mt-3">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-blue-500" />
                    <span className="text-[10px] text-gray-500">Base Pay</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-amber-500" />
                    <span className="text-[10px] text-gray-500">View Bonus</span>
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
          <motion.div variants={fadeUp} className="flex flex-wrap justify-center gap-x-8 gap-y-3 mt-10">
            {[
              "Base pay + view bonus tracking per video",
              "Filter by campaign, time period, or platform",
              "Export your earnings to CSV anytime",
            ].map((b) => (
              <div key={b} className="flex items-center gap-2 text-gray-600">
                <Check className="w-5 h-5 text-blue-600 shrink-0" />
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
            <div className="inline-flex items-center gap-2 bg-emerald-50 border border-emerald-100 px-3 py-1 rounded-full text-xs text-emerald-600 uppercase tracking-widest mb-4">
              DASHBOARD
            </div>
            <h2 className="text-fluid-heading font-bold text-gray-900 mb-6">
              Your <span className="font-display italic text-shimmer text-[1.12em]">command center</span><br />at a glance
            </h2>
            <p className="text-gray-500 text-sm md:text-base leading-relaxed mb-8">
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
                <li key={b} className="flex items-start gap-3 text-gray-600">
                  <Check className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
                  {b}
                </li>
              ))}
            </ul>
          </motion.div>
          <motion.div variants={fadeUp}>
            <div className="bg-white rounded-2xl shadow-xl shadow-gray-200/60 border border-gray-200 p-4 md:p-5 hover:shadow-2xl hover:shadow-gray-300/40 hover:-translate-y-2 transition-all duration-300 conic-border">
              <div className="grid grid-cols-3 gap-2.5">
                {[
                  { label: "Total Posted", value: "847", icon: CheckCircle2, color: "text-emerald-500", bg: "bg-emerald-50" },
                  { label: "Scheduled", value: "12", icon: CalendarDays, color: "text-blue-500", bg: "bg-blue-50" },
                  { label: "Total Views", value: "2,483,219", icon: Eye, color: "text-blue-500", bg: "bg-blue-50" },
                  { label: "Earnings", value: "$18,725", icon: DollarSign, color: "text-amber-500", bg: "bg-amber-50" },
                  { label: "This Week", value: "23", icon: BarChart3, color: "text-blue-500", bg: "bg-blue-50" },
                  { label: "Failed", value: "1", icon: AlertCircle, color: "text-red-400", bg: "bg-red-50" },
                ].map((s) => (
                  <div key={s.label} className="rounded-xl border border-gray-100 bg-gray-50/50 p-3 flex items-center gap-2.5">
                    <div className={`w-7 h-7 rounded-lg ${s.bg} flex items-center justify-center shrink-0`}>
                      <s.icon className={`w-3.5 h-3.5 ${s.color}`} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[9px] text-gray-400 truncate">{s.label}</p>
                      <p className="text-sm font-bold text-gray-900 tabular-nums">{s.value}</p>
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
                  <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center">
                    <HardDrive className="w-5 h-5 text-blue-600" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-gray-900">Google Drive</p>
                    <p className="text-xs text-gray-500">Connected</p>
                  </div>
                  <div className="ml-auto w-2 h-2 rounded-full bg-emerald-400" />
                </div>
                <div className="space-y-3">
                  {["Morning_Routine.mp4", "GRWM_Date_Night.mp4", "Product_Review.mp4"].map((name, i) => (
                    <div key={name} className="flex items-center gap-3 p-3 rounded-xl bg-gray-50 border border-gray-100">
                      <div className="w-8 h-8 rounded-lg bg-blue-100 flex items-center justify-center text-xs font-bold text-blue-600">{i + 1}</div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium text-gray-900 truncate">{name}</p>
                        <p className="text-[10px] text-gray-500">{["9:00 AM", "12:00 PM", "6:00 PM"][i]} · Auto-scheduled</p>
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
              AUTO-SCHEDULE
            </div>
            <h2 className="text-fluid-heading font-bold text-gray-900 mb-6">
              <span className="block whitespace-nowrap">Drop videos in Drive,</span>
              <span className="block whitespace-nowrap">we handle <span className="font-display italic text-shimmer text-[1.12em]">the&nbsp;rest</span></span>
            </h2>
            <p className="text-gray-500 text-sm md:text-base leading-relaxed mb-8">
              Connect a Google Drive folder to any campaign. Every time you add a new video,
              RippleUGC automatically detects it, uploads it, and schedules it across your accounts,
              with smart time spacing based on your daily posting target.
            </p>
            <ul className="space-y-3">
              {[
                "Auto-detects new videos every 2 minutes",
                "Smart scheduling based on your daily post target",
                "Uses filename as caption + campaign default hashtags",
                "Supports personal and shared Google Drive folders",
              ].map((b) => (
                <li key={b} className="flex items-start gap-3 text-gray-600">
                  <Check className="w-5 h-5 text-blue-600 mt-0.5 shrink-0" />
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
              AND MORE
            </div>
            <h2 className="text-fluid-heading font-bold text-gray-900 max-w-3xl mx-auto">
              Everything <span className="font-display italic text-shimmer text-[1.12em]">else</span> you need
            </h2>
            <p className="mt-3 text-sm md:text-base text-gray-500 max-w-2xl mx-auto">
              Powerful tools that round out your content workflow.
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
                  <h3 className="text-base font-semibold text-gray-900 mb-2">{f.title}</h3>
                  <p className="text-gray-500 text-sm leading-relaxed">{f.desc}</p>
                </div>
                <div className="flex-1 px-4 pb-4">
                  {f.title === "Visual Content Calendar" && (
                    <div className="rounded-xl border border-gray-100 bg-gray-50 p-3 text-[10px]">
                      <div className="flex items-center justify-between mb-2">
                        <span className="font-semibold text-gray-700">April 2026</span>
                        <div className="flex gap-1">
                          <span className="px-1.5 py-0.5 rounded bg-white text-gray-400 border border-gray-200">Week</span>
                          <span className="px-1.5 py-0.5 rounded bg-blue-600 text-white">Month</span>
                        </div>
                      </div>
                      <div className="grid grid-cols-7 gap-px bg-gray-200 rounded overflow-hidden">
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
                  {f.title === "Video Inspiration Scraper" && (
                    <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                      <div className="flex items-center gap-2 mb-2">
                        <span className="text-[10px] font-semibold text-gray-700">Trending Videos</span>
                        <span className="text-[9px] text-gray-400">@competitor</span>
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
                  {f.title === "Cloud Video Library" && (
                    <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[10px] font-semibold text-gray-700">Your Videos</span>
                        <span className="text-[9px] text-gray-400">12 files</span>
                      </div>
                      <div className="space-y-1.5">
                        {["Morning_Routine.mp4", "GRWM_Skincare.mp4", "Product_Unboxing.mp4", "Day_In_My_Life.mp4"].map((name, i) => (
                          <div key={i} className="flex items-center gap-2 bg-white rounded-lg px-2.5 py-2 border border-gray-100">
                            <div className={`w-8 h-8 rounded ${["bg-blue-100", "bg-gray-100", "bg-blue-100", "bg-amber-100"][i]} flex items-center justify-center`}>
                              <svg className="w-3 h-3 text-gray-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polygon points="5 3 19 12 5 21 5 3" /></svg>
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-[10px] font-medium text-gray-700 truncate">{name}</p>
                              <p className="text-[8px] text-gray-400">{["1:24", "0:58", "2:15", "3:02"][i]} · {["24MB", "18MB", "45MB", "62MB"][i]}</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {f.title === "Batch Upload from Google Drive" && (
                    <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                      <div className="flex items-center gap-2 mb-2">
                        <div className="w-5 h-5 rounded bg-blue-50 flex items-center justify-center"><svg className="w-3 h-3 text-blue-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="3" width="20" height="18" rx="2" /><path d="M2 10h20" /></svg></div>
                        <span className="text-[10px] font-semibold text-gray-700">Batch Upload</span>
                      </div>
                      <div className="space-y-1">
                        {["video_01.mp4", "video_02.mp4", "video_03.mp4"].map((name, i) => (
                          <div key={i} className="flex items-center justify-between bg-white rounded-lg px-2.5 py-1.5 border border-gray-100">
                            <div className="flex items-center gap-2">
                              <div className="w-5 h-5 rounded bg-blue-100 flex items-center justify-center text-[8px] font-bold text-blue-600">{i + 1}</div>
                              <span className="text-[10px] text-gray-700">{name}</span>
                            </div>
                            <span className="text-[8px] text-gray-400">{["9:00 AM", "12:00 PM", "6:00 PM"][i]}</span>
                          </div>
                        ))}
                      </div>
                      <div className="mt-2 w-full py-1.5 rounded-lg bg-blue-600 text-center">
                        <span className="text-[9px] font-semibold text-white">Upload & Schedule (3)</span>
                      </div>
                    </div>
                  )}
                  {f.title === "Inspiration Library & Research Agent" && (
                    <div className="rounded-xl border border-gray-100 bg-gray-50 p-3">
                      <div className="grid grid-cols-3 gap-1.5 mb-2">
                        {["2.4M", "890K", "1.1M"].map((v, i) => (
                          <div
                            key={i}
                            className="aspect-[9/16] rounded-md bg-blue-100 flex items-end p-1"
                          >
                            <span className="text-[8px] font-semibold text-gray-600">{v} views</span>
                          </div>
                        ))}
                      </div>
                      <div className="bg-white rounded-lg px-2.5 py-2 border border-gray-100">
                        <div className="flex items-center gap-1.5 mb-1">
                          <div className="w-3 h-3 rounded-full bg-blue-100 flex items-center justify-center"><span className="text-[6px] font-semibold text-blue-600">AI</span></div>
                          <span className="text-[10px] font-medium text-gray-700">Research agent</span>
                        </div>
                        <p className="text-[9px] text-gray-500 leading-snug">
                          &ldquo;A hook in the first 2s plus a question caption is driving the most saves in your niche right now.&rdquo;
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

      {/* ── FOR BRANDS ─────────────────────────────────────────── */}
      <section id="brands" className="w-[90vw] max-w-[1400px] mx-auto py-[6vh] md:py-[10vh]">
        <div className="text-center mb-16">
          <div className="inline-flex items-center gap-2 bg-blue-50 border border-blue-200 px-3 py-1 rounded-full text-xs text-blue-600 uppercase tracking-widest mb-4">
            FOR BRANDS
          </div>
          <h2 className="text-fluid-heading font-bold text-gray-900 max-w-3xl mx-auto [text-wrap:balance]">
            Built for brands that scale UGC
          </h2>
          <p className="mt-4 text-sm md:text-base text-gray-500 max-w-2xl mx-auto">
            Track every creator, every video, every view. Automate payments and streamline your UGC pipeline.
          </p>
        </div>
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.15 }}
          variants={stagger}
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5"
        >
          {[
            { icon: Users, title: "Creator Management", desc: "Invite and manage creators across every campaign — track each one's videos, views, and performance in one place." },
            { icon: BarChart3, title: "Live Analytics", desc: "Every view, every video, every creator — real-time analytics across your entire UGC program." },
            { icon: Calculator, title: "Automatic Payout Calculation", desc: "Base pay plus view-tier bonuses computed automatically for every creator, every cycle. No spreadsheets." },
            { icon: Wallet, title: "Direct In-Platform Payouts", desc: "Pay creators directly through Ripple — one click, no manual transfers or chasing invoices." },
            { icon: Bell, title: "Creator Alerts", desc: "Automated alerts keep creators on track — overdue posts, inactivity, and milestones, handled for you." },
            { icon: CheckCircle2, title: "Content Approval", desc: "Review and approve every post before it goes live, so nothing off-brand ever ships." },
            { icon: CalendarClock, title: "Automated Pay Cycles", desc: "Run scheduled pay cycles so creators get paid on time, every time — fully hands-off." },
            { icon: Trophy, title: "Leaderboards", desc: "Rank creators by views and performance to fuel friendly competition and top output." },
          ].map((f) => (
            <motion.div
              key={f.title}
              variants={fadeUp}
              className="group relative overflow-hidden bg-white border border-gray-200 rounded-2xl p-6 hover:shadow-xl hover:-translate-y-1 hover:border-blue-300 transition-all duration-300"
            >
              <div className="pointer-events-none absolute -top-10 -right-10 w-28 h-28 rounded-full bg-blue-500/5 blur-2xl group-hover:bg-blue-500/10 transition-colors" />
              <div className="relative w-11 h-11 rounded-xl flex items-center justify-center mb-4 shadow-lg shadow-blue-500/20 group-hover:scale-110 transition-transform duration-300" style={{ background: "linear-gradient(135deg,#3b82f6,#2563eb)" }}>
                <f.icon className="w-5 h-5 text-white" />
              </div>
              <h3 className="relative font-semibold text-base text-gray-900 mb-1.5">{f.title}</h3>
              <p className="relative text-gray-500 text-sm leading-relaxed">{f.desc}</p>
            </motion.div>
          ))}
        </motion.div>
      </section>

      {/* ── Video Demo — HIDDEN FOR NOW ──────────────────────────
      <section className="py-[6vh] md:py-[10vh]">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[1200px] mx-auto text-center"
        >
          <motion.h2 variants={fadeUp} className="text-fluid-heading font-bold text-gray-900 mb-4">
            See RippleUGC in action
          </motion.h2>
          <motion.p variants={fadeUp} className="text-sm md:text-base text-gray-500 max-w-xl mx-auto mb-12">
            Watch how creators schedule a week of content in under 2 minutes.
          </motion.p>
          <motion.div
            variants={fadeUp}
            className="relative aspect-video bg-gray-900 rounded-2xl shadow-2xl overflow-hidden flex items-center justify-center cursor-pointer group"
          >
            <div className="w-20 h-20 rounded-full bg-white/90 flex items-center justify-center group-hover:scale-110 transition-transform">
              <Play className="w-8 h-8 text-blue-600 ml-1" fill="currentColor" />
            </div>
            <div className="absolute inset-0 bg-gradient-to-t from-black/20 to-transparent pointer-events-none" />
          </motion.div>
        </motion.div>
      </section>
      ── END Video Demo ─────────────────────────────────────── */}

      {/* ── Dark Section — Why RippleUGC — HIDDEN FOR NOW ─────────
      <section className="py-[6vh] md:py-[10vh]" style={{ backgroundColor: "#0f1d3d" }}>
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[1400px] mx-auto"
        >
          <motion.h2 variants={fadeUp} className="text-4xl md:text-6xl font-bold text-white text-center mb-4">
            Why creators choose RippleUGC
          </motion.h2>
          <motion.p variants={fadeUp} className="text-lg text-blue-200/70 text-center max-w-xl mx-auto mb-16">
            Purpose-built for UGC creators who need to move fast.
          </motion.p>

          <motion.div variants={stagger} className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {whyCards.map((card) => (
              <motion.div
                key={card.title}
                variants={fadeUp}
                className="bg-white/5 border border-white/10 rounded-2xl p-8 hover:bg-white/10 transition-colors"
              >
                <div className="w-12 h-12 rounded-xl bg-white/10 flex items-center justify-center mb-4">
                  <card.icon className="w-6 h-6 text-white" />
                </div>
                <h3 className="text-xl font-semibold text-white mb-2">{card.title}</h3>
                <p className="text-blue-100/70 text-sm leading-relaxed">{card.desc}</p>
              </motion.div>
            ))}
          </motion.div>
        </motion.div>
      </section>
      ── END Why RippleUGC ─── */}

      {/* ── Stats Callout — HIDDEN FOR NOW ─────────────────────────
      <section className="py-[6vh] md:py-[10vh]">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[85vw] max-w-[1100px] mx-auto flex flex-col md:flex-row items-center justify-center gap-12 md:gap-0 md:divide-x divide-gray-200"
        >
          {[
            { number: "10,000+", label: "creators on the platform" },
            { number: "50,000+", label: "posts scheduled and counting" },
            { number: "99.9%", label: "uptime reliability" },
          ].map((stat) => (
            <motion.div key={stat.label} variants={fadeUp} className="text-center px-12">
              <p className="text-5xl md:text-6xl font-extrabold text-gray-900">{stat.number}</p>
              <p className="mt-2 text-gray-500">{stat.label}</p>
            </motion.div>
          ))}
        </motion.div>
      </section>
      ── END Stats Callout ──────────────────────────────────────── */}

      {/* ── Testimonials — HIDDEN FOR NOW ──────────────────────────
      <section className="py-[6vh] md:py-[10vh] bg-gray-50">
        <motion.div
          initial={mounted && !isMobile ? "hidden" : false}
          whileInView="visible"
          viewport={{ once: true, amount: 0.2 }}
          variants={stagger}
          className="w-[90vw] max-w-[1400px] mx-auto"
        >
          <motion.h2 variants={fadeUp} className="text-fluid-heading font-bold text-gray-900 text-center mb-4">
            Loved by creators
          </motion.h2>
          <motion.p variants={fadeUp} className="text-sm md:text-base text-gray-500 text-center mb-16">
            Here&apos;s what our community has to say.
          </motion.p>

          <motion.div variants={stagger} className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {testimonials.map((t) => (
              <motion.div
                key={t.name}
                variants={fadeUp}
                className="bg-white border border-gray-200 rounded-2xl p-8 flex flex-col hover:shadow-lg hover:shadow-gray-200/50 hover:-translate-y-2 transition-all duration-300"
              >
                <div className="flex gap-1 mb-4">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <Star key={i} className="w-4 h-4 text-yellow-400" fill="currentColor" />
                  ))}
                </div>
                <p className="text-gray-700 leading-relaxed italic flex-1">
                  &ldquo;{t.quote}&rdquo;
                </p>
                <div className="border-t border-gray-100 mt-6 pt-4 flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-gray-200 flex items-center justify-center text-gray-500 text-sm font-bold">
                    {t.name.charAt(0)}
                  </div>
                  <div>
                    <p className="font-semibold text-gray-900 text-sm">{t.name}</p>
                    <p className="text-gray-500 text-xs">{t.role}</p>
                  </div>
                </div>
              </motion.div>
            ))}
          </motion.div>
        </motion.div>
      </section>
      ── END Testimonials ─────────────────────────────────────── */}

      {/* ── AI Video Feedback (dark futuristic flagship) ───────────────── */}
      <section id="ai-feedback" className="relative isolate overflow-hidden bg-[#06070d] py-16 md:py-20">
        {/* Atmosphere: neural glows + masked grid */}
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
            <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-600 text-xs font-semibold">
              <Sparkles className="w-3 h-3" />
              7-day free trial included
            </span>
          </motion.div>
          <motion.h2 variants={fadeUp} className="text-4xl md:text-6xl font-bold text-gray-900 tracking-tight mb-4">
            Pricing, <span className="font-display italic font-normal text-shimmer">made simple</span>
          </motion.h2>
          <motion.p variants={fadeUp} className="text-base md:text-lg text-gray-500 mb-6">
            Start with a 7-day free trial. Cancel anytime.
          </motion.p>
        </motion.div>

        {/* Billing toggle */}
        <div className="flex items-center justify-center gap-3 mb-14">
          <span className={`text-sm font-medium ${!yearly ? "text-gray-900" : "text-gray-500"}`}>
            Monthly
          </span>
          <Toggle
            checked={yearly}
            onChange={setYearly}
            ariaLabel="Toggle yearly billing"
            tone="blue"
          />
          <span className={`text-sm font-medium ${yearly ? "text-gray-900" : "text-gray-500"}`}>
            Yearly
            <span className="ml-1.5 text-xs text-emerald-600 font-semibold">Save up to 29%</span>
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
            <p className="text-sm text-gray-400 mt-2 mb-6">After your 7-day trial ends</p>
            <div className="flex items-baseline">
              <span className="text-6xl font-extrabold text-gray-900 leading-none tracking-tight">$0</span>
              <span className="text-gray-400 text-sm ml-2">/forever</span>
            </div>

            <ul className="flex flex-col gap-3 text-sm text-gray-600 mt-8">
              {[
                "3 video uploads per day",
                "1 campaign",
                "1 view refresh per day",
                "Manual upload only",
              ].map((item) => (
                <li key={item} className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-gray-400 shrink-0" />
                  {item}
                </li>
              ))}
            </ul>

            <div className="mt-auto pt-6">
              <div className="border-t border-gray-100 pt-4">
                <p className="text-xs font-medium uppercase tracking-wider text-gray-400 mb-2.5">Not included</p>
                <ul className="flex flex-col gap-1.5 text-xs text-gray-400">
                  {[
                    "Google Drive batch import",
                    // "Auto-warmups", // (hidden: auto-warmup feature disabled in UI)
                    "Video inspiration scraper",
                    "Research agent",
                  ].map((item) => (
                    <li key={item} className="flex items-center gap-2">
                      <X className="w-3 h-3 text-gray-300 shrink-0" />
                      {item}
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-gray-400 mt-4 italic">Your plan when the trial ends, no action needed.</p>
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
            <p className="text-sm text-gray-400 mt-2 mb-6">For creators scaling real output</p>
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
            <PlanEarningsBadge plan="pro" variant="light" className="mt-3" />

            <ul className="flex flex-col gap-3 text-sm text-gray-700 mt-8">
              {[
                "10 posts per day",
                "3 campaigns",
                "3 view refreshes per day",
                // "10 auto-warmups per day", // (hidden: auto-warmup feature disabled in UI)
                "Google Drive batch import",
                "Video inspiration scraper",
              ].map((item) => (
                <li key={item} className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-blue-500 shrink-0" />
                  {item}
                </li>
              ))}
            </ul>

            <div className="mt-6 border-t border-gray-100 pt-4">
              <p className="text-xs font-medium uppercase tracking-wider text-gray-400 mb-2.5">
                Not included — <span className="font-bold text-indigo-600">Ultra only</span>
              </p>
              <ul className="flex flex-col gap-1.5 text-xs text-gray-400">
                {["Auto warm-up", "Auto editing", "Auto scripting"].map((item) => (
                  <li key={item} className="flex items-center gap-2">
                    <X className="w-3 h-3 text-gray-300 shrink-0" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>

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
            <p className="text-sm text-gray-400 mt-2 mb-6">Maximum reach &amp; the AI research agent</p>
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
            <PlanEarningsBadge plan="max" variant="light" className="mt-3" />

            <ul className="flex flex-col gap-3 text-sm text-gray-700 mt-8">
              {[
                "40 posts per day",
                "10 campaigns",
                "5 view refreshes per day",
                // "25 auto-warmups per day", // (hidden: auto-warmup feature disabled in UI)
                "AI Video Feedback — brain-response scoring",
                "Video inspiration scraper",
                "AI research agent",
                "Free creator portfolio website ($50 value)",
                "Priority support",
              ].map((item) => (
                <li key={item} className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-blue-500 shrink-0" />
                  {item}
                </li>
              ))}
            </ul>

            <div className="mt-6 border-t border-gray-100 pt-4">
              <p className="text-xs font-medium uppercase tracking-wider text-gray-400 mb-2.5">
                Not included — <span className="font-bold text-indigo-600">Ultra only</span>
              </p>
              <ul className="flex flex-col gap-1.5 text-xs text-gray-400">
                {["Auto warm-up", "Auto editing", "Auto scripting"].map((item) => (
                  <li key={item} className="flex items-center gap-2">
                    <X className="w-3 h-3 text-gray-300 shrink-0" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>

            <div className="mt-auto pt-6">
              <Link
                href="/register"
                className="block text-center py-3.5 rounded-xl text-sm font-semibold text-white hover:opacity-90 transition-opacity shadow-lg shadow-blue-500/30"
                style={{ backgroundColor: "#2563eb" }}
              >
                Start free trial
              </Link>
              <p className="text-center text-xs text-gray-400 mt-3">7-day trial starts on Max. Cancel anytime.</p>
            </div>
          </motion.div>

        </div>

        {/* Ripple Ultra band (managed / done-for-you — by application) */}
        <div className="max-w-6xl mx-auto mt-6">
          <motion.div
            initial={mounted && !isMobile ? "hidden" : false}
            whileInView="visible"
            viewport={{ once: true, amount: 0.2 }}
            variants={fadeUp}
            className="relative border border-indigo-200 rounded-2xl p-6 md:p-8 flex flex-col lg:flex-row lg:items-center gap-6 lg:gap-10"
            style={{ background: "linear-gradient(to right, #eef2ff, #ffffff)" }}
          >
            <div className="lg:max-w-xs shrink-0">
              <div
                className="inline-flex items-center gap-1.5 text-white text-xs font-bold px-3 py-1 rounded-full mb-3"
                style={{ backgroundColor: "#4f46e5" }}
              >
                <Sparkles className="w-3 h-3" />
                MANAGED
              </div>
              <h3 className="text-3xl font-bold text-indigo-700">Ultra</h3>
              <p className="text-sm text-gray-500 mt-1">
                Done for you — we run your content engine.
              </p>
              <p className="text-lg font-extrabold text-gray-900 mt-3">By application</p>
              <p className="text-xs text-gray-400 mt-0.5">Managed service · limited spots</p>
            </div>
            <ul className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-2.5 text-sm text-gray-700">
              {[
                "Everything in Max",
                "Auto warm-up",
                "Auto editing",
                "Auto scripting",
                "Dedicated VA + done-for-you posting",
                "Daily scripts from your niche",
              ].map((item) => (
                <li key={item} className="flex items-start gap-2.5">
                  <Check className="w-4 h-4 text-indigo-500 shrink-0 mt-0.5" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
            <div className="shrink-0 flex flex-col items-stretch lg:items-center">
              <UltraApplyButton
                label="Apply for Ultra"
                className="text-center py-3 px-6 rounded-xl text-sm font-semibold text-white bg-[#4f46e5] hover:opacity-90 transition-opacity shadow-lg shadow-indigo-500/30"
              />
              <p className="text-xs text-gray-400 mt-2 text-center">By application. We&apos;ll reach out.</p>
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
                Per-seat pricing for your team: campaign management, creator payments, content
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

      {/* ── Competitor Comparison ──────────────────────────────────── */}
      <section className="w-[90vw] max-w-[1200px] mx-auto pb-20">
        <CompetitorComparisonTable variant="light" />
      </section>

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
            Ready to stop posting{" "}
            <span className="font-display italic text-shimmer text-[1.12em]">manually</span>?
          </motion.h2>
          <motion.p variants={fadeUp} className="text-sm md:text-base text-gray-500 mx-auto mb-10 md:whitespace-nowrap">
            Join creators automating their UGC content pipeline with&nbsp;RippleUGC.
          </motion.p>
          <motion.div variants={fadeUp}>
            <MagneticButton
              href="/register"
              className="inline-block px-10 py-4 text-lg font-semibold rounded-full text-white bg-gray-900 hover:bg-gray-800 transition-colors"
            >
              Get started free
            </MagneticButton>
          </motion.div>
          <motion.p variants={fadeIn} className="mt-4 text-sm text-gray-500">
            7-day free trial &middot; No credit card required &middot; Cancel anytime
          </motion.p>
        </motion.div>
      </section>

      {/* ── Footer ─────────────────────────────────────────────────── */}
      <footer className="border-t border-gray-200 py-16">
        <div className="w-[90vw] max-w-[1400px] mx-auto">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-6 md:gap-12">
            <div className="col-span-2 md:col-span-1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo-black.webp" alt="RippleUGC logo" className="h-8 mb-4 w-auto" width={1353} height={341} />
              <p className="text-sm text-gray-500 max-w-xs">
                Automate your UGC content workflow.
              </p>
            </div>
            <div>
              <h4 className="text-sm font-semibold text-gray-900 uppercase tracking-wider mb-4">
                Product
              </h4>
              <ul className="space-y-2 text-sm text-gray-500">
                <li><a href="#features" className="hover:text-gray-900 transition-colors">Features</a></li>
                <li><a href="#pricing" className="hover:text-gray-900 transition-colors">Pricing</a></li>
                <li><a href="#how-it-works" className="hover:text-gray-900 transition-colors">How It Works</a></li>
                <li><Link href="/marketplace" className="hover:text-gray-900 transition-colors">Marketplace</Link></li>
              </ul>
            </div>
            <div>
              <h4 className="text-sm font-semibold text-gray-900 uppercase tracking-wider mb-4">
                Company
              </h4>
              <ul className="space-y-2 text-sm text-gray-500">
                {/* COMING SOON */}
                {/* <li><a href="/about" className="hover:text-gray-900 transition-colors">About</a></li> */}
                {/* <li><a href="/blog" className="hover:text-gray-900 transition-colors">Blog</a></li> */}
                <li>
                  <button onClick={() => setShowContact(true)} className="hover:text-gray-900 transition-colors cursor-pointer">
                    Contact
                  </button>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="text-sm font-semibold text-gray-900 uppercase tracking-wider mb-4">
                Legal
              </h4>
              <ul className="space-y-2 text-sm text-gray-500">
                <li><a href="/privacy" className="hover:text-gray-900 transition-colors">Privacy Policy</a></li>
                <li><a href="/terms" className="hover:text-gray-900 transition-colors">Terms of Service</a></li>
              </ul>
            </div>
          </div>
          <div className="border-t border-gray-100 mt-12 pt-8 text-center">
            <p className="text-sm text-gray-500">
              &copy; {new Date().getFullYear()} RippleUGC. All rights reserved.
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
              <h3 className="text-xl font-bold text-gray-900">Talk to Sales</h3>
              <button onClick={() => { setShowContact(false); setContactStatus("idle"); }} className="text-gray-500 hover:text-gray-600 text-2xl leading-none">&times;</button>
            </div>

            {contactStatus === "sent" ? (
              <div className="text-center py-8">
                <div className="text-4xl mb-4">&#10003;</div>
                <p className="text-lg font-semibold text-gray-900 mb-2">Message sent!</p>
                <p className="text-sm text-gray-500">We&apos;ll get back to you shortly.</p>
                <button
                  onClick={() => { setShowContact(false); setContactStatus("idle"); setContactForm({ name: "", email: "", company: "", message: "" }); }}
                  className="mt-6 px-6 py-2 text-sm font-semibold rounded-xl text-white"
                  style={{ backgroundColor: "#2563eb" }}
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
                  <label className="block text-sm font-medium text-gray-700 mb-1">Name *</label>
                  <input required value={contactForm.name} onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" placeholder="Your name" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Email *</label>
                  <input required type="email" value={contactForm.email} onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" placeholder="you@company.com" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Company</label>
                  <input value={contactForm.company} onChange={(e) => setContactForm({ ...contactForm, company: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" placeholder="Your company name" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Message *</label>
                  <textarea required rows={3} value={contactForm.message} onChange={(e) => setContactForm({ ...contactForm, message: e.target.value })} className="w-full px-4 py-2.5 border border-gray-300 rounded-xl text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent resize-none" placeholder="Tell us about your needs..." />
                </div>
                {contactStatus === "error" && (
                  <p className="text-sm text-red-600">Something went wrong. Please try again.</p>
                )}
                <button type="submit" disabled={contactStatus === "sending"} className="py-3 rounded-xl text-sm font-semibold text-white hover:opacity-90 transition-opacity disabled:opacity-50" style={{ backgroundColor: "#2563eb" }}>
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
