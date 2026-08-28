"use client";

/**
 * Shared "still deciding" UI for the workspace route-group guards
 * (app/brand/layout.tsx, app/community/layout.tsx).
 *
 * These guards admit an admin who is acting-as a brand/community solely on the
 * act-as status check (their OWN session carries no brand/community claims).
 * When that check is UNKNOWN — a cold serverless start or transient latency —
 * the guard must NOT blank the surface and bounce the admin (the old
 * `return null` + redirect bug). Instead it shows a determinate wait screen,
 * and on a terminal error a small card with a Retry and a way back to /admin.
 * NO redirect happens on unknown/error — access is still granted only on a
 * CONFIRMED impersonating status.
 */
import { Spinner } from "@/components/ui/Spinner";

/** Determinate "we're still checking" screen — replaces the old blank null. */
export function VerifyingAccessScreen() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-screen flex-col items-center justify-center gap-4"
    >
      <Spinner size="lg" />
      <p className="text-themed-muted text-sm">Verifying access…</p>
    </div>
  );
}

interface AccessCheckFailedCardProps {
  /** Re-run the status check (the hook's `retry`). */
  onRetry: () => void;
}

/**
 * Terminal-error card: the act-as status could not be confirmed after the full
 * retry budget. Offers a Retry (re-runs the check — a fresh cold start usually
 * resolves) and a link back to the admin panel. Deliberately does NOT redirect.
 */
export function AccessCheckFailedCard({ onRetry }: AccessCheckFailedCardProps) {
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div
        role="alert"
        className="surface-card w-full max-w-sm rounded-2xl p-6 text-center"
      >
        <h1 className="text-themed text-lg font-semibold">
          Couldn&apos;t verify access
        </h1>
        <p className="text-themed-muted mt-2 text-sm">
          We couldn&apos;t confirm your workspace access. The server may be
          waking up. This usually clears in a moment.
        </p>
        <div className="mt-6 flex flex-col items-stretch gap-3">
          <button
            type="button"
            onClick={onRetry}
            className="glass-button-primary inline-flex h-11 items-center justify-center rounded-control px-6 font-semibold transition-all duration-state ease-state focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
          >
            Retry
          </button>
          <a
            href="/admin"
            className="text-themed-muted hover:text-themed text-sm"
          >
            Back to admin
          </a>
        </div>
      </div>
    </div>
  );
}
