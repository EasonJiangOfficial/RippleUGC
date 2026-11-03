"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { X } from "lucide-react";
import { useFocusTrap } from "@/lib/use-focus-trap";

interface SlideoutPanelProps {
  open: boolean;
  onClose: () => void;
  /**
   * REQUIRED (not optional) — this is the panel's only accessible name
   * (`aria-label={title}` on the `role="dialog"` element below). An optional
   * title on a shared, five-consumer API is a foot-gun: it's easy for a new
   * call site to omit it and ship an unnamed dialog with no type error. All
   * five current consumers already pass a string, so requiring it costs
   * nothing today and closes off that failure mode for the next one.
   */
  title: string;
  width?: string;
  children: React.ReactNode;
  /**
   * Stacking layer for the backdrop + panel. Defaults to the base slideout
   * layer (`z-[100]` backdrop / `z-[101]` panel). A slideout that opens ON TOP
   * of another slideout (e.g. the inspiration-video action slideout launched
   * from inside the Auto Poster slideout) must pass an ELEVATED layer so it
   * renders above the parent — otherwise both panels share the base layer and
   * the child renders behind the parent (the bug where clicking an inspiration
   * video showed nothing). See `SLIDEOUT_LAYER_ELEVATED`.
   */
  layer?: SlideoutLayer;
  /**
   * Accessible name of the close button. Defaults to English "Close" so every
   * existing caller is unchanged; an editor-side caller passes the translated
   * string (lib/i18n/en/workspace.ts, "overlay.close"). NOT `useEditorT` in
   * here: this panel renders on creator surfaces product-wide, and the hook is
   * only safe in a component that never renders inside the editor provider for
   * a creator, which has not been established for this one.
   */
  closeLabel?: string;
}

/**
 * How long the panel's slide-OUT takes, in ms.
 *
 * Exported because a consumer that conditionally MOUNTS its slideout
 * (`{open && <Panel/>}`) destroys this component — and its `AnimatePresence`
 * — before the exit can play, so the panel vanishes instead of sliding back
 * to the edge. Such a consumer must keep the child mounted for at least this
 * long after flipping `open` to false; see `app/posts/create/page.tsx`.
 *
 * The exit is a fixed-duration tween rather than the enter's spring for that
 * reason too: a spring has no single "done" moment to hand a caller.
 */
export const SLIDEOUT_EXIT_MS = 220;

/** Backdrop + panel z-index classes for one stacking layer. */
export interface SlideoutLayer {
  readonly backdrop: string;
  readonly panel: string;
}

/** Base layer — every standalone slideout sits here. */
export const SLIDEOUT_LAYER_BASE: SlideoutLayer = {
  backdrop: "z-[100]",
  panel: "z-[101]",
};

// ─── Body scroll-lock (ref-counted) ──────────────────────────────────────────
// Module-scope counter, shared by EVERY SlideoutPanel instance in the app
// (including nested/elevated ones — see SLIDEOUT_LAYER_ELEVATED above, and
// e.g. /inspiration mounting three panels at once). A naive per-instance
// `overflow = "hidden" on open / "" on close` (the pattern components/ui/
// Modal.tsx uses) would be WRONG here: if panel A opens, then panel B opens
// on top, then A closes first, a non-counted implementation would unlock
// scroll while B is still open. Counting open instances instead means the
// body only unlocks when the LAST open panel closes.
let openSlideoutCount = 0;
// The overflow value in effect the instant the FIRST panel acquired the
// lock — saved so release can restore it exactly, rather than clobbering
// whatever an external lock (or inline style) had set before we touched it.
// Same save/restore idiom as components/finances/PaymentControlModal.tsx's
// body-scroll-lock effect, layered under this file's ref-counting so the
// save only happens on the 0→1 transition and the restore only on the
// transition back to 0.
let previousBodyOverflow = "";
function acquireBodyScrollLock() {
  if (openSlideoutCount === 0) {
    previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  openSlideoutCount++;
}
function releaseBodyScrollLock() {
  openSlideoutCount = Math.max(0, openSlideoutCount - 1);
  if (openSlideoutCount === 0) {
    document.body.style.overflow = previousBodyOverflow;
  }
}

/**
 * Elevated layer for a slideout opened on top of another slideout. Both
 * classes sit strictly above the base layer's panel (`z-[101]`) so the child
 * backdrop dims the parent panel and the child panel renders fully on top.
 */
export const SLIDEOUT_LAYER_ELEVATED: SlideoutLayer = {
  backdrop: "z-[110]",
  panel: "z-[111]",
};

/**
 * Slideout panel — rendered via React Portal at document.body so the
 * fixed backdrop + panel escape any parent stacking context (e.g. the
 * page's <main> with relative z-10, which would otherwise constrain
 * the slideout BELOW the sidebar's z-20). Without portaling, the
 * backdrop only covers the main content area and the sidebar/navbar
 * sit on top of it. Portaling lifts the slideout into the body's own
 * stacking context where its z-[100] beats every layout layer.
 */
export function SlideoutPanel({
  open,
  onClose,
  title,
  width = "max-w-md",
  children,
  layer = SLIDEOUT_LAYER_BASE,
  closeLabel = "Close",
}: SlideoutPanelProps) {
  // Portal target — set after mount so SSR doesn't try to use document.
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setPortalTarget(document.body);
  }, []);

  // Focus containment. The note below used to say a trap was "separate,
  // larger work and intentionally out of scope" — it is now lib/use-focus-trap
  // and shared with components/ui/Modal.tsx, so `aria-modal="true"` is honest
  // and Tab actually enters the panel. Escape closes, matching Modal.
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef, open);

  useEffect(() => {
    if (!open) return;
    // A nested Radix layer (an open SelectField menu, a popover) handles
    // Escape first, in the capture phase, and calls preventDefault(): that
    // Escape closes only the menu, never the panel and its unsaved edits.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  // Body scroll-lock while open — ref-counted (see acquireBodyScrollLock
  // above) so nested/simultaneous panels don't unlock each other early.
  useEffect(() => {
    if (!open) return;
    acquireBodyScrollLock();
    return () => releaseBodyScrollLock();
  }, [open]);

  const content = (
    <AnimatePresence>
      {open && (
        <>
          {/* Backdrop */}
          <motion.div
            className={`fixed inset-0 ${layer.backdrop} bg-black/40 backdrop-blur-sm`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={onClose}
          />

          {/* Panel */}
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            className={`fixed inset-y-0 right-0 ${layer.panel} w-full ${width} flex flex-col bg-white/95 dark:bg-[var(--background)] backdrop-blur-xl border-l border-themed`}
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{
              x: "100%",
              transition: {
                type: "tween",
                duration: SLIDEOUT_EXIT_MS / 1000,
                ease: "easeIn",
              },
            }}
            transition={{ type: "spring", damping: 30, stiffness: 300 }}
          >
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-themed shrink-0">
              {title && (
                <h2 className="text-lg font-semibold text-themed">{title}</h2>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label={closeLabel}
                className="ml-auto p-2 rounded-lg bg-black/5 dark:bg-white/5 text-themed-muted hover:text-themed hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable content */}
            <div className="flex-1 overflow-y-auto px-6 py-6">
              {children}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );

  // Portal renders to document.body, escaping every ancestor stacking
  // context. Before portalTarget is set (first render / SSR) we render
  // null — AnimatePresence will mount and animate on the next pass.
  return portalTarget ? createPortal(content, portalTarget) : null;
}
