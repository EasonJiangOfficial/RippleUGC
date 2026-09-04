"use client";

/**
 * THE TESTIMONIAL BAND — deeper, darker water between the still deep and the
 * floor.
 *
 * Owner, 2026-09-04: *"Create a testimonial section after the pixel field. I
 * really liked this section from this website https://www.newformcap.com/ .
 * Instead of the images have cards with the quotes of these people, along with
 * their name at the bottom. These cards should be different shades of blue and
 * the top and bottom of this section should be liquidy and fluid bouncy like
 * exactly like how it is on the website and as you scroll past the 2 rows
 * scroll faster, and the top and bottom of the fluid of the section only react
 * when scrolling just like the website, copy the general behavior and design
 * but have cards instead of words."*
 *
 * ═══ WHERE THIS IS IN THE WATER ═══════════════════════════════════════════
 * The Hall of Fame is the still deep and it is white; the pricing stage below
 * is the floor. This band is the dark water between them: `--loud`, the same
 * seabed navy the footer and the interludes use, so the page has ONE non-blue
 * non-white ground rather than a second one invented here.
 *
 * ═══ HOW THE EDGES CAN BE LIQUID WITH NO SEAM ═════════════════════════════
 * The section carries `margin-block: -EDGE_STRIP` against an equal
 * `padding-block`, so its PAINTED box grows 80px into each neighbour while its
 * CONTENT box, and therefore every other section's layout, does not move by a
 * pixel. Inside that box:
 *
 *   · a ground plate inset by `EDGE_STRIP` at both ends paints the navy body;
 *   · two 160px strips, one at each end, paint the navy on ONE side of a
 *     scroll-driven curve and leave the other side TRANSPARENT.
 *
 * So the white above and the pricing ground below are never painted over, they
 * are simply not covered, and the boundary between the two is the curve
 * itself. There is nothing to line up, which is why there is no seam to see at
 * any amplitude and why this band does not care what colour its neighbours
 * are. At rest the curve is the strip's midline, i.e. exactly the band's own
 * natural edge, and it carries a fixed 22px two-crest wave so the boundary
 * reads as liquid and not as a rule. Nothing there moves until the page does.
 *
 * ⚠️ `pointer-events` IS OFF ON THE SECTION AND BACK ON FOR THE CONTENT. The
 * overlapping 80px at each end sit ON TOP of a neighbour, and a decorative
 * strip that eats the first 80px of the pricing section's clicks would be a
 * real bug that looks like nothing.
 *
 * ═══ THE MOTION IS ONE rAF LOOP AND NO REACT STATE ════════════════════════
 * Twenty cards re-rendering at 60fps is not a thing this page can afford, so
 * the loop writes `transform` on two track elements and `d` on two paths and
 * never calls `setState`. Every number it writes comes from
 * `testimonials-liquid.ts` (velocity -> amplitude -> spring; scroll -> wrapped
 * translate), which is where they are tested. The loop only runs while the
 * band is on screen.
 *
 * ⛔ REDUCED MOTION GETS NO LOOP AT ALL. Flat edges, still rows, no spring:
 * the effect hook returns before it starts, so there is nothing to tear down
 * and nothing that can wobble.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import {
  EDGE_STRIP,
  EDGE_SPRING_REST,
  EDGE_VIEW_H,
  EDGE_VIEW_W,
  bottomEdgePath,
  edgePhase,
  edgeTarget,
  rowTranslate,
  stepSpring,
  topEdgePath,
  type SpringState,
} from "./testimonials-liquid";
import {
  QUOTE_CLAMP_LINES,
  TESTIMONIALS,
  TESTIMONIALS_ROW_TWO,
  needsExpansion,
  type Testimonial,
} from "./testimonials-data";

/** The seabed. A constant, not a palette class: the palette guard bans those. */
const GROUND = "var(--loud)";

/**
 * The card radius. `--radius-card` is 12px, which is the CONTROL radius for a
 * 320px settings card and reads mean on a 380px quote plate floating in water;
 * doubled it is 24px, still the repo's token and not a new number.
 */
const CARD_RADIUS = "calc(var(--radius-card) * 2)";

/** How opaque the role line is against its card's ink. Worst case measures 5.0:1. */
const ROLE_ALPHA = 0.84;

function TestimonialCard({
  card,
  roleLabel,
  moreLabel,
  lessLabel,
}: {
  card: Testimonial;
  roleLabel: string;
  moreLabel: string;
  lessLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const expandable = needsExpansion(card.quote, card.wide);
  const clamped = expandable && !open;

  return (
    <article
      data-testimonial={card.id}
      className={`rp-tst-card me-6 shrink-0 p-7 md:p-8 ${
        card.wide ? "w-[300px] md:w-[640px]" : "w-[300px] md:w-[380px]"
      }`}
      style={{
        background: card.ground,
        color: card.ink,
        borderRadius: CARD_RADIUS,
        /* The glass: a bright top lip, a hairline rim all round, and the shadow
           the card casts into the water below it. The rim recipe flips with the
           ink, because a white lip is invisible on a pale blue plate.

           ⚠️ THE DARK RIM IS 24% AND NOT 10%, AND THE CAPTURE IS WHY. The
           deepest card (#0C2068) sits at 1.29:1 against the band's own ground,
           which is correct for a dark plate in dark water and completely
           invisible at a 10% rim: the first shot read as loose text floating
           on the navy. Every blue that lifts off the ground collides with
           Klein, so the separation has to come from the EDGE, not the hue. A
           drop shadow cannot do it either, because a shadow on a near-black
           ground is nothing. */
        boxShadow: card.dark
          ? "inset 0 1px 0 rgba(255,255,255,0.42), inset 0 0 0 1px rgba(255,255,255,0.24), 0 18px 44px rgba(0,0,0,0.45)"
          : "inset 0 1px 0 rgba(255,255,255,0.70), inset 0 0 0 1px rgba(8,18,46,0.10), 0 18px 44px rgba(0,0,0,0.35)",
      }}
    >
      <p
        lang="en"
        className="text-[16px] leading-[1.55] md:text-[18px] md:leading-[1.6]"
        style={
          clamped
            ? {
                display: "-webkit-box",
                WebkitBoxOrient: "vertical",
                WebkitLineClamp: QUOTE_CLAMP_LINES,
                overflow: "hidden",
              }
            : undefined
        }
      >
        {card.quote}
      </p>
      {expandable ? (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="mt-3 text-[13px] font-semibold underline underline-offset-4"
          style={{ color: card.ink, opacity: ROLE_ALPHA }}
        >
          {open ? lessLabel : moreLabel}
        </button>
      ) : null}
      <footer className="mt-7 md:mt-8">
        <p className="text-[15px] font-semibold" lang="en">
          {card.name}
        </p>
        <p
          className="mt-1 text-[11px] font-semibold uppercase tracking-[0.14em]"
          style={{ color: card.ink, opacity: ROLE_ALPHA }}
        >
          {roleLabel}
        </p>
      </footer>
    </article>
  );
}

function Row({
  cards,
  trackRef,
  copyRef,
  roleLabel,
  moreLabel,
  lessLabel,
}: {
  cards: readonly Testimonial[];
  trackRef: React.RefObject<HTMLDivElement | null>;
  copyRef: React.RefObject<HTMLDivElement | null>;
  roleLabel: string;
  moreLabel: string;
  lessLabel: string;
}) {
  /* The copy is rendered TWICE and the track wraps on the width of the first,
     so the join lands exactly on the duplicate's first card. The gap lives on
     each card as `me-6` rather than as a flex `gap` on the track, because a
     gap between the two copies would not be part of the measured width and the
     wrap would jump by exactly that much, once per lap. */
  const body = (hidden: boolean, ref?: React.RefObject<HTMLDivElement | null>) => (
    <div ref={ref} className="flex w-max" aria-hidden={hidden || undefined}>
      {cards.map((card) => (
        <TestimonialCard
          key={card.id}
          card={card}
          roleLabel={roleLabel}
          moreLabel={moreLabel}
          lessLabel={lessLabel}
        />
      ))}
    </div>
  );

  return (
    /* `overflow-x: clip` and not `hidden`: this band is normal flow, but
       `overflow: hidden` creates a scroll container and any ancestor of a
       sticky element that becomes one breaks it. Clip cannot. */
    <div className="[overflow-x:clip]">
      <div ref={trackRef} className="flex w-max items-start will-change-transform">
        {body(false, copyRef)}
        {body(true)}
      </div>
    </div>
  );
}

export default function Testimonials() {
  const t = useEditorT("landing");
  const prefersReduced = useReducedMotion();

  const sectionRef = useRef<HTMLElement | null>(null);
  const topPathRef = useRef<SVGPathElement | null>(null);
  const bottomPathRef = useRef<SVGPathElement | null>(null);
  const track1Ref = useRef<HTMLDivElement | null>(null);
  const track2Ref = useRef<HTMLDivElement | null>(null);
  const copy1Ref = useRef<HTMLDivElement | null>(null);
  const copy2Ref = useRef<HTMLDivElement | null>(null);

  /* The server and the first client frame agree on this: `bulge = 0` returns
     the resting swell and nothing else, so there is no hydration mismatch and
     no first-paint flicker of a wobble nobody scrolled. It is also the frame
     reduced motion keeps, and the frame the band shows off screen. */
  const restTop = useMemo(() => topEdgePath(0, 0), []);
  const restBottom = useMemo(() => bottomEdgePath(0, 0), []);

  useEffect(() => {
    if (prefersReduced) return;

    const section = sectionRef.current;
    if (!section) return;

    let width1 = 0;
    let width2 = 0;
    const ro = new ResizeObserver(() => {
      width1 = copy1Ref.current?.offsetWidth ?? 0;
      width2 = copy2Ref.current?.offsetWidth ?? 0;
    });
    if (copy1Ref.current) ro.observe(copy1Ref.current);
    if (copy2Ref.current) ro.observe(copy2Ref.current);

    let raf = 0;
    let running = false;
    let spring: SpringState = EDGE_SPRING_REST;
    let smoothed = 0;
    let last = 0;
    let lastY = 0;
    let origin = 0;

    const frame = (now: number) => {
      const dt = last === 0 ? 1 / 60 : (now - last) / 1000;
      last = now;
      const seconds = (now - origin) / 1000;
      const y = window.scrollY;

      /* Velocity from scrollY deltas per frame. Lenis eases the page by
         writing `window.scrollTo` every frame, so this reads the EASED speed,
         which is the one the visitor can see. A light exponential smoothing
         takes the single-frame noise out without adding lag the spring would
         then have to chase. */
      const instant = dt > 0 ? (y - lastY) / dt : 0;
      lastY = y;
      smoothed += (instant - smoothed) * Math.min(1, dt * 30);

      spring = stepSpring(spring, edgeTarget(smoothed), dt);
      const phase = edgePhase(seconds, spring.value);
      topPathRef.current?.setAttribute("d", topEdgePath(spring.value, phase));
      bottomPathRef.current?.setAttribute("d", bottomEdgePath(spring.value, phase));

      if (track1Ref.current) {
        track1Ref.current.style.transform = `translate3d(${rowTranslate(y, seconds, 1, width1).toFixed(2)}px,0,0)`;
      }
      if (track2Ref.current) {
        track2Ref.current.style.transform = `translate3d(${rowTranslate(y, seconds, -1, width2).toFixed(2)}px,0,0)`;
      }

      raf = requestAnimationFrame(frame);
    };

    const start = () => {
      if (running) return;
      running = true;
      last = 0;
      lastY = window.scrollY;
      origin = performance.now();
      width1 = copy1Ref.current?.offsetWidth ?? 0;
      width2 = copy2Ref.current?.offsetWidth ?? 0;
      raf = requestAnimationFrame(frame);
    };
    const stop = () => {
      if (!running) return;
      running = false;
      cancelAnimationFrame(raf);
    };

    /* No loop while the band is off screen. The maps are pure, so resuming
       does not have to remember anything: the rows are a function of scrollY
       and the edges settle from wherever they were left. */
    const io = new IntersectionObserver(
      ([entry]) => (entry.isIntersecting ? start() : stop()),
      { rootMargin: "200px 0px" },
    );
    io.observe(section);

    return () => {
      io.disconnect();
      ro.disconnect();
      stop();
    };
  }, [prefersReduced]);

  const roleLabel = t("testimonials.role");
  const moreLabel = t("testimonials.readMore");
  const lessLabel = t("testimonials.readLess");

  return (
    <section
      ref={sectionRef}
      data-testimonials=""
      aria-labelledby="testimonials-heading"
      className="relative"
      style={{
        /* The overlap. See the docblock: paint grows, layout does not. */
        marginBlock: `-${EDGE_STRIP}px`,
        paddingBlock: `${EDGE_STRIP}px`,
        zIndex: 1,
        pointerEvents: "none",
      }}
    >
      {/* The navy body, inset by one strip at each end so a curve that dips
          INTO the band uncovers the neighbour instead of finding more navy. */}
      <div
        aria-hidden
        className="absolute"
        style={{
          insetInlineStart: 0,
          insetInlineEnd: 0,
          top: `${EDGE_STRIP}px`,
          bottom: `${EDGE_STRIP}px`,
          background: GROUND,
          zIndex: 0,
        }}
      />
      <svg
        aria-hidden
        className="absolute block"
        viewBox={`0 0 ${EDGE_VIEW_W} ${EDGE_VIEW_H}`}
        preserveAspectRatio="none"
        style={{
          insetInlineStart: 0,
          insetInlineEnd: 0,
          top: 0,
          inlineSize: "100%",
          blockSize: `${EDGE_VIEW_H}px`,
          zIndex: 1,
        }}
      >
        <path ref={topPathRef} d={restTop} fill={GROUND} />
      </svg>
      <svg
        aria-hidden
        className="absolute block"
        viewBox={`0 0 ${EDGE_VIEW_W} ${EDGE_VIEW_H}`}
        preserveAspectRatio="none"
        style={{
          insetInlineStart: 0,
          insetInlineEnd: 0,
          bottom: 0,
          inlineSize: "100%",
          blockSize: `${EDGE_VIEW_H}px`,
          zIndex: 1,
        }}
      >
        <path ref={bottomPathRef} d={restBottom} fill={GROUND} />
      </svg>

      <div
        className="relative flex min-h-[110svh] flex-col justify-center gap-10 py-20 md:gap-14 md:py-28"
        style={{ zIndex: 2, pointerEvents: "auto" }}
      >
        {/* Two columns from `md` up, and not a stack with a ragged right half:
            the heading is 16ch and the caption 46ch, so a single column leaves
            most of a 1440 viewport empty beside them. The caption sits on the
            end side, bottom-aligned to the heading's last line. */}
        <header className="landing-container md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] md:items-end md:gap-x-16">
          <div>
            <p
              className="text-[11px] font-semibold uppercase tracking-[0.14em]"
              style={{ color: "var(--loud-muted)" }}
            >
              {t("testimonials.eyebrow")}
            </p>
            <h2
              id="testimonials-heading"
              className="mt-4 max-w-[16ch] text-[clamp(2.1rem,5vw,4rem)] font-extrabold leading-[1.02] tracking-[-0.03em]"
              style={{ color: "var(--loud-text)" }}
            >
              {t("testimonials.heading")}
            </h2>
          </div>
          <p
            className="mt-5 max-w-[46ch] text-[16px] leading-[1.6] md:mt-0 md:pb-2 md:text-[17px]"
            style={{ color: "var(--loud-muted)" }}
          >
            {t("testimonials.caption")}
          </p>
        </header>

        <div className="flex flex-col gap-6">
          <Row
            cards={TESTIMONIALS}
            trackRef={track1Ref}
            copyRef={copy1Ref}
            roleLabel={roleLabel}
            moreLabel={moreLabel}
            lessLabel={lessLabel}
          />
          {/* At 375 one row is the whole band: two 300px rows crossing each
              other on a phone is noise, not water. */}
          <div className="hidden md:block">
            <Row
              cards={TESTIMONIALS_ROW_TWO}
              trackRef={track2Ref}
              copyRef={copy2Ref}
              roleLabel={roleLabel}
              moreLabel={moreLabel}
              lessLabel={lessLabel}
            />
          </div>
        </div>
      </div>

      {/* The 4px hover lift. A `:hover` rule cannot be written as an inline
          style, and `app/globals.css` belongs to another unit this round, so
          it ships with the component that owns the class. Reduced motion keeps
          the lift but drops the transition, per the page's own rule that
          reduced motion gets the final frame and not a zero-duration one. */}
      <style>{`
        .rp-tst-card { transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1); }
        .rp-tst-card:hover { transform: translateY(-4px); }
        @media (prefers-reduced-motion: reduce) {
          .rp-tst-card { transition: none; }
        }
      `}</style>
    </section>
  );
}
