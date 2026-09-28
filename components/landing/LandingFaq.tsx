"use client";

/**
 * LandingFaq — the questions, on the seabed, directly above the footer.
 *
 * Owner, 2026-09-28: *"create an faq section right above the footer"*.
 *
 * ═══ WHERE IT IS IN THE WATER ═════════════════════════════════════════════
 * DESIGN.md § The water story: pricing and the footer are the floor, and the
 * footer is the seabed's rock (`--loud`). This section IS the top of that
 * rock: same ground as the footer, so FAQ and footer read as one floor with
 * no seam between them (the footer's own rule: space separates, never a line).
 *
 * The one transition is where the pricing stage's water meets the rock, and
 * it is the page's own liquid edge: the SAME maths the testimonial band uses
 * (`testimonials-liquid.ts`, resting wave that breathes, swells with scroll
 * speed, settles on a spring), not a second water. It sits inside this
 * section's own top padding and overlaps nothing, because the stage's
 * Back/Next bar lives in its last 60px and a crest must never cover it.
 *
 * ⚠️ THE SHORE PLATE FOLLOWS THE STAGE'S GROUND. The typeform re-grounds
 * itself per question (Klein, midnight, pale blue, white; the reveal is
 * Klein). The strip above the curve has to be whatever colour the stage is
 * RIGHT NOW or a band of the wrong water appears under it, so `--faq-shore`
 * is chosen with `:has([data-flow-ground=…])` against the same tokens
 * app/globals.css paints each ground with.
 *
 * ═══ THE ACCORDION ═══════════════════════════════════════════════════════
 * Buttons with `aria-expanded` + `aria-controls`, any number open at once.
 * The panel opens on a `grid-template-rows: 0fr → 1fr` transition (a real
 * height animation with no measuring), and a closed panel is `inert` so its
 * text is neither tabbable nor read. Reduced motion: no transition, and a
 * still, resting edge with no loop.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import { LANDING_FAQ_GROUPS, LANDING_FAQ_VARS } from "@/lib/landing/faq";
import {
  EDGE_SPRING_REST,
  EDGE_VIEW_H,
  EDGE_VIEW_W,
  edgeSwell,
  stepPhase,
  stepSpring,
  topEdgePath,
  type SpringState,
} from "./testimonials-liquid";

export default function LandingFaq() {
  const t = useEditorT("landing");
  const prefersReduced = useReducedMotion();
  const sectionRef = useRef<HTMLElement | null>(null);
  const edgeRef = useRef<SVGPathElement | null>(null);
  const restEdge = useMemo(() => topEdgePath(0, 0), []);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /* The edge loop: Testimonials' own, minus the rows. Runs only on screen. */
  useEffect(() => {
    if (prefersReduced) return;
    const section = sectionRef.current;
    if (!section) return;

    let raf = 0;
    let running = false;
    let spring: SpringState = EDGE_SPRING_REST;
    let phase = 0;
    let smoothed = 0;
    let last = 0;
    let lastY = 0;

    const frame = (now: number) => {
      const dt = last === 0 ? 1 / 60 : (now - last) / 1000;
      last = now;
      const y = window.scrollY;
      const instant = dt > 0 ? (y - lastY) / dt : 0;
      lastY = y;
      smoothed += (instant - smoothed) * Math.min(1, dt * 30);
      spring = stepSpring(spring, edgeSwell(smoothed), dt);
      phase = stepPhase(phase, dt, smoothed);
      edgeRef.current?.setAttribute("d", topEdgePath(spring.value, phase));
      raf = requestAnimationFrame(frame);
    };
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !running) {
          running = true;
          last = 0;
          lastY = window.scrollY;
          raf = requestAnimationFrame(frame);
        } else if (!entry.isIntersecting && running) {
          running = false;
          cancelAnimationFrame(raf);
        }
      },
      { rootMargin: "200px 0px" },
    );
    io.observe(section);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [prefersReduced]);

  return (
    <section
      ref={sectionRef}
      id="faq"
      data-landing-anchor
      aria-labelledby="faq-heading"
      className="landing-faq relative"
      style={{ background: "var(--loud)", color: "var(--loud-text)" }}
    >
      {/* The shore: the stage's current water, under the transparent side of
          the curve. The curve's navy side is the rock rising to meet it. */}
      <div
        aria-hidden
        className="landing-faq-shore absolute inset-x-0 top-0"
        style={{ blockSize: `${EDGE_VIEW_H}px` }}
      />
      <svg
        aria-hidden
        className="absolute inset-x-0 top-0 block"
        viewBox={`0 0 ${EDGE_VIEW_W} ${EDGE_VIEW_H}`}
        preserveAspectRatio="none"
        style={{ inlineSize: "100%", blockSize: `${EDGE_VIEW_H}px` }}
      >
        <path ref={edgeRef} d={restEdge} fill="var(--loud)" />
      </svg>

      <div
        className="landing-container relative grid gap-12 pb-8 md:grid-cols-12 md:gap-10 md:pb-4"
        style={{ paddingBlockStart: `${EDGE_VIEW_H + 24}px` }}
      >
        <header className="md:col-span-5 lg:col-span-4">
          {/* 104px clears the floating nav pill (12px inset + 56px tall) with
              the same air it has above it. NOT `var(--nav-height)`: the
              landing re-declares that token as 0px because its nav floats. */}
          <div className="md:sticky" style={{ insetBlockStart: "104px" }}>
            <p className="landing-eyebrow" style={{ color: "var(--loud-muted)" }}>
              {t("faq.eyebrow")}
            </p>
            <h2
              id="faq-heading"
              className="mt-4 text-[clamp(2.1rem,5vw,4.25rem)] font-extrabold leading-[1.02] tracking-[-0.03em]"
            >
              {t("faq.heading")}
            </h2>
            <p
              className="mt-5 max-w-[34ch] text-[15px] leading-[1.6] md:text-base"
              style={{ color: "var(--loud-muted)" }}
            >
              {t("faq.lede")}
            </p>
          </div>
        </header>

        <div className="flex flex-col gap-12 md:col-span-7 lg:col-span-8 md:gap-14">
          {LANDING_FAQ_GROUPS.map((group) => (
            <div key={group.id} data-faq-group={group.id}>
              <h3 className="landing-eyebrow mb-3" style={{ color: "var(--loud-link)" }}>
                {t(group.title)}
              </h3>
              <ul className="flex flex-col">
                {group.items.map((item) => {
                  const isOpen = open.has(item.id);
                  const qId = `faq-q-${item.id}`;
                  const aId = `faq-a-${item.id}`;
                  return (
                    <li
                      key={item.id}
                      data-faq-item={item.id}
                      data-open={isOpen ? "" : undefined}
                      className="landing-faq-item"
                      style={{ borderBlockStart: "1px solid var(--loud-hairline)" }}
                    >
                      <h4 className="m-0">
                        <button
                          type="button"
                          id={qId}
                          aria-expanded={isOpen}
                          aria-controls={aId}
                          onClick={() => toggle(item.id)}
                          className="landing-faq-q flex w-full cursor-pointer items-center justify-between gap-6 py-5 text-start text-[17px] font-semibold leading-[1.35] md:py-6 md:text-[19px]"
                        >
                          <span>{t(item.q, LANDING_FAQ_VARS)}</span>
                          <span aria-hidden className="landing-faq-icon" />
                        </button>
                      </h4>
                      <div
                        id={aId}
                        role="region"
                        aria-labelledby={qId}
                        inert={!isOpen}
                        className="landing-faq-panel"
                      >
                        <div className="overflow-hidden">
                          <p
                            className="max-w-[62ch] pb-6 text-[15px] leading-[1.65] md:text-base"
                            style={{ color: "var(--loud-muted)" }}
                          >
                            {t(item.a, LANDING_FAQ_VARS)}
                          </p>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </div>

      {/* Component-owned CSS, the Testimonials pattern: `:has()` and the
          panel's row transition cannot be inline styles. */}
      <style>{`
        .landing-faq { --faq-shore: var(--landing-blue); }
        body:has([data-flow-ground="1"]) .landing-faq { --faq-shore: var(--accent-midnight); }
        body:has([data-flow-ground="2"]) .landing-faq { --faq-shore: var(--landing-ink-on-blue-muted); }
        body:has([data-flow-ground="3"]) .landing-faq { --faq-shore: #ffffff; }
        .landing-faq-shore {
          background: var(--faq-shore);
          transition: background-color var(--duration-state) ease;
        }
        .landing-faq-panel {
          display: grid;
          grid-template-rows: 0fr;
          transition: grid-template-rows 360ms cubic-bezier(0.22, 1, 0.36, 1);
        }
        .landing-faq-item[data-open] .landing-faq-panel { grid-template-rows: 1fr; }
        .landing-faq-q { transition: color 200ms ease; }
        @media (hover: hover) { .landing-faq-q:hover { color: var(--loud-link); } }
        .landing-faq-q:focus-visible {
          outline: 2px solid var(--loud-link);
          outline-offset: 4px;
          border-radius: 2px;
        }
        /* Plus to minus: the vertical stroke folds flat. */
        .landing-faq-icon {
          position: relative;
          flex: none;
          inline-size: 16px;
          block-size: 16px;
        }
        .landing-faq-icon::before,
        .landing-faq-icon::after {
          content: "";
          position: absolute;
          inset-inline: 0;
          inset-block-start: 7px;
          block-size: 2px;
          background: currentColor;
          transition: transform 360ms cubic-bezier(0.22, 1, 0.36, 1);
        }
        .landing-faq-icon::after { transform: rotate(90deg); }
        .landing-faq-item[data-open] .landing-faq-icon::after { transform: rotate(0deg); }
        @media (prefers-reduced-motion: reduce) {
          .landing-faq-panel,
          .landing-faq-shore,
          .landing-faq-q,
          .landing-faq-icon::before,
          .landing-faq-icon::after { transition: none; }
        }
      `}</style>
    </section>
  );
}
