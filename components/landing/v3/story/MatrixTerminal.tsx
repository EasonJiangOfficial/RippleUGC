"use client";

import { useEffect, useRef, useState } from "react";
import { StillPlaceholder } from "./StillPlaceholder";
import { useInView, usePrefersReducedMotion } from "./motion";

/** Shot 25. COPY IS FINAL — verbatim. */
export const RIPPLE_LINE =
  "Instead of taking 2 months I built a tool that simplifies it for you in minutes. Ripple optimizes your workflow and can help you get to those 10k months.";

/** Shot 24's first line. Verbatim. */
export const LAUNCH_LINE = "launching ripple ugc";

type Line = { text: string; kind: "cmd" | "junk" | "real" | "break" };

/**
 * Fake code. Written out literally rather than randomised — a Math.random()
 * here would differ between the server and the client render and blow up
 * hydration.
 */
const JUNK_A = [
  "import { workflow } from '@ripple/core'",
  "0x4f2a  mount fs://creator/queue  ok",
  "resolving 14 dependencies ................ done",
  "spawn worker[1] worker[2] worker[3]",
  "warmup.schedule(tiktok, instagram, youtube)",
  "compile shaders  ▓▓▓▓▓▓▓▓▓▓  100%",
  "edit.pipeline: cut → caption → export",
  "0xff01  handshake accepted  latency 12ms",
];

const JUNK_B = [
  "post.queue.flush()  → 4 platforms",
  "analytics.stream: open",
  "0x9c31  payout ledger synced",
  "portfolio.rebuild()  ok",
  "agent.listen(inbox)  ready",
  "cache warm  ▓▓▓▓▓▓▓▓▓▓  100%",
  "gc: 0 leaked handles",
  "0x0000  shutting down render loop",
  "session closed",
];

const REAL_LINES = [
  "Instead of taking 2 months I built a tool that",
  "simplifies it for you in minutes. Ripple optimizes",
  "your workflow and can help you get to those 10k months.",
];

// Guard against the copy drifting from the constant while it is line-wrapped.
if (REAL_LINES.join(" ") !== RIPPLE_LINE) {
  throw new Error("MatrixTerminal: REAL_LINES no longer spells RIPPLE_LINE");
}

const SCRIPT: Line[] = [
  { text: LAUNCH_LINE, kind: "cmd" },
  ...JUNK_A.map((text) => ({ text, kind: "junk" as const })),
  { text: "", kind: "break" },
  ...REAL_LINES.map((text) => ({ text, kind: "real" as const })),
  { text: "", kind: "break" },
  ...JUNK_B.map((text) => ({ text, kind: "junk" as const })),
];

const LINE_MS = 150;

/** The blue matrix rain. Canvas, rAF-driven, paused off-screen. */
function MatrixRain({ active }: { active: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !active) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const GLYPHS = "アイウエオカキクケコサシスセソ0123456789<>/\\{}[]=+*#$%".split("");
    const FONT = 14;
    let cols = 0;
    let drops: number[] = [];

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(rect.width / FONT);
      drops = Array.from({ length: cols }, () => Math.random() * -50);
      ctx.clearRect(0, 0, rect.width, rect.height);
    };
    resize();
    window.addEventListener("resize", resize);

    let last = 0;
    const step = (now: number) => {
      rafRef.current = requestAnimationFrame(step);
      if (now - last < 55) return; // ~18fps: the classic stepped look, and cheap
      last = now;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      ctx.fillStyle = "rgba(0,0,0,0.09)";
      ctx.fillRect(0, 0, w, h);
      ctx.font = `${FONT}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      for (let i = 0; i < cols; i++) {
        const g = GLYPHS[(Math.random() * GLYPHS.length) | 0];
        const y = drops[i] * FONT;
        ctx.fillStyle = "#bae6fd";
        ctx.fillText(g, i * FONT, y);
        ctx.fillStyle = "rgba(56,189,248,0.55)";
        ctx.fillText(g, i * FONT, y - FONT);
        drops[i] = y > h && Math.random() > 0.975 ? 0 : drops[i] + 1;
      }
    };
    rafRef.current = requestAnimationFrame(step);

    return () => {
      cancelAnimationFrame(rafRef.current);
      window.removeEventListener("resize", resize);
    };
  }, [active]);

  return <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden />;
}

/**
 * Shots 24–26 — the blue matrix rain, the terminal that boots Ripple, the real
 * copy loading after the line break, then everything going black.
 */
export function MatrixTerminal({ className = "" }: { className?: string }) {
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref, { threshold: 0.25 });
  const reduced = usePrefersReducedMotion();
  const [shown, setShown] = useState(0);

  // Line-by-line reveal. Reduced motion gets the whole terminal at once.
  useEffect(() => {
    if (reduced) {
      setShown(SCRIPT.length);
      return;
    }
    if (!inView) return;
    const id = window.setInterval(() => {
      setShown((n) => {
        if (n >= SCRIPT.length) {
          window.clearInterval(id);
          return n;
        }
        return n + 1;
      });
    }, LINE_MS);
    return () => window.clearInterval(id);
  }, [inView, reduced]);

  const done = shown >= SCRIPT.length;
  const realReached = shown > SCRIPT.findIndex((l) => l.kind === "real");

  return (
    <section
      ref={ref}
      className={[
        "relative flex min-h-screen w-full items-center overflow-hidden bg-black px-6 py-20 md:px-12",
        className,
      ].join(" ")}
    >
      <MatrixRain active={inView && !reduced} />

      <div className="relative mx-auto flex w-full max-w-6xl flex-col gap-10 md:flex-row md:items-center md:gap-14">
        {/* the terminal */}
        <div className="w-full md:w-[58%]">
          <div className="rounded-xl border border-sky-400/30 bg-black/70 p-4 font-mono text-[12px] leading-relaxed text-sky-300 shadow-[0_0_60px_rgba(56,189,248,0.15)] backdrop-blur-sm md:p-6 md:text-sm">
            {SCRIPT.slice(0, shown).map((l, i) =>
              l.kind === "break" ? (
                <div key={i} className="h-4" />
              ) : (
                <p
                  key={i}
                  className={
                    l.kind === "real"
                      ? "text-base text-white md:text-xl"
                      : l.kind === "cmd"
                        ? "text-sky-200"
                        : "text-sky-400/60"
                  }
                >
                  {l.kind === "junk" ? (
                    <span className="text-sky-400/30">{"  "}</span>
                  ) : (
                    <span className="text-sky-500">{"> "}</span>
                  )}
                  {l.text}
                </p>
              )
            )}
            {!done && !reduced ? (
              <span className="inline-block h-4 w-2 animate-pulse bg-sky-300 align-middle" />
            ) : null}
          </div>
        </div>

        {/* what the terminal is talking about */}
        <div
          className="flex w-full flex-col gap-4 md:w-[42%]"
          style={{
            opacity: realReached ? 1 : 0,
            transform: realReached ? "translate3d(0,0,0)" : "translate3d(0,16px,0)",
            transition: reduced ? "none" : "opacity 600ms ease-out, transform 600ms ease-out",
          }}
        >
          {/* the 10k+ months graphic */}
          <div className="rounded-xl border border-sky-400/30 bg-sky-950/40 p-5 text-center">
            <p className="font-mono text-[10px] uppercase tracking-[0.24em] text-sky-400/70">
              what it&apos;s for
            </p>
            <p className="mt-2 font-mono text-4xl font-bold text-white md:text-5xl">$10k+</p>
            <p className="mt-1 font-mono text-sm text-sky-300">months</p>
          </div>

          <StillPlaceholder
            tone="dark"
            label="Ripple interface — screen recording"
            sub="real capture arrives later"
            className="aspect-video w-full"
          />
        </div>
      </div>

      {/* shot 26 — everything goes black */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-black"
        style={{
          opacity: done && !reduced ? 1 : 0,
          transition: "opacity 1200ms ease-in 600ms",
        }}
      />
    </section>
  );
}
