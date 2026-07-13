"use client";

import { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { MessageCircleQuestion, X } from "lucide-react";
import { HelpChat } from "./HelpChat";
import { FeedbackForm } from "./FeedbackForm";

type Tab = "help" | "feedback";

export function HelpWidget() {
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>("help");

  const close = useCallback(() => setOpen(false), []);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, close]);

  return (
    <>
      {/* Floating button */}
      <AnimatePresence>
        {!open && (
          <motion.button
            type="button"
            onClick={() => setOpen(true)}
            className="fixed bottom-6 right-6 z-40 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-primary)] text-[var(--color-primary-foreground)] shadow-lg hover:brightness-110 transition-[filter]"
            initial={{ scale: 0, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0, opacity: 0 }}
            transition={{ type: "spring", stiffness: 400, damping: 25 }}
            aria-label="Open help"
          >
            <MessageCircleQuestion className="h-5 w-5" />
          </motion.button>
        )}
      </AnimatePresence>

      {/* Chat panel */}
      <AnimatePresence>
        {open && (
          <motion.div
            className="fixed bottom-6 right-6 z-40 flex w-[380px] flex-col overflow-hidden rounded-2xl border border-[var(--glass-border)] bg-[var(--surface)] shadow-2xl"
            style={{ height: 520 }}
            initial={{ scale: 0.95, opacity: 0, y: 20 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.95, opacity: 0, y: 20 }}
            transition={{ type: "spring", stiffness: 400, damping: 30 }}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-[var(--glass-border)] px-4 py-3">
              {/* Tabs */}
              <div className="flex gap-1 rounded-lg bg-[var(--surface-secondary)] p-1">
                <TabButton
                  active={activeTab === "help"}
                  onClick={() => setActiveTab("help")}
                >
                  Help
                </TabButton>
                <TabButton
                  active={activeTab === "feedback"}
                  onClick={() => setActiveTab("feedback")}
                >
                  Feedback
                </TabButton>
              </div>

              <button
                type="button"
                onClick={close}
                className="rounded-lg p-1.5 text-[var(--glass-text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--glass-text)] transition-colors"
                aria-label="Close help"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-hidden">
              {activeTab === "help" ? (
                <HelpChat />
              ) : (
                <FeedbackForm onSwitchToHelp={() => setActiveTab("help")} />
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-md px-3 py-1 text-sm font-medium transition-colors ${
        active
          ? "bg-[var(--surface)] text-[var(--glass-text)] shadow-sm"
          : "text-[var(--glass-text-muted)] hover:text-[var(--glass-text)]"
      }`}
    >
      {children}
    </button>
  );
}
