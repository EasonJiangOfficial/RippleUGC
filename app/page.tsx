"use client";

import Link from "next/link";
import { useEffect, useState, useRef, useCallback } from "react";
import { useTheme } from "@/lib/theme-context";
import { CompetitorComparisonTable } from "@/components/CompetitorComparisonTable";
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
  ChevronDown,
  X,
  HardDrive,
  Bot,
} from "lucide-react";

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

const ICON_PARTICLES = buildParticles(104);
const PROXIMITY_RADIUS = 500;  // much bigger — effect fades with distance
const PUSH_STRENGTH = 30;
const LINE_CONNECT_PX = 160;
const LINE_HARD_MAX_PX = 240;  // never draw a line longer than this
const LINE_MOUSE_RADIUS = 500;

/* ─── Interactive social icon field ────────────────────────────── */
function HeroIconField() {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const iconsRef = useRef<(SVGSVGElement | null)[]>([]);
  const mouseRef = useRef({ x: -9999, y: -9999 });
  const rafRef = useRef<number>(0);
  const lastTimeRef = useRef<number>(0);
  const visibleRef = useRef(true);

  // Live particle state (mutated in-place each frame)
  const statesRef = useRef(
    ICON_PARTICLES.map((p) => ({
      x: p.x, y: p.y, rot: p.rotation,
      sScale: 1, sOpacity: 0.55,
      absX: 0, absY: 0,
    }))
  );
  const lineAlphasRef = useRef(new Map<string, number>());
  const poofRef = useRef<(number | null)[]>(ICON_PARTICLES.map(() => null));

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
      for (let i = 0; i < ICON_PARTICLES.length; i++) {
        const el = iconsRef.current[i];
        if (!el) continue;

        const p = ICON_PARTICLES[i];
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

      // ── Draw dynamic lines ────────────────────────────────────
      if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const dpr = devicePixelRatio;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.lineCap = "round";
          const localMx = mx - rect.left;
          const localMy = my - rect.top;
          const lineAlphas = lineAlphasRef.current;
          const N = ICON_PARTICLES.length;

          for (let i = 0; i < N; i++) {
            const a = states[i];
            for (let j = i + 1; j < N; j++) {
              const b = states[j];
              const pdx = a.absX - b.absX;
              const pdy = a.absY - b.absY;
              const pDist = Math.sqrt(pdx * pdx + pdy * pdy);
              const key = (i << 10) | j; // numeric key, fast
              const keyStr = String(key);

              // Hard cap — never draw lines across wrapped edges or very far icons
              if (pDist > LINE_HARD_MAX_PX) {
                lineAlphas.delete(keyStr);
                continue;
              }

              if (pDist > LINE_CONNECT_PX) {
                // Fade out disconnected lines — fast
                const cur = lineAlphas.get(keyStr);
                if (cur !== undefined) {
                  const next = cur * 0.9; // fast multiplicative fade
                  if (next < 0.01) { lineAlphas.delete(keyStr); }
                  else {
                    lineAlphas.set(keyStr, next);
                    ctx.strokeStyle = `rgba(147, 197, 253, ${next})`;
                    ctx.lineWidth = (1.0 + next * 1.5) * dpr;
                    ctx.beginPath();
                    ctx.moveTo(a.absX * dpr, a.absY * dpr);
                    ctx.lineTo(b.absX * dpr, b.absY * dpr);
                    ctx.stroke();
                  }
                }
                continue;
              }

              // Connected — distance-based fade
              const distFade = Math.max(0.4, 1 - (pDist / LINE_CONNECT_PX) * 0.6);
              const midX = (a.absX + b.absX) / 2;
              const midY = (a.absY + b.absY) / 2;
              const mDx = localMx - midX;
              const mDy = localMy - midY;
              const mDist = Math.sqrt(mDx * mDx + mDy * mDy);
              const lineProx = Math.max(0, 1 - mDist / LINE_MOUSE_RADIUS);

              const targetAlpha = 0.7 * distFade + lineProx * lineProx * 0.25;
              const cur = lineAlphas.get(keyStr) ?? 0;
              const lerp = targetAlpha > cur ? 0.08 : 0.02;
              const next = cur + (targetAlpha - cur) * lerp;
              lineAlphas.set(keyStr, next);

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
      for (let i = 0; i < ICON_PARTICLES.length; i++) {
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

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 pointer-events-none overflow-hidden"
      style={{
        zIndex: 0,
        maskImage: "radial-gradient(ellipse 75% 65% at 50% 45%, black 15%, transparent 70%)",
        WebkitMaskImage: "radial-gradient(ellipse 75% 65% at 50% 45%, black 15%, transparent 70%)",
      }}
    >
      <canvas ref={canvasRef} className="absolute inset-0" style={{ pointerEvents: "none" }} />
      {ICON_PARTICLES.map((p, i) => {
        const iconData = SOCIAL_ICONS[p.icon];
        const half = p.size / 2;
        return (
          <svg
            key={i}
            ref={(el) => { iconsRef.current[i] = el; }}
            viewBox="0 0 24 24"
            className="absolute will-change-transform"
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
          style={{ background: "linear-gradient(90deg, #3b82f6, #8b5cf6, #ec4899)" }}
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
      <Link
        ref={btnRef}
        href="/register"
        onMouseMove={handleMouseMove}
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
      </Link>
    </motion.div>
  );
}

/* ─── Small feature card data ───────────────────────────────────── */
const smallFeatures = [
  {
    icon: LayoutGrid,
    title: "Visual Content Calendar",
    desc: "See your entire content schedule at a glance. Month, week, or day view — drag and drop to reschedule.",
    image: "/features/content-calendar.png",
    placeholder: "Visual content calendar with month view showing scheduled Instagram and TikTok posts",
    iconBg: "bg-blue-50",
    iconColor: "text-blue-600",
  },
  {
    icon: Sparkles,
    title: "Video Inspiration Scraper",
    desc: "Scrape competitor accounts to see what's going viral. View counts, likes, engagement — find what works.",
    image: "/features/inspiration-scraper.png",
    placeholder: "Video inspiration scraper showing competitor TikTok and Instagram videos with view counts and engagement",
    iconBg: "bg-amber-50",
    iconColor: "text-amber-600",
  },
  {
    icon: CloudUpload,
    title: "Cloud Video Library",
    desc: "Upload once, reuse forever. All your videos stored securely, ready to schedule to any account.",
    image: "/features/video-library.png",
    placeholder: "Cloud video library with uploaded UGC videos ready to schedule across social accounts",
    iconBg: "bg-emerald-50",
    iconColor: "text-emerald-600",
  },
  {
    icon: Layers,
    title: "Batch Upload from Google Drive",
    desc: "Paste a Drive folder link, scan all videos, and schedule in bulk with auto-spaced times.",
    image: "/features/batch-upload.png",
    placeholder: "Batch upload videos from Google Drive with auto-spaced scheduling times",
    iconBg: "bg-violet-50",
    iconColor: "text-violet-600",
  },
  {
    icon: MessageSquare,
    title: "Automatic Feedback via Discord",
    desc: "Get real-time post notifications and failure alerts sent directly to your Discord server. Stay in the loop without checking the dashboard.",
    image: "/features/discord-feedback.png",
    placeholder: "Discord bot notifications showing real-time post success and failure alerts",
    iconBg: "bg-indigo-50",
    iconColor: "text-indigo-600",
  },
  {
    icon: Bot,
    title: "Auto Engagement Warmup Bot",
    desc: "Automatically scrolls your feed, likes posts, follows accounts, and leaves comments — all with human-like timing and anti-detection built in.",
    image: "/features/engagement-bot.png",
    placeholder: "Engagement warmup bot scrolling Instagram and TikTok feeds with automatic likes, follows, and comments",
    iconBg: "bg-rose-50",
    iconColor: "text-rose-600",
  },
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
    desc: "No more tracking posts in Google Sheets. See live status of every post — scheduled, published, or failed — with automatic failure alerts.",
  },
  {
    icon: Rocket,
    title: "Start free in 60 seconds",
    desc: "No sales calls, no complex setup. Connect your accounts, upload a video, and schedule your first post — all in under a minute.",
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
      "The scheduling is dead simple. Upload, pick a time, done. I've tried Buffer and Later — nothing else is built for video-first creators like this.",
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
  { src: "/slider/sideshift-logo.png", alt: "SideShift" },
  { src: "/slider/turbolearn-logo.png", alt: "Turbo AI" },
  { src: "/slider/polymarket-logo.png", alt: "Polymarket" },
  { src: "/slider/Manus-logo.png", alt: "Manus" },
  { src: "/slider/Kalshi-logo.png", alt: "Kalshi" },
  { src: "/slider/jobright-logo .png", alt: "Jobright" },
  { src: "/slider/ape-logo.png", alt: "Ape" },
  { src: "/slider/bloom-logo.png", alt: "Bloom" },
  { src: "/slider/methods-logo.png", alt: "Methods" },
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
}: {
  src: string;
  placeholder: string;
  className?: string;
  dark?: boolean;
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
      onError={() => setErr(true)}
    />
  );
}

/* ════════════════════════════════════════════════════════════════════
   LANDING PAGE
   ════════════════════════════════════════════════════════════════════ */
export default function LandingPage() {
  const { setTheme } = useTheme();
  const [yearly, setYearly] = useState(true);
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  const [showContact, setShowContact] = useState(false);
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

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "RippleUGC",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url: "https://rippleugc.com",
    description:
      "Schedule videos, auto-post to Instagram Reels & TikTok, track views & earnings, and manage campaigns — all from one dashboard.",
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
      description: "Free trial available. Pro starts at $20/month.",
    },
    aggregateRating: {
      "@type": "AggregateRating",
      ratingValue: "4.9",
      ratingCount: "120",
    },
  };

  return (
    <div className="min-h-screen text-gray-900 bg-white">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      {/* ── SECTION 1: Nav (scroll-aware) ────────────────────────── */}
      <nav
        className={`fixed top-0 inset-x-0 z-50 flex items-center justify-between px-6 h-16 transition-all duration-300 ${
          navScrolled
            ? "bg-white/80 backdrop-blur-xl border-b border-gray-200 shadow-sm"
            : "bg-transparent border-b border-transparent"
        }`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/Full-black-transparent.png" alt="RippleUGC logo" className="h-10" />

        <div className="hidden md:flex items-center gap-8 text-sm text-gray-500 absolute left-1/2 -translate-x-1/2">
          <a href="#features" className="hover:text-gray-900 transition-colors">
            Features
          </a>
          <a href="#how-it-works" className="hover:text-gray-900 transition-colors">
            How It Works
          </a>
          <a href="#pricing" className="hover:text-gray-900 transition-colors">
            Pricing
          </a>
        </div>

        <div className="flex items-center gap-3">
          <Link href="/login" className="px-4 py-2 text-sm text-gray-500 hover:text-gray-900 transition-colors">
            Sign In
          </Link>
          <Link
            href="/register"
            className="px-5 py-2 text-sm font-semibold text-white bg-gray-900 rounded-full hover:bg-gray-800 transition-colors"
          >
            Get Started
          </Link>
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
            className="fixed top-16 inset-x-0 z-40 bg-white/95 backdrop-blur-xl border-b border-gray-200 md:hidden"
          >
            <div className="flex flex-col px-6 py-4 gap-3">
              <a href="#features" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">Features</a>
              <a href="#how-it-works" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">How It Works</a>
              <a href="#pricing" onClick={() => setMobileNavOpen(false)} className="text-sm text-gray-600 hover:text-gray-900 py-2 transition-colors">Pricing</a>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── SECTION 2: Hero (Interactive) ─────────────────────────── */}
      <section
        ref={heroRef}
        className="relative pt-24 pb-10 px-6"
        onMouseMove={handleHeroMouseMove}
        onMouseLeave={handleHeroMouseLeave}
      >
        {/* Interactive social icon field */}
        <HeroIconField />

        <div className="relative z-10 flex flex-col items-center text-center max-w-5xl mx-auto">
          {/* Status pill */}
          <motion.div
            initial={{ opacity: 0, y: 20, filter: "blur(8px)" }}
            animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
            transition={{ duration: 0.6, delay: 0.1 }}
            className="inline-flex items-center gap-2 bg-gray-100 border border-gray-200 px-4 py-1.5 rounded-full text-sm text-gray-600 mb-5"
          >
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            Now scheduling to Instagram &amp; TikTok
          </motion.div>

          {/* Headline — staggered word reveal, forced 2-line split */}
          <motion.h1
            className="text-4xl md:text-6xl font-extrabold tracking-tight max-w-4xl leading-[1.12] text-gray-900"
          >
            {["Automate", "your", "UGC"].map((word, i) => (
              <motion.span
                key={word}
                className={`inline-block mr-[0.28em]${word === "Automate" ? " font-display italic text-blue-600 text-[1.12em]" : ""}`}
                initial={{ opacity: 0, y: 40, filter: "blur(8px)" }}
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
                initial={{ opacity: 0, y: 40, filter: "blur(8px)" }}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                transition={{ duration: 0.5, delay: 0.39 + i * 0.08, ease: [0.25, 0.4, 0.25, 1] }}
              >
                {word}
              </motion.span>
            ))}
          </motion.h1>

          {/* Subheadline */}
          <motion.p
            initial={{ opacity: 0, y: 20, filter: "blur(6px)" }}
            animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
            transition={{ duration: 0.6, delay: 0.5 }}
            className="mt-4 text-sm md:text-base text-gray-500 max-w-2xl leading-relaxed"
          >
            Schedule videos to Instagram and TikTok across all your accounts. Upload once, set your
            time, and let RippleUGC handle the rest — even while you sleep.
          </motion.p>

          {/* CTA with glow-follow */}
          <HeroCTA />

          {/* Interactive demo mini-site */}
          <InteractiveDemo mouseX={mouseNorm.x} mouseY={mouseNorm.y} onHoverChange={setDemoHovered} />
        </div>
      </section>

      {/* ── SECTION 3: Logo Bar (Auto-Scrolling) ──────────────────── */}
      <section className={`py-12 bg-white transition-opacity duration-300 ${demoHovered ? "opacity-0" : "opacity-100"}`}>
        <motion.p
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={fadeIn}
          className="text-center text-sm text-gray-500 uppercase tracking-widest font-medium mb-8"
        >
          Used by creators from these brands
        </motion.p>
        <div className="overflow-hidden logo-fade">
          <div className="flex animate-scroll w-max items-center">
            {[...brandLogos, ...brandLogos].map((logo, i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={i}
                src={logo.src}
                alt={logo.alt}
                className="mx-10 h-8 w-auto object-contain shrink-0 grayscale opacity-50 hover:grayscale-0 hover:opacity-100 transition-all duration-300"
              />
            ))}
          </div>
        </div>
      </section>

      {/* ════════════════════════════════════════════════════════════════
          SOLO FEATURE SECTIONS
          ════════════════════════════════════════════════════════════════ */}

      {/* ── SOLO 1: Scheduling ─────────────────────────────────────── */}
      <section id="features" className="py-14 md:py-24">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-6xl mx-auto px-6 grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-16 items-center"
        >
          <motion.div variants={fadeUp}>
            <div className="inline-flex items-center gap-2 bg-blue-50 border border-blue-100 px-3 py-1 rounded-full text-xs text-blue-600 uppercase tracking-widest mb-4">
              SCHEDULING
            </div>
            <h2 className="text-4xl md:text-6xl font-bold text-gray-900 mb-6">
              Schedule once, publish <span className="font-display italic text-blue-600 text-[1.12em]">everywhere</span>
            </h2>
            <p className="text-gray-500 text-base md:text-xl leading-relaxed mb-8">
              Connect all your Instagram and TikTok accounts. Pick your video, write your caption,
              choose the time — RippleUGC posts it automatically across every account you select. Drag
              and drop in the calendar to reschedule instantly.
            </p>
            <ul className="space-y-3">
              {[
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
          <motion.div variants={fadeUp}>
            <FeatureImg
              src="/features/schedule-form.png"
              placeholder="Schedule posts to Instagram and TikTok with caption, hashtags, and multi-account selection"
              className="w-full rounded-2xl"
            />
          </motion.div>
        </motion.div>
      </section>

      {/* ── SOLO 2: Earnings ──────────────────────────────────────── */}
      <section className="py-14 md:py-24 bg-gray-50">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-6xl mx-auto px-6"
        >
          <motion.div variants={fadeUp} className="text-center mb-12">
            <div className="inline-flex items-center gap-2 bg-amber-50 border border-amber-100 px-3 py-1 rounded-full text-xs text-amber-600 uppercase tracking-widest mb-4">
              EARNINGS
            </div>
            <h2 className="text-4xl md:text-6xl font-bold text-gray-900 mb-6">
              Track <span className="font-display italic text-blue-600 text-[1.12em]">every</span> dollar you earn
            </h2>
            <p className="text-gray-500 text-base md:text-xl leading-relaxed max-w-2xl mx-auto">
              See exactly how much you&apos;ve made — per video, per campaign, per month. RippleUGC
              automatically calculates base pay plus view-based bonuses, so you always know what
              you&apos;re owed.
            </p>
          </motion.div>
          <motion.div variants={fadeUp}>
            <FeatureImg
              src="/features/earnings-detail.png"
              placeholder="UGC creator earnings dashboard with per-video base pay and view bonus tracking"
              className="w-full rounded-2xl"
            />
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
      <section className="py-14 md:py-24">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-6xl mx-auto px-6 grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-16 items-center"
        >
          <motion.div variants={fadeUp}>
            <div className="inline-flex items-center gap-2 bg-emerald-50 border border-emerald-100 px-3 py-1 rounded-full text-xs text-emerald-600 uppercase tracking-widest mb-4">
              DASHBOARD
            </div>
            <h2 className="text-4xl md:text-6xl font-bold text-gray-900 mb-6">
              Your <span className="font-display italic text-blue-600 text-[1.12em]">command center</span> at a glance
            </h2>
            <p className="text-gray-500 text-base md:text-xl leading-relaxed mb-8">
              See exactly how many posts are scheduled, how many went live today, and flag any failures
              — all from one dashboard. Real-time stats, recent activity, and actionable insights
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
            <FeatureImg
              src="/features/dashboard-stats.png"
              placeholder="Real-time dashboard with scheduled, published, and failed post counts and recent activity feed"
              className="w-full rounded-2xl shadow-xl shadow-gray-200/50 border border-gray-100"
            />
          </motion.div>
        </motion.div>
      </section>

      {/* ── SOLO 4: Google Drive Auto-Schedule ─────────────────────── */}
      <section className="py-14 md:py-24 bg-gray-50">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-6xl mx-auto px-6 grid grid-cols-1 lg:grid-cols-2 gap-8 lg:gap-16 items-center"
        >
          <motion.div variants={fadeUp} className="order-2 lg:order-1">
            <div className="relative aspect-square max-w-md mx-auto">
              <div className="absolute inset-0 bg-gradient-to-br from-blue-100 to-blue-50 rounded-3xl" />
              <div className="absolute inset-6 bg-white rounded-2xl shadow-lg border border-gray-100 p-6 flex flex-col justify-center">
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
                        <p className="text-[10px] text-gray-500">{["9:00 AM", "12:00 PM", "6:00 PM"][i]} — Auto-scheduled</p>
                      </div>
                      <Check className="w-4 h-4 text-emerald-500" />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </motion.div>
          <motion.div variants={fadeUp} className="order-1 lg:order-2">
            <div className="inline-flex items-center gap-2 bg-violet-50 border border-violet-100 px-3 py-1 rounded-full text-xs text-violet-600 uppercase tracking-widest mb-4">
              AUTO-SCHEDULE
            </div>
            <h2 className="text-4xl md:text-6xl font-bold text-gray-900 mb-6">
              Drop videos in Drive, we handle <span className="font-display italic text-blue-600 text-[1.12em]">the rest</span>
            </h2>
            <p className="text-gray-500 text-base md:text-xl leading-relaxed mb-8">
              Connect a Google Drive folder to any campaign. Every time you add a new video,
              RippleUGC automatically detects it, uploads it, and schedules it across your accounts
              — with smart time spacing based on your daily posting target.
            </p>
            <ul className="space-y-3">
              {[
                "Auto-detects new videos every 2 minutes",
                "Smart scheduling based on your daily post target",
                "Uses filename as caption + campaign default hashtags",
                "Optional feedback routing via Discord or Slack",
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
      <section id="how-it-works" className="py-14 md:py-24 bg-gray-50">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-6xl mx-auto px-6"
        >
          <motion.div variants={fadeUp} className="text-center mb-10 md:mb-16">
            <div className="inline-flex items-center gap-2 bg-gray-100 border border-gray-200 px-3 py-1 rounded-full text-xs text-gray-600 uppercase tracking-widest mb-4">
              AND MORE
            </div>
            <h2 className="text-4xl md:text-6xl font-bold text-gray-900 max-w-3xl mx-auto">
              Everything <span className="font-display italic text-blue-600 text-[1.12em]">else</span> you need
            </h2>
            <p className="mt-4 text-lg text-gray-500 max-w-2xl mx-auto">
              Powerful tools that round out your content workflow.
            </p>
          </motion.div>

          <motion.div variants={stagger} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {smallFeatures.map((f) => (
              <motion.div
                key={f.title}
                variants={fadeUp}
                className="bg-white border border-gray-200 rounded-2xl overflow-hidden hover:shadow-xl hover:shadow-gray-300/40 hover:-translate-y-1 transition-all duration-300 flex flex-col"
              >
                <div className="p-6 flex-shrink-0">
                  <div className={`w-10 h-10 rounded-lg ${f.iconBg} flex items-center justify-center mb-4`}>
                    <f.icon className={`w-5 h-5 ${f.iconColor}`} />
                  </div>
                  <h3 className="text-base font-semibold text-gray-900 mb-2">{f.title}</h3>
                  <p className="text-gray-500 text-sm leading-relaxed">{f.desc}</p>
                </div>
                <div className="flex-1 px-4 pb-4">
                  <FeatureImg
                    src={f.image}
                    placeholder={f.placeholder}
                    className="w-full rounded-xl border border-gray-100"
                  />
                </div>
              </motion.div>
            ))}
          </motion.div>
        </motion.div>
      </section>

      {/* ── BRAND FEATURES — COMMENTED OUT ─────────────────────────
      <section id="brands" className="max-w-6xl mx-auto px-6 py-14 md:py-24">
        <div className="text-center mb-16">
          <div className="inline-flex items-center gap-2 bg-blue-50 border border-blue-200 px-3 py-1 rounded-full text-xs text-blue-600 uppercase tracking-widest mb-4">
            FOR BRANDS
          </div>
          <h2 className="text-4xl md:text-6xl font-bold text-gray-900 max-w-3xl mx-auto">
            Built for brands that scale UGC
          </h2>
          <p className="mt-4 text-lg text-gray-500 max-w-2xl mx-auto">
            Track every creator, every video, every view. Automate payments and streamline your UGC pipeline.
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          <div className="bg-white border border-gray-200 rounded-2xl p-6">
            <h3 className="font-semibold text-lg text-gray-900 mb-2">Creator Management</h3>
            <p className="text-gray-500 text-sm">Invite and manage creators across campaigns. Track each creator's videos, views, and performance.</p>
          </div>
          <div className="bg-white border border-gray-200 rounded-2xl p-6">
            <h3 className="font-semibold text-lg text-gray-900 mb-2">Campaign Tracking</h3>
            <p className="text-gray-500 text-sm">Monitor content delivery and performance in real time.</p>
          </div>
          <div className="bg-white border border-gray-200 rounded-2xl p-6">
            <h3 className="font-semibold text-lg text-gray-900 mb-2">Automated Payments</h3>
            <p className="text-gray-500 text-sm">Set base pay per video + view tier bonuses. Pay creators via PayPal, Wise, or wire.</p>
          </div>
        </div>
      </section>
      ── END BRAND FEATURES ──────────────────────────────────────── */}

      {/* ── Video Demo — HIDDEN FOR NOW ──────────────────────────
      <section className="py-14 md:py-24">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-5xl mx-auto px-6 text-center"
        >
          <motion.h2 variants={fadeUp} className="text-4xl md:text-6xl font-bold text-gray-900 mb-4">
            See RippleUGC in action
          </motion.h2>
          <motion.p variants={fadeUp} className="text-lg text-gray-500 max-w-xl mx-auto mb-12">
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
      <section className="py-14 md:py-24" style={{ backgroundColor: "#0f1d3d" }}>
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-6xl mx-auto px-6"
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
                className="bg-white/5 backdrop-blur border border-white/10 rounded-2xl p-8 hover:bg-white/10 transition-colors"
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
      <section className="py-14 md:py-24">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-4xl mx-auto px-6 flex flex-col md:flex-row items-center justify-center gap-12 md:gap-0 md:divide-x divide-gray-200"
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
      <section className="py-14 md:py-24 bg-gray-50">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-6xl mx-auto px-6"
        >
          <motion.h2 variants={fadeUp} className="text-4xl md:text-6xl font-bold text-gray-900 text-center mb-4">
            Loved by creators
          </motion.h2>
          <motion.p variants={fadeUp} className="text-lg text-gray-500 text-center mb-16">
            Here&apos;s what our community has to say.
          </motion.p>

          <motion.div variants={stagger} className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {testimonials.map((t) => (
              <motion.div
                key={t.name}
                variants={fadeUp}
                className="bg-white border border-gray-200 rounded-2xl p-8 flex flex-col hover:shadow-lg hover:shadow-gray-200/50 hover:-translate-y-0.5 transition-all duration-300"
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

      {/* ── Pricing ────────────────────────────────────────────────── */}
      <section id="pricing" className="max-w-5xl mx-auto px-6 py-14 md:py-24">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="text-center"
        >
          <motion.div variants={fadeUp} className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-600 text-xs font-semibold mb-4">
            <Sparkles className="w-3 h-3" />
            7-day free trial included
          </motion.div>
          <motion.h2 variants={fadeUp} className="text-4xl md:text-6xl font-bold text-gray-900 mb-3">
            Simple, transparent pricing
          </motion.h2>
          <motion.p variants={fadeUp} className="text-lg text-gray-500 mb-6">
            Start with a 7-day free trial. Cancel anytime.
          </motion.p>
        </motion.div>

        {/* Billing toggle */}
        <div className="flex items-center justify-center gap-3 mb-14">
          <span className={`text-sm font-medium ${!yearly ? "text-gray-900" : "text-gray-500"}`}>
            Monthly
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={yearly}
            aria-label="Toggle yearly billing"
            onClick={() => setYearly(!yearly)}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors duration-200 ${
              yearly ? "bg-blue-600" : "bg-gray-300"
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow ring-0 transition-transform duration-200 mt-0.5 ${
                yearly ? "translate-x-[22px]" : "translate-x-0.5"
              }`}
            />
          </button>
          <span className={`text-sm font-medium ${yearly ? "text-gray-900" : "text-gray-500"}`}>
            Yearly
            <span className="ml-1.5 text-xs text-green-600 font-semibold">Save 33%</span>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-3xl mx-auto">
          {/* Free Plan card (after trial expires) */}
          <motion.div
            initial="hidden"
            whileInView="visible"
            viewport={{ once: true }}
            variants={fadeUp}
            className="relative border border-gray-200 rounded-2xl p-8 flex flex-col gap-5 bg-white"
          >
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-gray-500 mb-2">
                Free Plan
              </p>
              <div className="flex items-end gap-1">
                <span className="text-5xl font-extrabold text-gray-900">$0</span>
                <span className="text-gray-500 mb-1.5 text-sm">/forever</span>
              </div>
              <p className="text-sm text-gray-500 mt-1">After your 7-day trial ends</p>
            </div>

            <ul className="flex flex-col gap-2.5 text-sm text-gray-500 flex-1">
              {[
                "5 video uploads per day",
                "1 campaign",
                "3 view refreshes per day",
                "Manual upload only",
              ].map((item) => (
                <li key={item} className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-gray-500 shrink-0" />
                  {item}
                </li>
              ))}
            </ul>

            <div className="border-t border-gray-100 pt-3">
              <p className="text-xs font-medium text-gray-500 mb-2">Not included:</p>
              <ul className="flex flex-col gap-1.5 text-xs text-gray-500">
                {[
                  "Google Drive batch upload",
                  "Post planner templates",
                  "Video inspiration scraper",
                  "Engagement scroll bot",
                  "Auto-feedback (Discord/Slack)",
                ].map((item) => (
                  <li key={item} className="flex items-center gap-2">
                    <X className="w-3 h-3 text-gray-400 shrink-0" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>

          </motion.div>

          {/* Creator Pro plan */}
          <motion.div
            initial="hidden"
            whileInView="visible"
            viewport={{ once: true }}
            variants={fadeUp}
            className="relative border border-blue-200 rounded-2xl p-8 flex flex-col gap-5"
            style={{ background: "linear-gradient(to bottom, #eff6ff, #ffffff)" }}
          >
            <div
              className="absolute -top-3.5 left-1/2 -translate-x-1/2 text-white text-xs font-bold px-4 py-1.5 rounded-full whitespace-nowrap inline-flex items-center gap-1.5"
              style={{ backgroundColor: "#2563eb" }}
            >
              <Sparkles className="w-3 h-3" />
              MOST POPULAR
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-blue-600 mb-2">
                Creator Pro
              </p>
              <div className="flex items-end gap-1">
                <span className="text-5xl font-extrabold text-gray-900">
                  {yearly ? "$20" : "$30"}
                </span>
                <span className="text-gray-500 mb-1.5 text-sm">/month</span>
              </div>
              {yearly && (
                <p className="text-sm text-green-600 mt-1">$240/year — save $120</p>
              )}
              {!yearly && <p className="text-sm text-gray-500 mt-1">Billed monthly</p>}
            </div>

            {/* Collapsible value breakdown */}
            <button
              type="button"
              onClick={() => setBreakdownOpen((o) => !o)}
              className="w-full flex items-center justify-between rounded-xl bg-blue-50 border border-blue-100 px-4 py-3 text-sm font-semibold text-gray-800 hover:bg-blue-100/60 transition-colors"
            >
              <span>See how 1 UGC video pays for itself</span>
              <motion.span
                animate={{ rotate: breakdownOpen ? 180 : 0 }}
                transition={{ duration: 0.2 }}
              >
                <ChevronDown className="w-4 h-4 text-gray-500" />
              </motion.span>
            </button>
            <AnimatePresence initial={false}>
              {breakdownOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.25, ease: "easeInOut" }}
                  className="overflow-hidden -mt-3"
                >
                  <div className="rounded-xl bg-blue-50 border border-blue-100 p-4 text-sm">
                    <p className="font-semibold text-gray-800 mb-2">
                      1 UGC video covers the cost:
                    </p>
                    <div className="flex flex-col gap-1.5 text-gray-600 text-xs leading-relaxed">
                      <p>
                        At $25 base pay per video,{" "}
                        <span className="font-semibold text-gray-800">
                          just 1 video pays for your entire month
                        </span>
                        .
                      </p>
                      <p>
                        Manual posting takes ~20 min per video. At 3 videos/day, that&apos;s{" "}
                        <span className="font-semibold text-gray-800">30 hours/month</span> just
                        uploading.
                      </p>
                      <p>
                        RippleUGC cuts that to minutes. Use those{" "}
                        <span className="font-semibold text-gray-800">25+ extra hours to create 75 more videos</span> — worth{" "}
                        <span className="font-semibold text-emerald-600">$1,875/month</span> at $25
                        each.
                      </p>
                    </div>
                    <p className="text-[11px] text-blue-400 mt-2">
                      Based on 3 videos/day, 20 min manual posting time, $25/video base pay.
                    </p>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <ul className="flex flex-col gap-2.5 text-sm text-gray-500 flex-1">
              {[
                "30 video uploads per day",
                "5 campaigns",
                "10 view refreshes per day",
                "Google Drive batch upload",
                "Post planner templates",
                "Video inspiration scraper",
                "Engagement scroll bot",
                "Auto-feedback (Discord/Slack)",
                "Priority support",
              ].map((item) => (
                <li key={item} className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-blue-500 shrink-0" />
                  {item}
                </li>
              ))}
            </ul>

            <Link
              href="/register"
              className="text-center py-3 rounded-xl text-sm font-semibold text-white hover:opacity-90 transition-opacity"
              style={{ backgroundColor: "#2563eb" }}
            >
              Start free trial
            </Link>
            <p className="text-center text-xs text-gray-500">No credit card required. Cancel anytime.</p>
          </motion.div>

          {/* ── Brand pricing card — COMMENTED OUT ──────────────────
          <div className="relative border border-blue-200 rounded-2xl p-8 flex flex-col gap-5" style={{ background: "linear-gradient(to bottom, #eff6ff, #ffffff)" }}>
            <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 text-white text-xs font-bold px-4 py-1.5 rounded-full whitespace-nowrap" style={{ backgroundColor: "#2563eb" }}>
              FOR BRANDS
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-blue-600 mb-2">Brand</p>
              <div className="flex items-end gap-1">
                <span className="text-4xl font-extrabold text-gray-900">Contact Sales</span>
              </div>
              <p className="text-sm text-gray-500 mt-1">Custom pricing for your team</p>
            </div>
            <ul className="flex flex-col gap-2.5 text-sm text-gray-500 flex-1">
              {["Everything in Creator Pro", "Creator management dashboard", "Campaign analytics & reporting", "Automated creator payments", "Video inspiration scraper", "Invite unlimited creators", "Custom payment structures", "Dedicated support"].map((item) => (
                <li key={item} className="flex items-center gap-2.5">
                  <Check className="w-4 h-4 text-blue-500 shrink-0" />
                  {item}
                </li>
              ))}
            </ul>
            <button
              onClick={() => setShowContact(true)}
              className="text-center py-3 rounded-xl text-sm font-semibold text-white hover:opacity-90 transition-opacity cursor-pointer"
              style={{ backgroundColor: "#2563eb" }}
            >
              Talk to Sales
            </button>
          </div>
          ── END BRAND PRICING ──────────────────────────────────── */}
        </div>
      </section>

      {/* ── Competitor Comparison ──────────────────────────────────── */}
      <section className="max-w-5xl mx-auto px-6 pb-20">
        <CompetitorComparisonTable variant="light" />
      </section>

      {/* ── Final CTA ──────────────────────────────────────────────── */}
      <section className="py-14 md:py-24 bg-gray-50">
        <motion.div
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true }}
          variants={stagger}
          className="max-w-3xl mx-auto px-6 text-center"
        >
          <motion.h2 variants={fadeUp} className="text-4xl md:text-6xl font-bold text-gray-900 mb-4">
            Ready to stop posting <span className="font-display italic text-blue-600 text-[1.12em]">manually</span>?
          </motion.h2>
          <motion.p variants={fadeUp} className="text-lg text-gray-500 max-w-lg mx-auto mb-10">
            Join creators automating their UGC content pipeline with RippleUGC.
          </motion.p>
          <motion.div variants={fadeUp}>
            <Link
              href="/register"
              className="inline-block px-10 py-4 text-lg font-semibold rounded-xl text-white bg-gray-900 hover:bg-gray-800 transition-colors"
            >
              Get started free
            </Link>
          </motion.div>
          <motion.p variants={fadeIn} className="mt-4 text-sm text-gray-500">
            7-day free trial &middot; No credit card required &middot; Cancel anytime
          </motion.p>
        </motion.div>
      </section>

      {/* ── Footer ─────────────────────────────────────────────────── */}
      <footer className="border-t border-gray-200 py-16">
        <div className="max-w-6xl mx-auto px-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-6 md:gap-12">
            <div className="col-span-2 md:col-span-1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/Full-black-transparent.png" alt="RippleUGC logo" className="h-8 mb-4" />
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
