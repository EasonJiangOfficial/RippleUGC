"use client";

/**
 * VIGNETTE — FINANCE AND METRIC TRACKING.
 *
 * Two real screens compressed into one picture, because in the product they
 * are two clicks apart and on the card they are one idea: the earnings figure
 * and paid-day tint from `/finances` (captured off
 * `/review/harness/finances-earnings-calendar` — tinted cells at #dcefe4, the
 * green figure at #136c33, hairline day cells, the stat tiles along the
 * bottom), and the views curve from `/dashboard`.
 *
 * ═══ THE TWO ANIMATIONS, AND WHY NEITHER IS A REACT RENDER ═════════════════
 * A drawn line and a counting number are the two motions that most often ship
 * as `setState` in a `requestAnimationFrame`, i.e. sixty renders a second, six
 * cards at once.
 *
 *   · THE LINE uses SVG `pathLength` with `stroke-dasharray`, animated by
 *     framer-motion straight onto the attribute. No React, no geometry maths,
 *     and it is correct at any width because `pathLength="1"` normalises the
 *     path to a unit length whatever its real one is.
 *   · THE COUNTERS write `textContent` from a motion-value subscription in an
 *     effect. The SETTLED value is what renders on the server and on the first
 *     client pass, so the markup is complete before a single frame runs —
 *     which is also why the test can read the final figures, and why a
 *     reduced-motion visitor simply never has the effect do anything.
 *
 * ⚠️ THE FIGURES ARE THE SEEDED DEV NUMBERS, NOT INVENTED CLAIMS. $345.00 this
 * month and 2.6K on the top video are what the local seed renders. Nothing on
 * this card is a promise about what a creator earns, and it must not become
 * one: if this ever needs to show a bigger number, that is a marketing claim
 * and it needs the owner, not a nicer-looking constant.
 */

import { animate, motion, useMotionValue } from "framer-motion";
import { useEffect, useRef } from "react";

import { MiniBar, VP } from "./vignette-chrome";

/** The settled values. Rendered as text on the server; counted up on the client. */
const MONEY_TO = 345;
const VIEWS_TO = 2.6;

/** The views curve. `pathLength="1"` makes the draw independent of its length. */
const SPARK_D =
  "M0 40 L14 36 L28 38 L42 28 L56 30 L70 20 L84 23 L98 12 L112 15 L126 5";

function useCountUp(
  to: number,
  format: (v: number) => string,
  reduced: boolean,
) {
  const ref = useRef<HTMLSpanElement>(null);
  const mv = useMotionValue(0);

  useEffect(() => {
    if (reduced) return;
    const node = ref.current;
    if (!node) return;
    const unsubscribe = mv.on("change", (v) => {
      node.textContent = format(v);
    });
    const controls = animate(mv, to, {
      duration: 1.6,
      ease: [0.16, 1, 0.3, 1],
      repeat: Infinity,
      repeatDelay: 2.2,
      repeatType: "loop",
    });
    return () => {
      controls.stop();
      unsubscribe();
      // Put the settled figure back, so a card that scrolls out mid-count is
      // never frozen on a partial number.
      node.textContent = format(to);
    };
  }, [mv, to, format, reduced]);

  return ref;
}

const money = (v: number) => `$${v.toFixed(2)}`;
const views = (v: number) => `${v.toFixed(1)}K`;

export default function EarningsVignette({ reduced }: { reduced: boolean }) {
  const moneyRef = useCountUp(MONEY_TO, money, reduced);
  const viewsRef = useCountUp(VIEWS_TO, views, reduced);

  return (
    <div
      className="relative h-full w-full overflow-hidden rounded-card p-4"
      style={{ background: VP.canvas, border: `1px solid ${VP.hairline}` }}
    >
      {/* ── The two figures ─────────────────────────────────────────── */}
      <div className="mb-3 flex items-end gap-5">
        <div>
          <span className="mb-1 block text-[8px] font-semibold uppercase tracking-[0.09em]" style={{ color: VP.dim }}>
            {/* i18n-exempt: a simulated stat label inside a picture of the product */}
            This month
          </span>
          <span
            ref={moneyRef}
            className="block text-[19px] font-bold leading-none tabular-nums"
            style={{ color: VP.success }}
          >
            {money(MONEY_TO)}
          </span>
        </div>
        <div>
          <span className="mb-1 block text-[8px] font-semibold uppercase tracking-[0.09em]" style={{ color: VP.dim }}>
            {/* i18n-exempt: a simulated stat label inside a picture of the product */}
            Top video
          </span>
          <span
            ref={viewsRef}
            className="block text-[19px] font-bold leading-none tabular-nums"
            style={{ color: VP.ink }}
          >
            {views(VIEWS_TO)}
          </span>
        </div>
      </div>

      {/* ── The views curve, drawing itself ─────────────────────────── */}
      <div
        className="mb-3 rounded-control px-2.5 pb-2 pt-2.5"
        style={{ background: VP.paper, border: `1px solid ${VP.hairline}` }}
      >
        <svg viewBox="0 0 126 46" className="h-[46px] w-full" aria-hidden="true">
          <defs>
            <linearGradient id="fc-spark-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={VP.primary} stopOpacity="0.22" />
              <stop offset="100%" stopColor={VP.primary} stopOpacity="0" />
            </linearGradient>
          </defs>
          <motion.path
            d={`${SPARK_D} L126 46 L0 46 Z`}
            fill="url(#fc-spark-fill)"
            initial={reduced ? false : { opacity: 0 }}
            animate={reduced ? { opacity: 1 } : { opacity: [0, 0, 1] }}
            transition={
              reduced
                ? undefined
                : { duration: 1.8, repeat: Infinity, repeatDelay: 2, times: [0, 0.55, 1] }
            }
          />
          <motion.path
            d={SPARK_D}
            fill="none"
            stroke={VP.primary}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            pathLength={1}
            initial={reduced ? false : { pathLength: 0 }}
            animate={reduced ? { pathLength: 1 } : { pathLength: [0, 1, 1] }}
            transition={
              reduced
                ? undefined
                : {
                    duration: 1.8,
                    repeat: Infinity,
                    repeatDelay: 2,
                    times: [0, 0.62, 1],
                    ease: [0.16, 1, 0.3, 1],
                  }
            }
          />
        </svg>
      </div>

      {/* ── The paid days off the real earnings calendar ────────────── */}
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: 14 }, (_, i) => {
          const paid = [2, 5, 9, 11].includes(i);
          return (
            <motion.div
              key={i}
              className="flex h-[22px] items-center justify-center rounded-badge"
              style={{
                background: paid ? VP.successTint : VP.paper,
                border: `1px solid ${paid ? "rgba(19, 108, 51, 0.22)" : VP.hairline}`,
              }}
              initial={reduced ? false : { opacity: paid ? 0.35 : 1 }}
              animate={
                reduced || !paid ? { opacity: 1 } : { opacity: [0.35, 1, 1] }
              }
              transition={
                reduced || !paid
                  ? undefined
                  : {
                      duration: 1.6,
                      repeat: Infinity,
                      repeatDelay: 2.2,
                      delay: i * 0.05,
                      times: [0, 0.4, 1],
                    }
              }
            >
              {paid ? (
                <span
                  className="block h-[4px] w-[10px] rounded-full"
                  style={{ background: VP.success }}
                />
              ) : (
                <MiniBar w={8} h={3} tone={0.06} />
              )}
            </motion.div>
          );
        })}
      </div>
    </div>
  );
}
