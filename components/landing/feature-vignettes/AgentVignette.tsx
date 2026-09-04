"use client";

/**
 * VIGNETTE — THE RIPPLE AGENT, typing an answer.
 *
 * Reproduces `components/inspiration/AskPanelFullPage.tsx` in miniature: a
 * question from the creator, then the agent's reply arriving a line at a time
 * with a citation chip under it. The dark circular trigger in the corner is the
 * one captured from `/review/harness/ripple-agent-full` — it is the only part
 * of the agent a visitor has already seen, so it is the part that makes the
 * miniature recognisable.
 *
 * ⚠️ THE TYPING IS A CLIP-PATH, NOT A CHARACTER TIMER. A per-character
 * `setState` is one React render per frame, six cards deep, on a page that is
 * already running a WebGL hero and two pinned scroll tracks. `inset()` on a
 * wrapper animates on the compositor and produces the identical picture — the
 * text is laid out once and progressively revealed — so the whole loop costs
 * no main-thread work after mount.
 */

import { motion } from "framer-motion";

import { LOOP, MiniAvatar, MiniBar, MiniPill, VP } from "./vignette-chrome";

export default function AgentVignette({ reduced }: { reduced: boolean }) {
  /** Reduced motion: the final frame, fully revealed, with no repeat. */
  const reveal = reduced
    ? { clipPath: "inset(0 0% 0 0)" }
    : {
        clipPath: ["inset(0 100% 0 0)", "inset(0 0% 0 0)"],
      };

  return (
    <div
      className="relative h-full w-full overflow-hidden rounded-card px-4 pt-4"
      style={{
        background: VP.canvas,
        border: `1px solid ${VP.hairline}`,
      }}
    >
      {/* ── The creator's question ─────────────────────────────────── */}
      <div className="mb-3 flex justify-end">
        <div
          className="max-w-[78%] rounded-card rounded-ee-badge px-2.5 py-2"
          style={{ background: VP.primary }}
        >
          <span className="block h-[5px] w-[86px] rounded-full" style={{ background: "rgba(255,255,255,0.92)" }} />
          <span className="mt-[5px] block h-[5px] w-[52px] rounded-full" style={{ background: "rgba(255,255,255,0.62)" }} />
        </div>
      </div>

      {/* ── The agent's reply, revealed left to right ───────────────── */}
      <div className="flex items-start gap-2">
        <span
          className="mt-[2px] flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full"
          style={{ background: VP.ink }}
        >
          <span
            className="block h-[7px] w-[7px] rounded-full"
            style={{ border: `1.5px solid ${VP.primary}` }}
          />
        </span>

        <div
          className="min-w-0 flex-1 rounded-card rounded-ss-badge px-2.5 py-2"
          style={{ background: VP.paper, border: `1px solid ${VP.hairline}` }}
        >
          <motion.div
            className="space-y-[5px]"
            initial={reduced ? false : { clipPath: "inset(0 100% 0 0)" }}
            animate={reveal}
            transition={reduced ? undefined : { ...LOOP, duration: 1.4 }}
          >
            <MiniBar w="100%" tone={0.14} />
            <MiniBar w="92%" tone={0.14} />
            <MiniBar w="64%" tone={0.14} />
          </motion.div>

          {/* The citation chip the real agent appends under a researched
              answer (`components/inspiration/ask-citation-cards`). */}
          <motion.div
            className="mt-2 flex items-center gap-1.5"
            initial={reduced ? false : { opacity: 0, y: 4 }}
            animate={reduced ? { opacity: 1, y: 0 } : { opacity: [0, 1], y: [4, 0] }}
            transition={
              reduced ? undefined : { ...LOOP, duration: 0.4, delay: 1.3 }
            }
          >
            <MiniPill tint="#e8effb" ink={VP.primary}>
              <span
                className="block h-[5px] w-[5px] rounded-full"
                style={{ background: VP.primary }}
              />
              {/* i18n-exempt: a simulated citation count inside a picture of the product */}
              <span>3</span>
            </MiniPill>
            <MiniBar w={54} tone={0.08} />
          </motion.div>
        </div>
      </div>

      {/* ── The typing indicator, under the reply ───────────────────── */}
      <div className="ms-[26px] mt-2 flex items-center gap-1">
        {[0, 1, 2].map((i) => (
          <motion.span
            key={i}
            className="block h-[4px] w-[4px] rounded-full"
            style={{ background: VP.dim }}
            initial={false}
            animate={reduced ? { opacity: 0.35 } : { opacity: [0.2, 0.9, 0.2] }}
            transition={
              reduced
                ? undefined
                : {
                    duration: 1.1,
                    repeat: Infinity,
                    delay: i * 0.15,
                    ease: "easeInOut",
                  }
            }
          />
        ))}
      </div>

      {/* ── A row of the creator's own context, cropped by the frame ── */}
      <div
        className="mt-4 flex items-center gap-2 rounded-t-control px-2.5 py-2"
        style={{ background: VP.paper, border: `1px solid ${VP.hairline}`, borderBottom: "none" }}
      >
        {/* i18n-exempt: a simulated creator initial */}
        <MiniAvatar seed="M" />
        <MiniBar w={74} tone={0.12} />
        <span className="ms-auto">
          <MiniBar w={22} tone={0.08} />
        </span>
      </div>
    </div>
  );
}
