"use client";

import React from "react";
import { cn } from "@/lib/utils";
import { RippleField } from "@/components/auth/RippleField";

/** Left form column — near-white gray in light mode. */
export const AUTH_PANEL_BG = "#F9FAFB";

/**
 * AuthShell — split-screen chrome for login/register.
 * Left: centered logo + form on a near-white panel.
 * Right (desktop): white water-ripple field.
 */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="min-h-screen flex flex-col lg:flex-row"
      style={{ ["--auth-panel" as string]: AUTH_PANEL_BG }}
    >
      <div className="relative h-36 shrink-0 lg:hidden">
        <RippleField className="absolute inset-0" />
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-black.webp" alt="RippleUGC" className="h-7 dark:hidden" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo-white.webp"
            alt="RippleUGC"
            className="hidden h-7 dark:block"
          />
        </div>
      </div>

      <main className="flex w-full flex-1 flex-col items-center justify-center bg-[var(--auth-panel)] px-6 py-6 sm:px-8 dark:bg-[var(--background)] lg:max-w-[30rem] lg:flex-none lg:px-10 xl:max-w-[32rem]">
        <div className="mx-auto w-full max-w-md text-center">
          <div className="mb-5 hidden lg:flex lg:justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-black.webp" alt="RippleUGC" className="h-7 dark:hidden" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-white.webp" alt="RippleUGC" className="hidden h-7 dark:block" />
          </div>
          {children}
        </div>
      </main>

      <div className="relative hidden flex-1 lg:block border-l border-black/[0.04] dark:border-white/[0.06]">
        <RippleField className="absolute inset-0" />
      </div>
    </div>
  );
}

/**
 * AuthCard — the white form card (heading sits OUTSIDE, above it). The
 * optional `footer` renders the muted strip pinned under the card body
 * ("Already have an account? …").
 */
export function AuthCard({
  children,
  footer,
  className,
}: {
  children: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "w-full overflow-hidden rounded-2xl border border-black/[0.06] bg-white text-left shadow-[0_1px_2px_rgba(16,24,40,0.05),0_10px_28px_-14px_rgba(16,24,40,0.10)] dark:border-white/10 dark:bg-white/[0.04]",
        className,
      )}
    >
      <div className="p-5 sm:p-6">{children}</div>
      {footer ? (
        <div className="border-t border-black/[0.06] bg-[#F9FAFB] px-6 py-3.5 text-center text-sm text-themed-muted dark:border-white/10 dark:bg-white/[0.03]">
          {footer}
        </div>
      ) : null}
    </div>
  );
}

/** Hairline "or continue with" divider — background-independent. */
export function AuthDivider({ label = "or continue with" }: { label?: string }) {
  return (
    <div className="my-4 flex items-center gap-3 text-xs text-themed-dim">
      <span aria-hidden="true" className="h-px flex-1 bg-black/[0.08] dark:bg-white/10" />
      {label}
      <span aria-hidden="true" className="h-px flex-1 bg-black/[0.08] dark:bg-white/10" />
    </div>
  );
}

/** The shared Google OAuth button (identical on login + register). */
export function GoogleAuthButton({
  onClick,
  loading,
  label,
}: {
  onClick: () => void;
  loading: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={loading}
      className="flex h-11 w-full items-center justify-center gap-2.5 rounded-xl border border-black/[0.1] bg-white px-3 py-2 text-sm font-medium text-themed transition-all hover:bg-black/[0.03] disabled:opacity-50 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10"
    >
      <svg className="h-4 w-4" viewBox="0 0 24 24">
        <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/>
        <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
        <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
        <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
      </svg>
      {loading ? "Connecting..." : label}
    </button>
  );
}
