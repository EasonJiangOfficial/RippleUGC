"use client";

import { AlertCircle, RefreshCw } from "lucide-react";

interface ErrorRetryProps {
  message: string;
  /** Re-runs the failed fetch. */
  onRetry: () => void;
}

/**
 * Styled, recoverable error block for Inspiration sections. Shows the failure
 * message inline and offers a one-click retry so users never have to reload
 * the whole page.
 */
export function ErrorRetry({ message, onRetry }: ErrorRetryProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-4 py-3">
      <p className="flex items-center gap-2 text-sm text-[var(--color-danger)]">
        <AlertCircle className="h-4 w-4 shrink-0" />
        {message}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-danger)]/40 px-3 py-1.5 text-xs font-semibold text-[var(--color-danger)] transition-colors hover:bg-[var(--color-danger)]/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-danger)]/50"
      >
        <RefreshCw className="h-3.5 w-3.5" />
        Try again
      </button>
    </div>
  );
}
