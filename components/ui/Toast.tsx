"use client";

import React from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X, CheckCircle, AlertTriangle, AlertCircle, Info } from "lucide-react";
import { cn } from "@/lib/utils";
import { useToast, useToastList, type ToastItem } from "@/lib/toast-context";

// Solid-surface toast: background is the app's opaque --surface token (same
// card the sidebar/dropdowns/modals use), not a low-alpha tint. The old
// bg-{color}-500/10 + backdrop-blur-xl combo left the toast ~10% opaque over
// page content — nearly transparent and unreadable (owner report). Each
// variant now reads via a solid left accent bar + icon/text color only; the
// background stays fully opaque in both themes so message text keeps the
// same on-surface contrast every other card in the app relies on.
const typeConfig = {
  success: {
    icon: CheckCircle,
    accent: "border-l-emerald-500",
    text: "text-emerald-600 dark:text-emerald-300",
  },
  error: {
    icon: AlertCircle,
    accent: "border-l-red-500",
    text: "text-red-600 dark:text-red-300",
  },
  warning: {
    icon: AlertTriangle,
    accent: "border-l-amber-500",
    text: "text-amber-600 dark:text-amber-300",
  },
  info: {
    icon: Info,
    accent: "border-l-blue-500",
    text: "text-blue-600 dark:text-blue-300",
  },
} as const;

interface ToastItemProps {
  readonly toast: ToastItem;
  readonly onDismiss: (id: string) => void;
}

function ToastItemComponent({ toast, onDismiss }: ToastItemProps) {
  const config = typeConfig[toast.type];
  const Icon = config.icon;

  return (
    <motion.div
      layout
      role={toast.type === "error" ? "alert" : "status"}
      aria-live={toast.type === "error" ? "assertive" : "polite"}
      initial={{ opacity: 0, y: -20, scale: 0.95 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -10, scale: 0.95 }}
      transition={{ type: "spring", stiffness: 400, damping: 25 }}
      className={cn(
        "pointer-events-auto flex items-start gap-3 rounded-xl border border-themed border-l-4 bg-[var(--surface)] px-4 py-3 shadow-lg",
        config.accent
      )}
    >
      <Icon className={cn("mt-0.5 h-5 w-5 shrink-0", config.text)} />

      <p className="flex-1 text-sm text-themed">{toast.message}</p>

      <div className="flex items-center gap-1 shrink-0">
        <button
          onClick={() => onDismiss(toast.id)}
          className="rounded-lg p-1 text-themed-muted hover:text-themed bg-themed-hover transition-colors"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </motion.div>
  );
}

export function ToastContainer() {
  const toasts = useToastList();
  const { dismiss } = useToast();

  return (
    <div className="fixed top-4 right-4 z-[9999] flex flex-col gap-2 w-full max-w-sm pointer-events-none">
      <AnimatePresence mode="popLayout">
        {toasts.map((toast) => (
          <ToastItemComponent
            key={toast.id}
            toast={toast}
            onDismiss={dismiss}
          />
        ))}
      </AnimatePresence>
    </div>
  );
}
