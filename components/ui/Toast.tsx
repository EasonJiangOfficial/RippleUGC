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
    text: "text-[var(--color-success)]",
  },
  error: {
    icon: AlertCircle,
    accent: "border-l-red-500",
    text: "text-[var(--color-danger)]",
  },
  warning: {
    icon: AlertTriangle,
    accent: "border-l-amber-500",
    text: "text-[var(--color-warning)]",
  },
  info: {
    icon: Info,
    accent: "border-l-blue-500",
    text: "text-[var(--link)]",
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

export const TOAST_STACK =
  "pointer-events-none fixed z-[9999] flex flex-col gap-2 " +
  "top-[max(1rem,env(safe-area-inset-top))] " +
  "start-[max(1rem,env(safe-area-inset-left),env(safe-area-inset-right))] " +
  "end-[max(1rem,env(safe-area-inset-left),env(safe-area-inset-right))] " +
  "sm:top-4 sm:start-auto sm:end-4 sm:w-full sm:max-w-sm";

export function ToastContainer() {
  const toasts = useToastList();
  const { dismiss } = useToast();

  // `end-4`, not `right-4`: an Urdu editor reads right to left, and a toast
  // pinned to the right lands over the content instead of beside it.
  // `EditorDirection` sets `dir` on <html>, so the logical property resolves per
  // reader: identical to `right-4` for every LTR locale, mirrored for Urdu.
  //
  // Nothing else in here is direction-dependent. The entry animation is `y`
  // only, so unlike SlideoutPanel there is no framer `x` sign to flip alongside
  // it. (framer's `x` is NOT direction-aware, which is why flipping that
  // component's anchor ALONE would make it worse, not better.)
  //
  // Below `sm` the stack is pinned to BOTH sides inside a 16px gutter (or the
  // safe-area inset, whichever is larger). `w-full` from `end-4` ran the toast
  // 16px off the opposite edge of a phone and cut its rounded corner. Both
  // sides take the larger of the two side insets, so the rule needs no RTL
  // mirror. From `sm` up the placement is the old one.
  return (
    <div
      className={TOAST_STACK}
      data-testid="toast-stack"
    >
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
