"use client";

import React, { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X, Send, Loader2, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ToastItem } from "@/lib/toast-context";
import { useToast } from "@/lib/toast-context";
import { getErrorLogs, clearErrorLogs } from "@/lib/error-log";

interface ErrorReportModalProps {
  readonly toast: ToastItem | null;
  readonly onClose: () => void;
}

export function ErrorReportModal({ toast, onClose }: ErrorReportModalProps) {
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const { success, error: showError } = useToast();

  if (!toast) return null;

  const errorTime = new Date(toast.createdAt);
  const currentUrl = typeof window !== "undefined" ? window.location.href : "";
  const userAgentStr = typeof navigator !== "undefined" ? navigator.userAgent : "";

  // Parse browser info from user agent for display
  const browserInfo = parseBrowserInfo(userAgentStr);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);

    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          errorMessage: toast.message,
          timestamp: errorTime.toISOString(),
          pageUrl: currentUrl,
          userAgent: userAgentStr,
          userNote: note.trim(),
          errorLogs: getErrorLogs(),
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Failed to submit report" }));
        showError(data.error ?? "Failed to submit report");
        return;
      }

      clearErrorLogs();
      success("Debug request submitted — our team will look into it!");
      setNote("");
      onClose();
    } catch {
      showError("Failed to submit report. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      {toast && (
        <>
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 z-[10000] bg-black/60 backdrop-blur-sm"
          />

          {/* Modal */}
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="fixed inset-0 z-[10001] flex items-center justify-center p-4"
          >
            <div className="glass-panel w-full max-w-lg p-6 max-h-[90vh] overflow-y-auto">
              {/* Header */}
              <div className="flex items-center justify-between mb-5">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-lg bg-red-500/15 flex items-center justify-center">
                    <AlertCircle className="h-5 w-5 text-red-400" />
                  </div>
                  <div>
                    <h2 className="text-lg font-semibold text-themed">Report a Bug</h2>
                    <p className="text-xs text-themed-dim">This will create a debug request for our team</p>
                  </div>
                </div>
                <button
                  onClick={onClose}
                  className="rounded-lg p-1 text-themed-muted hover:text-themed bg-themed-hover transition-colors"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                {/* Error details section */}
                <div className="rounded-xl bg-red-500/5 border border-red-500/15 p-3 space-y-2">
                  <span className="block text-xs font-medium text-red-400/80 uppercase tracking-wide">Error Details</span>
                  <p className="text-sm text-themed break-all leading-relaxed">{toast.message}</p>
                </div>

                {/* Auto-captured context */}
                <div className="space-y-2">
                  <span className="block text-xs font-medium text-themed-dim uppercase tracking-wide">Auto-captured Info</span>
                  <div className="grid grid-cols-2 gap-2">
                    <ContextPill label="Time" value={errorTime.toLocaleString()} />
                    <ContextPill label="Browser" value={browserInfo} />
                  </div>
                  <ContextPill label="Page" value={currentUrl} full />
                </div>

                {/* User note */}
                <div>
                  <label
                    htmlFor="error-note"
                    className="block text-sm font-medium text-themed-muted mb-1.5"
                  >
                    What were you doing when this happened?
                  </label>
                  <textarea
                    id="error-note"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    rows={3}
                    placeholder="E.g. I was trying to schedule a post with two accounts selected..."
                    className="glass-input w-full px-3 py-2 text-sm resize-none"
                  />
                  <p className="text-xs text-themed-dim mt-1">
                    Your account info and usage stats will be included automatically to help us debug.
                  </p>
                </div>

                {/* Actions */}
                <div className="flex justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className={cn(
                      "inline-flex items-center justify-center font-medium transition-all rounded-xl",
                      "text-themed-muted hover:text-white hover:bg-white/5",
                      "h-10 px-4 text-sm"
                    )}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className={cn(
                      "inline-flex items-center justify-center font-semibold transition-all rounded-xl",
                      "glass-button-primary text-white",
                      "h-10 px-5 text-sm",
                      "disabled:opacity-50 disabled:pointer-events-none"
                    )}
                  >
                    {submitting ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <Send className="mr-2 h-4 w-4" />
                    )}
                    Submit Report
                  </button>
                </div>
              </form>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

function ContextPill({
  label,
  value,
  full,
}: {
  readonly label: string;
  readonly value: string;
  readonly full?: boolean;
}) {
  return (
    <div className={full ? "col-span-2" : ""}>
      <div className="rounded-lg bg-black/5 dark:bg-white/5 border border-themed px-3 py-1.5 flex items-baseline gap-2 min-w-0">
        <span className="text-[10px] font-medium text-themed-dim uppercase shrink-0">{label}</span>
        <span className="text-xs text-themed-muted truncate">{value}</span>
      </div>
    </div>
  );
}

function parseBrowserInfo(ua: string): string {
  if (!ua) return "Unknown";
  if (ua.includes("Chrome") && !ua.includes("Edg")) {
    const match = ua.match(/Chrome\/([\d.]+)/);
    return `Chrome ${match?.[1]?.split(".")[0] ?? ""}`;
  }
  if (ua.includes("Safari") && !ua.includes("Chrome")) {
    const match = ua.match(/Version\/([\d.]+)/);
    return `Safari ${match?.[1]?.split(".")[0] ?? ""}`;
  }
  if (ua.includes("Firefox")) {
    const match = ua.match(/Firefox\/([\d.]+)/);
    return `Firefox ${match?.[1]?.split(".")[0] ?? ""}`;
  }
  if (ua.includes("Edg")) {
    const match = ua.match(/Edg\/([\d.]+)/);
    return `Edge ${match?.[1]?.split(".")[0] ?? ""}`;
  }
  return "Other";
}
