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
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-4 py-3">
      <p className="flex items-center gap-2 text-sm text-[var(--color-danger)]">
        <AlertCircle className="h-4 w-4 shrink-0" />
        {message}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex items-center gap-1.5 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] px-3 py-1.5 text-xs font-semibold text-[var(--color-danger)] transition-colors hover:bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
      >
        <RefreshCw className="h-3.5 w-3.5" />
        Try again
      </button>
    </div>
  );
}
