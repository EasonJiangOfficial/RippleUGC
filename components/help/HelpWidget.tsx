"use client";

/**
 * THE RIPPLE AGENT TRIGGER — the app-wide entry point to the one agent.
 *
 * ═══ WHAT THIS REPLACED, AND WHY IT IS STILL THIS FILE ═════════════════════
 * This used to be a circular "?" button (`MessageCircleQuestion`, aria-label
 * "Open help") that opened a 380px popover with two tabs, Help and Feedback.
 * The owner's direction (2026-08-16): *"theres a help bot and an inspo bot,
 * can you combine them into one ripple bot? for the circle question thing for
 * the help bot replace it with the ripple icon and when the person hits it, it
 * goes into the full screen agent mode"*.
 *
 * So the trigger is now the real Ripple mark and it opens the full-screen
 * agent. The FILE PATH and the exported name are deliberately unchanged:
 * `components/layout/AppLayout.tsx` mounts it and
 * `AppLayout.onboarding-gate.test.tsx` mocks this exact module specifier.
 * Renaming both would have been churn for no reader.
 *
 * ═══ THE POPOVER'S TWO TABS, AND WHERE EACH ONE WENT ═══════════════════════
 *  · HELP  → the agent itself. `components/help/HelpChat.tsx` is deleted: its
 *    job (stream POST /api/help/chat into a thread) now lives in `AskPanel`'s
 *    `submitHelp`, behind `classifyRippleAgentRoute`, so a product question
 *    still answers in about a second while a corpus question goes to the
 *    queued research path. One bot to the user, two paths underneath.
 *  · FEEDBACK → still `components/help/FeedbackForm.tsx`, unchanged, opened
 *    from the agent's sidebar. ⚠️ This component was mounted in EXACTLY ONE
 *    place (the old popover's second tab), so dropping it here would have made
 *    bug reporting unreachable from the entire product with no error, no
 *    failing test, and no grep hit. The owner's chosen long-term home is the
 *    support page; this keeps a door open in the meantime, and the moment
 *    someone wants to report something is the moment they are already talking
 *    to the agent anyway.
 *
 * ═══ COST ═════════════════════════════════════════════════════════════════
 * This mounts on EVERY authenticated page, so nothing loads until it is
 * opened: the agent (react-markdown, remark, the whole citation renderer) is a
 * dynamic import, the plan lookup is a single fetch fired on first open, and
 * the feedback form is only mounted while it is on screen.
 */

import { useState, useEffect, useCallback } from "react";
import dynamic from "next/dynamic";
import { motion, AnimatePresence } from "framer-motion";
import { X } from "lucide-react";
import { FeedbackForm } from "./FeedbackForm";
import { RippleMark } from "@/components/agent/RippleMark";
import {
  rippleAgentAccess,
  type RippleAgentAccess,
} from "@/lib/agent/ripple-agent-route";

// Not in the page bundle: AskPanel pulls react-markdown, remark-gfm,
// remark-breaks and the whole citation renderer, and this widget is on every
// authenticated page. `ssr: false` because the panel is a takeover portaled to
// document.body and has nothing to contribute to the server render.
const AskPanel = dynamic(
  () => import("@/components/inspiration/AskPanel").then((m) => m.AskPanel),
  { ssr: false },
);

export function HelpWidget() {
  const [open, setOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  /**
   * Fail CLOSED to the help agent until the plan resolves. Help has always
   * been available on every plan, so the pessimistic default is a working
   * agent rather than a spinner or a wrongly-unlocked one.
   */
  const [access, setAccess] = useState<RippleAgentAccess>("help");

  const close = useCallback(() => {
    setOpen(false);
    setFeedbackOpen(false);
  }, []);

  // One plan lookup, on first open. Not on mount: this widget renders on every
  // authenticated page and most of them never open the agent.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch("/api/user/plan")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        setAccess(rippleAgentAccess(data));
      })
      .catch(() => {
        // Leave it on "help" — a working agent beats an error state.
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Escape closes the feedback form first, then the agent. AskPanelFullPage
  // binds its own Escape handler for the takeover; this one only has to reach
  // the trigger's own state, and returning early while feedback is open is
  // what stops one keypress from closing both layers at once.
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (feedbackOpen) {
        setFeedbackOpen(false);
        return;
      }
      close();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, feedbackOpen, close]);

  return (
    <>
      {/* The trigger. A neutral surface chip rather than the old solid accent
          circle: the mark is itself blue, and a blue glyph on a blue fill is
          unreadable in both themes. */}
      <AnimatePresence>
        {!open && (
          <motion.button
            type="button"
            onClick={() => setOpen(true)}
            data-testid="ripple-agent-trigger"
            // ⚠️ NOT `surface-card`. That utility sets its own
            // `border-radius: var(--radius)` (app/globals.css), and because it
            // is declared after Tailwind's utilities it WINS over
            // `rounded-full` — the trigger rendered as a rounded square, which
            // is what the first capture showed. The tokens are applied
            // directly instead so the shape is unambiguous.
            className="fixed bottom-6 right-6 z-40 flex h-12 w-12 items-center justify-center overflow-hidden rounded-full border border-themed bg-[var(--surface)] shadow-lg transition-colors hover:bg-themed-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
            initial={{ scale: 0, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0, opacity: 0 }}
            transition={{ type: "spring", stiffness: 400, damping: 25 }}
            aria-label="Open the Ripple agent"
          >
            {/* Fills the circle and is CLIPPED by it. The mark asset carries
                an opaque square ground (black for light backgrounds, white for
                dark), so an inset copy renders as a hard square inside a round
                button — measured in the first capture, in both themes. Filling
                turns that ground into the chip itself. */}
            <RippleMark className="h-full w-full" />
          </motion.button>
        )}
      </AnimatePresence>

      {/* The agent. Mounted only while open, so a page that never opens it
          never pays for it. */}
      {open && (
        <AskPanel
          takeover={{ open: true, onClose: close }}
          access={access}
          onOpenFeedback={() => setFeedbackOpen(true)}
        />
      )}

      {/* Feedback, layered ABOVE the takeover (which sits at z-[100]) — it is
          opened FROM the agent, so it has to sit on top of it rather than
          replace it. */}
      <AnimatePresence>
        {open && feedbackOpen && (
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Send feedback"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            // `--scrim` (app/globals.css), not `bg-black/50`: this file is not
            // on the palette guard's frozen allowlist and must not become the
            // reason to widen it. The token also carries its own per-theme
            // value, which a raw black never does.
            className="fixed inset-0 z-[120] flex items-center justify-center bg-[var(--scrim)] p-4"
            onClick={() => setFeedbackOpen(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex h-[min(520px,calc(100vh-2rem))] w-[min(420px,100%)] flex-col overflow-hidden rounded-2xl border border-themed surface-card shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-themed px-4 py-3">
                <span className="text-sm font-semibold text-themed">
                  Send feedback
                </span>
                <button
                  type="button"
                  onClick={() => setFeedbackOpen(false)}
                  className="rounded-lg p-1.5 text-themed-dim transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
                  aria-label="Close feedback"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex-1 overflow-hidden">
                <FeedbackForm onSwitchToHelp={() => setFeedbackOpen(false)} />
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
