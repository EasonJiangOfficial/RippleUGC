"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Marquee } from "./Marquee";
import { TESTIMONIALS, type Testimonial } from "./testimonials";
import { useInView, useIsDesktop, usePrefersReducedMotion } from "./motion";

/** Four rows, each a different rotation of the six people so no row repeats another. */
const ROWS = [0, 2, 4, 1].map((shift) => [
  ...TESTIMONIALS.slice(shift),
  ...TESTIMONIALS.slice(0, shift),
]);

const ROW_SPEEDS = [34, 46, 28, 40];
const CYCLE_MS = 3500;
/** How wide the card gets once it has flown to the centre. */
const OPEN_WIDTH = 520;

function Avatar({ t, size = 44 }: { t: Testimonial; size?: number }) {
  return (
    <div
      className="relative flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-neutral-800 text-sm font-bold text-sky-300 ring-1 ring-white/15"
      style={{ width: size, height: size }}
    >
      {t.photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={t.photo} alt={t.name} className="h-full w-full object-cover" />
      ) : (
        <span>{t.name.slice(0, 1)}</span>
      )}
    </div>
  );
}

function CardFace({ t }: { t: Testimonial }) {
  return (
    <div className="flex h-full w-full flex-col rounded-xl border border-white/10 bg-neutral-900 p-4 text-left">
      <div className="flex items-center gap-3">
        <Avatar t={t} />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-white">{t.name}</p>
          <p className="truncate font-mono text-[11px] text-sky-400">{t.status}</p>
        </div>
      </div>
      <p className="mt-3 line-clamp-3 text-sm leading-snug text-neutral-300">{t.quote}</p>
      {t.placeholder ? (
        <p className="mt-auto pt-3 font-mono text-[9px] uppercase tracking-[0.2em] text-neutral-600">
          placeholder — photo + quote tbd
        </p>
      ) : null}
    </div>
  );
}

/**
 * Shot 27 — the testimonial wall.
 *
 * DESKTOP: clicking a card stops every row, flies the card to the centre of the
 * screen and flips it to its written description; the exit button resumes.
 * MOBILE: display only — no card clicking. Owner decision, not an oversight.
 */
export function TestimonialWall({ className = "" }: { className?: string }) {
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref, { threshold: 0.05 });
  const desktop = useIsDesktop();
  const reduced = usePrefersReducedMotion();

  const [open, setOpen] = useState<{ t: Testimonial; rect: DOMRect } | null>(null);
  const [flown, setFlown] = useState(false);
  const [cycle, setCycle] = useState(0);

  const close = useCallback(() => {
    setFlown(false);
    setOpen(null);
  }, []);

  // Fly + flip on the frame after mount so the browser has the start state.
  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => setFlown(true));
    return () => cancelAnimationFrame(id);
  }, [open]);

  // Escape closes.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  // The bottom-left cycler. Frozen while a card is open (it shows that one).
  useEffect(() => {
    if (open || !inView) return;
    const id = window.setInterval(
      () => setCycle((n) => (n + 1) % TESTIMONIALS.length),
      CYCLE_MS
    );
    return () => window.clearInterval(id);
  }, [open, inView]);

  const active = open ? open.t : TESTIMONIALS[cycle];

  const openCard = (t: Testimonial, el: HTMLElement) => {
    if (!desktop) return; // mobile is display-only
    setOpen({ t, rect: el.getBoundingClientRect() });
  };

  // Where the flown card ends up: viewport centre, scaled up, flipped.
  let flyStyle: React.CSSProperties = {};
  if (open) {
    const { rect } = open;
    const scale = OPEN_WIDTH / rect.width;
    const dx = window.innerWidth / 2 - (rect.left + rect.width / 2);
    const dy = window.innerHeight / 2 - (rect.top + rect.height / 2);
    flyStyle = {
      position: "fixed",
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      transformStyle: "preserve-3d",
      // The flown card is read-only. Left hit-testable, its 3D rendering
      // context swallows clicks aimed at the exit button in the corner.
      pointerEvents: "none",
      transform: flown
        ? `translate3d(${dx}px, ${dy}px, 0) scale(${scale}) rotateY(180deg)`
        : "translate3d(0,0,0) scale(1) rotateY(0deg)",
      transition: reduced
        ? "none"
        : "transform 620ms cubic-bezier(0.16,1,0.3,1)",
    };
  }

  return (
    <section
      ref={ref}
      className={[
        "relative flex min-h-screen w-full flex-col justify-center overflow-hidden bg-black pb-28 pt-20",
        className,
      ].join(" ")}
    >
      <div className="mb-10 px-6 md:px-12">
        <p className="font-mono text-[11px] uppercase tracking-[0.28em] text-sky-400/70">
          people already doing it
        </p>
        <h2 className="mt-2 text-3xl font-bold tracking-tight text-white md:text-5xl">
          UGC creators on Ripple
        </h2>
        {desktop ? (
          <p className="mt-2 font-mono text-xs text-neutral-500">click a card to read it</p>
        ) : null}
      </div>

      <div className="flex flex-col gap-4">
        {ROWS.map((row, ri) => (
          <Marquee
            key={ri}
            axis="x"
            speed={ROW_SPEEDS[ri]}
            reverse={ri % 2 === 1}
            paused={!!open}
            className="w-full"
          >
            {row.map((t) => {
              const inner = <CardFace t={t} />;
              return desktop ? (
                <button
                  key={t.id}
                  type="button"
                  onClick={(e) => openCard(t, e.currentTarget)}
                  className="mr-4 h-[150px] w-[300px] shrink-0 rounded-xl transition-transform duration-200 hover:-translate-y-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                >
                  {inner}
                </button>
              ) : (
                <div key={t.id} className="mr-4 h-[150px] w-[260px] shrink-0">
                  {inner}
                </div>
              );
            })}
          </Marquee>
        ))}
      </div>

      {/* the currently-active testimonial, bottom-left */}
      <div className="pointer-events-none absolute bottom-5 left-5 flex max-w-[80%] items-center gap-3 rounded-full border border-white/10 bg-neutral-900/90 py-2 pl-2 pr-4 backdrop-blur-sm md:bottom-8 md:left-8">
        <Avatar t={active} size={32} />
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold text-white">{active.name}</p>
          <p className="truncate font-mono text-[10px] text-sky-400">{active.status}</p>
        </div>
      </div>

      {/* the flown + flipped card */}
      {open ? (
        <div
          className="fixed inset-0 z-50"
          style={{ perspective: "1400px" }}
          role="dialog"
          aria-modal="true"
          aria-label={`${open.t.name} — testimonial`}
        >
          <button
            type="button"
            aria-label="Close testimonial"
            onClick={close}
            className="absolute inset-0 h-full w-full cursor-default bg-black/80"
            style={{
              opacity: flown ? 1 : 0,
              transition: reduced ? "none" : "opacity 320ms ease-out",
            }}
          />
          <div style={flyStyle}>
            {/* front — what you clicked */}
            <div className="absolute inset-0" style={{ backfaceVisibility: "hidden" }}>
              <CardFace t={open.t} />
            </div>
            {/* back — the written description */}
            <div
              className="absolute inset-0 flex flex-col justify-center rounded-xl border border-sky-400/30 bg-neutral-900 p-4 text-left"
              style={{ backfaceVisibility: "hidden", transform: "rotateY(180deg)" }}
            >
              <div className="flex items-center gap-2">
                <Avatar t={open.t} size={26} />
                <div className="min-w-0">
                  <p className="truncate text-[10px] font-semibold text-white">{open.t.name}</p>
                  <p className="truncate font-mono text-[8px] text-sky-400">{open.t.status}</p>
                </div>
              </div>
              <p className="mt-3 text-[10px] leading-relaxed text-neutral-300">{open.t.body}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={close}
            className="absolute right-5 top-5 z-10 rounded-full border border-white/20 bg-neutral-900 px-4 py-2 font-mono text-xs text-white hover:bg-neutral-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
          >
            exit ✕
          </button>
        </div>
      ) : null}
    </section>
  );
}
