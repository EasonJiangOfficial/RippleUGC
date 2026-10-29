import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { X } from "lucide-react";
import { useFocusTrap } from "@/lib/use-focus-trap";

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  /** Max width. Defaults to "lg" (unchanged for existing callers). */
  size?: "lg" | "xl" | "2xl" | "3xl" | "4xl";
  /**
   * Stacking layer for the portalled root. Defaults to {@link MODAL_LAYER_BASE}
   * (`z-50`). A modal that opens ON TOP of a slideout (e.g. ReferenceVideoViewer
   * from inside PlannerSlideout) must pass {@link MODAL_LAYER_ELEVATED} —
   * otherwise the modal's base `z-50` sits under the slideout's `z-[101]` /
   * `z-[111]` and the user sees nothing. Same nesting pattern as
   * `SLIDEOUT_LAYER_ELEVATED` on InspirationPickerPanel.
   */
  layer?: ModalLayer;
  /**
   * Accessible name of the close button. Defaults to English "Close" so every
   * existing caller is unchanged; an editor-side caller passes the translated
   * string (lib/i18n/en/workspace.ts, "overlay.close"). NOT `useEditorT` in
   * here: this modal renders on creator surfaces product-wide, and the hook is
   * only safe in a component that never renders inside the editor provider for
   * a creator, which has not been established for this one.
   */
  closeLabel?: string;
  /**
   * Chromeless body: no padding, no title row, no built-in close button. The
   * caller draws its own header and close control (e.g. a full-bleed video
   * with an overlaid X). Backdrop, Escape, focus trap and scroll lock are
   * unchanged. Pair with `labelledBy` so the dialog still has a name.
   */
  bare?: boolean;
  /** id of the element that names the dialog (`aria-labelledby`). */
  labelledBy?: string;
}

/** Root z-index class for one modal stacking layer. */
export interface ModalLayer {
  readonly root: string;
}

/** Base layer — standalone modals (no parent slideout). */
export const MODAL_LAYER_BASE: ModalLayer = {
  root: "z-50",
};

/**
 * Elevated layer for a modal opened on top of a slideout. Sits strictly above
 * `SLIDEOUT_LAYER_ELEVATED`'s panel (`z-[111]`) so the modal dims and covers
 * both the planner slideout and any nested inspiration picker.
 */
export const MODAL_LAYER_ELEVATED: ModalLayer = {
  root: "z-[120]",
};

const SIZE_CLASS: Record<NonNullable<ModalProps["size"]>, string> = {
  lg: "max-w-lg",
  xl: "max-w-xl",
  "2xl": "max-w-2xl",
  "3xl": "max-w-3xl",
  "4xl": "max-w-4xl",
};

export const Modal = ({
  isOpen,
  onClose,
  title,
  children,
  size = "lg",
  layer = MODAL_LAYER_BASE,
  closeLabel = "Close",
  bare = false,
  labelledBy,
}: ModalProps) => {
  // Portal to <body>: layout wrappers (e.g. AppLayout's `main` with
  // `relative z-10`) create stacking contexts that trap the modal's z-50
  // below the sidebar (z-20 sibling) — a fixed overlay must escape them.
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  useEffect(() => setPortalTarget(document.body), []);

  // `aria-modal="true"` below is a promise that nothing outside this panel
  // exists. It was being made with focus still parked on the trigger: Tab
  // walked the page behind the backdrop (all seven campaign cards, before the
  // modal's own Close), and Escape closed it without giving focus back. This
  // is the half that was missing.
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef, isOpen);

  // Prevent scrolling when modal is open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "unset";
    }
    return () => {
      document.body.style.overflow = "unset";
    };
  }, [isOpen]);

  // Close on Escape key. A nested Radix layer (an open SelectField menu, a
  // popover) sees Escape first, in the capture phase, and calls
  // preventDefault(): that Escape closes only the menu, not the dialog.
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  const modalTree = (
    <AnimatePresence>
      {isOpen && (
        <div
          className={`fixed inset-0 ${layer.root} flex items-center justify-center p-4 sm:p-6`}
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
          />
          
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={labelledBy}
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            transition={{ type: "spring", stiffness: 400, damping: 30 }}
            // `modal-panel` (app/globals.css) caps this box at the viewport
            // height so it can NEVER exceed the screen — a modal taller than
            // the viewport used to sit centered inside a non-scrolling
            // overlay, clipping equally off the top AND bottom with no way
            // to reach the buttons (components/accounts/
            // ConnectWarmupWarningModal.tsx's Instagram callout hit this on
            // an iPhone SE). `flex flex-col` + the scrollable child below
            // makes any over-tall content scroll internally instead.
            className={`modal-panel relative flex w-full flex-col ${SIZE_CLASS[size]} glass-panel overflow-hidden shadow-2xl`}
          >
            {/* The two blurred "liquid blob" glows that used to sit in these
                corners are GONE, not recoloured. They were the liquid-glass
                idiom the V2.1 language replaced: depth here is structural (the
                panel's own frame), never a coloured glow. Tinting them to a
                token would have kept the glow and just changed its hue. */}

            {/* `min-h-0` lets this flex child shrink below its content's
                natural size so `overflow-y-auto` actually gets to scroll
                instead of pushing the panel past `modal-panel`'s cap — a
                bare `flex-1` alone is not enough (flex items default to
                `min-height: auto`, i.e. their content size). A short modal's
                content never reaches this cap, so this box never grows a
                scrollbar or changes size for any currently-working modal. */}
            {bare ? (
              <div className="relative z-10 min-h-0 flex-1 overflow-y-auto">{children}</div>
            ) : (
            <div className="relative z-10 min-h-0 flex-1 overflow-y-auto p-6">
              <div className="flex items-center justify-between mb-6">
                {title && (
                  <h3 className="text-xl font-semibold tracking-tight text-themed">
                    {title}
                  </h3>
                )}
                <button
                  onClick={onClose}
                  aria-label={closeLabel}
                  className="rounded-full p-2 text-themed-muted bg-themed-hover hover:text-themed transition-colors"
                >
                  <X size={20} />
                </button>
              </div>
              <div>{children}</div>
            </div>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );

  return portalTarget ? createPortal(modalTree, portalTarget) : null;
};
