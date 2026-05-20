"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { X } from "lucide-react";

interface SlideoutPanelProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  width?: string;
  children: React.ReactNode;
}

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
}: SlideoutPanelProps) {
  // Portal target — set after mount so SSR doesn't try to use document.
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setPortalTarget(document.body);
  }, []);

  const content = (
    <AnimatePresence>
      {open && (
        <>
          {/* Backdrop */}
          <motion.div
            className="fixed inset-0 z-[100] bg-black/40 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={onClose}
          />

          {/* Panel */}
          <motion.div
            className={`fixed inset-y-0 right-0 z-[101] w-full ${width} flex flex-col bg-white/95 dark:bg-[var(--background)]/95 backdrop-blur-xl border-l border-themed`}
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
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
