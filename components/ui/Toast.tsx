"use client";

import React from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X, CheckCircle, AlertTriangle, AlertCircle, Info, Flag } from "lucide-react";
import { cn } from "@/lib/utils";
import { useToast, type ToastItem } from "@/lib/toast-context";

const typeConfig = {
  success: {
    icon: CheckCircle,
    border: "border-emerald-500/30",
    bg: "bg-emerald-500/10",
    text: "text-emerald-600 dark:text-emerald-300",
    glow: "shadow-[0_0_15px_rgba(16,185,129,0.15)]",
  },
  error: {
    icon: AlertCircle,
    border: "border-red-500/30",
    bg: "bg-red-500/10",
    text: "text-red-600 dark:text-red-300",
    glow: "shadow-[0_0_15px_rgba(239,68,68,0.15)]",
  },
  warning: {
    icon: AlertTriangle,
    border: "border-amber-500/30",
    bg: "bg-amber-500/10",
    text: "text-amber-600 dark:text-amber-300",
    glow: "shadow-[0_0_15px_rgba(245,158,11,0.15)]",
  },
  info: {
    icon: Info,
    border: "border-blue-500/30",
    bg: "bg-blue-500/10",
    text: "text-blue-600 dark:text-blue-300",
    glow: "shadow-[0_0_15px_rgba(59,130,246,0.15)]",
  },
} as const;

interface ToastItemProps {
  readonly toast: ToastItem;
  readonly onDismiss: (id: string) => void;
  readonly onReport: (toast: ToastItem) => void;
}

function ToastItemComponent({ toast, onDismiss, onReport }: ToastItemProps) {
  const config = typeConfig[toast.type];
  const Icon = config.icon;

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: -20, scale: 0.95 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -10, scale: 0.95 }}
      transition={{ type: "spring", stiffness: 400, damping: 25 }}
      className={cn(
        "pointer-events-auto flex items-start gap-3 rounded-xl border px-4 py-3 backdrop-blur-xl",
        "shadow-[inset_0_1px_1px_rgba(255,255,255,0.05)]",
        config.border,
        config.bg,
        config.glow
      )}
    >
      <Icon className={cn("mt-0.5 h-5 w-5 shrink-0", config.text)} />

      <p className="flex-1 text-sm text-themed">{toast.message}</p>

      <div className="flex items-center gap-1 shrink-0">
        {toast.type === "error" && (
          <button
            onClick={() => onReport(toast)}
            className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-red-600 dark:text-red-300 hover:bg-red-500/20 transition-colors"
          >
            <Flag className="h-3 w-3" />
            Report
          </button>
        )}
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

interface ToastContainerProps {
  readonly onReport: (toast: ToastItem) => void;
}

export function ToastContainer({ onReport }: ToastContainerProps) {
  const { toasts, dismiss } = useToast();

  return (
    <div className="fixed top-4 right-4 z-[9999] flex flex-col gap-2 w-full max-w-sm pointer-events-none">
      <AnimatePresence mode="popLayout">
        {toasts.map((toast) => (
          <ToastItemComponent
            key={toast.id}
            toast={toast}
            onDismiss={dismiss}
            onReport={onReport}
          />
        ))}
      </AnimatePresence>
    </div>
  );
}
