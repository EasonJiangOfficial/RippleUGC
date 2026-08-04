"use client";

import React from "react";
import { cn } from "@/lib/utils";
import { AlertCircle } from "lucide-react";
import { RippleField } from "@/components/auth/RippleField";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * AuthShell — split-screen chrome for every auth entry.
 * Ripple V2.1 · Signal · Grid · Klein (docs/design/ripple-v2-visual-spec.md).
 *
 * Left: the form column on the instrument ground (`--background`).
 * Right (desktop) / top (mobile): the ripple field, now a DISPLAY SURFACE
 * (`--loud`) — the one poster moment on these pages. It is the same near-black
 * in both themes ("an instrument screen does not change with the room lights"),
 * which also closes a real Night defect: the field used to be pure white
 * sitting next to a near-black form column.
 */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col lg:flex-row">
      {/* Mobile masthead band. The logo is always the white lockup — the band
          is a display surface, not a themed one. */}
      <div className="relative h-36 shrink-0 bg-[var(--loud)] lg:hidden">
        <RippleField className="absolute inset-0" />
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-white.webp" alt="RippleUGC" className="h-7" />
        </div>
      </div>

      <main className="flex w-full flex-1 flex-col items-center justify-center bg-[var(--background)] px-6 py-10 sm:px-8 lg:max-w-[30rem] lg:flex-none lg:px-10 xl:max-w-[32rem]">
        <div className="mx-auto w-full max-w-md text-center">
          <div className="mb-7 hidden lg:flex lg:justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-black.webp" alt="RippleUGC" className="h-7 dark:hidden" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-white.webp" alt="RippleUGC" className="hidden h-7 dark:block" />
          </div>
          {children}
        </div>
      </main>

      <div className="relative hidden flex-1 bg-[var(--loud)] lg:block">
        <RippleField className="absolute inset-0" />
      </div>
    </div>
  );
}

/**
 * AuthCard — the form panel. V2.1 depth is structural, so this wears the
 * FRAME: a 1px load-bearing border plus a second hairline at
 * `outline-offset: 5px`, like a technical drawing's registration frame. No
 * radius, no blur, no offset plate. The optional `footer` is the muted strip
 * pinned under the body ("Already have an account? …").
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
        "w-full bg-[var(--surface)] text-left",
        "border border-[var(--border-strong)]",
        "outline outline-1 outline-offset-[5px] outline-[var(--hairline)]",
        className,
      )}
    >
      <div className="p-5 sm:p-6">{children}</div>
      {footer ? (
        <div className="border-t border-[var(--hairline)] bg-[var(--surface-secondary)] px-5 py-3.5 text-center text-body-sm text-themed-muted sm:px-6">
          {footer}
        </div>
      ) : null}
    </div>
  );
}

/**
 * AuthHeading — the block above the card: a micro-caps mono eyebrow (which is
 * what tells the three otherwise-identical "Welcome back" entries apart), the
 * page title at `heading-1`, and the body line. `children` takes any extra
 * note that belongs with the heading (e.g. the delayed-email warning).
 */
export function AuthHeading({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow?: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="mb-6">
      {eyebrow ? (
        <p className="mb-2.5 font-mono text-micro uppercase text-themed-muted">
          {eyebrow}
        </p>
      ) : null}
      <h1 className="text-heading-1 text-themed">{title}</h1>
      {description ? (
        <p className="mt-2 text-body text-themed-muted">{description}</p>
      ) : null}
      {children}
    </div>
  );
}

/**
 * AuthError — the one banner shape for every auth surface (it was hand-rolled
 * eight times across the five entries). Spec: a status is typographic — a 1px
 * border in the status colour, a faint tint of the same, and the message at
 * 13px. Never a filled pill.
 *
 * Measured: danger text on its own 8% tint reads 5.4:1 (Day) / 6.6:1 (Night);
 * warn 5.2:1 / 10:1. All clear the 4.5:1 body floor.
 */
export function AuthError({
  children,
  tone = "danger",
  testId,
}: {
  children: React.ReactNode;
  tone?: "danger" | "warn";
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      role="alert"
      className={cn(
        "flex items-start gap-2.5 border p-3 text-body-sm",
        tone === "warn"
          ? "border-[var(--color-warning)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] text-[var(--color-warning)]"
          : "border-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_8%,transparent)] text-[var(--color-danger)]",
      )}
    >
      <AlertCircle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/**
 * CodeInput — the 6-digit readout, once. There were three of these: two
 * hand-rolled `<input>`s (register + forgot-password, both with a
 * `focus:ring-white/30` that was invisible in Day) and the 2FA step's icon
 * field. All three are now this: the shared `.glass-input` edge + focus ring,
 * and the figure itself in the data voice — tabular mono, tracked wide.
 */
export function CodeInput({
  label,
  value,
  onChange,
}: {
  /** Accessible name. The field carries no visible label. */
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={6}
      placeholder="000000"
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
      required
      className="glass-input nums h-14 w-full pl-[0.35em] text-center font-mono text-[20px] tracking-[0.35em]"
    />
  );
}

/**
 * AuthDivider — hairline rule with a micro-caps mono label between the OAuth
 * button and the credential form.
 */
export function AuthDivider({ label = "or continue with" }: { label?: string }) {
  return (
    <div className="my-5 flex items-center gap-3">
      <span aria-hidden="true" className="h-px flex-1 bg-[var(--hairline)]" />
      <span className="font-mono text-micro uppercase text-themed-dim">{label}</span>
      <span aria-hidden="true" className="h-px flex-1 bg-[var(--hairline)]" />
    </div>
  );
}

/**
 * The shared Google OAuth button (identical on login + register). Secondary
 * button treatment: 1px load-bearing border, hard edge, no fill. The Google
 * glyph keeps its own brand colours — it is a third-party mark, not our
 * palette. Loading swaps the glyph for the RippleLoader (`animate-spin` is
 * banned system-wide).
 */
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
      className="flex h-11 w-full items-center justify-center gap-2.5 border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-body font-medium text-themed transition-colors hover:bg-[var(--surface-hover)] active:translate-y-px disabled:opacity-50"
    >
      {loading ? (
        <RippleLoader
          variant="inline"
          hideLabel
          color="current"
          label="Connecting"
          size={14}
        />
      ) : (
        <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/>
          <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
          <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
          <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
        </svg>
      )}
      {loading ? "Connecting..." : label}
    </button>
  );
}

/** Inline text link inside auth copy (footer strips, resend, the bridge). */
export const AUTH_LINK_CLASS =
  "font-medium text-[var(--link)] underline-offset-4 transition-colors hover:underline";

/** The quiet alternate-entry link that sits under the card. */
export const AUTH_ALT_LINK_CLASS =
  "text-body-sm text-themed-muted transition-colors hover:text-[var(--link)]";
