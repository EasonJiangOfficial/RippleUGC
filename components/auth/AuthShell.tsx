"use client";

import React from "react";
import { cn } from "@/lib/utils";
import { RippleField } from "@/components/auth/RippleField";
import { AlertCircle, type LucideIcon } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * RIPPLE x LINEAR redesign (docs/design/RIPPLE-LINEAR-SPEC.md) — the shared
 * auth chrome for /login, /login/brand, /register, /register/brand,
 * /verify-email, /community/login, /enable-creator and /auth/notice.
 *
 * ═══ WHAT CHANGED, AND WHY ═════════════════════════════════════════════════
 * The old shell was written for ONE theme. `AUTH_PANEL_BG = "#F9FAFB"` and
 * `bg-white` on the card are literals, so the dark theme was patched on top
 * with `dark:` overrides (`dark:bg-white/[0.04]`) that made the card a
 * TRANSLUCENT white wash — a different material from every card in the app,
 * which is opaque. And the card carried a two-layer drop shadow, which this
 * language does not use: elevation comes from the surface ladder plus a
 * hairline (spec §5).
 *
 * Now every colour is a token, so both themes flip together:
 *   page column  --background          (rung 0)
 *   footer strip --surface             (rung 1)
 *   the card     --surface-secondary   (rung 2, the "elevated panel")
 * An auth card IS the single focal panel of its page, so it takes the top
 * rung and the strip below it sits one step down — a ladder that climbs in
 * the same direction in light and dark.
 *
 * Layout moved from CENTRED to LEFT-ALIGNED. Centring a heading, a form and a
 * footer line stacks three different measure widths on one axis and reads as a
 * dialog box; Linear's own auth column is left-aligned, which is also how
 * every form INSIDE the product reads. "The first thing a new user sees must
 * feel like the same product as the app."
 *
 * Four repeated idioms became components here rather than staying copied
 * across six pages: the heading block, the status notice (which was pasted 9
 * times with hardcoded `red-500/10` + `text-red-400`), the 6-digit code field
 * (pasted 3 times with a `focus:ring-white/30` that is invisible on a white
 * card), and the link treatment.
 */

/** Shared inline-link treatment. `--link` is the FIXED AA-safe blue — not
 *  `--color-primary`, which lib/brand-theme.ts overrides per brand at runtime. */
export const AUTH_LINK =
  "font-medium text-[var(--link)] transition-colors duration-state ease-state hover:underline";

/** Muted secondary link (the "Looking for Brand login?" strip under a card). */
export const AUTH_LINK_MUTED =
  "text-[var(--text-muted)] transition-colors duration-state ease-state hover:text-[var(--text-primary)]";

function Logo({ className }: { className?: string }) {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo-black.webp"
        alt="RippleUGC"
        width={1353}
        height={341}
        className={cn("w-auto dark:hidden", className)}
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/logo-white.webp"
        alt="RippleUGC"
        width={1353}
        height={341}
        className={cn("hidden w-auto dark:block", className)}
      />
    </>
  );
}

/**
 * AuthShell — split chrome. Left: the form column on the page ground.
 * Right (desktop): the ripple field, separated by a hairline, never a shadow.
 */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--background)] lg:flex-row">
      {/* Mobile: a short ripple band carries the mark instead of the panel. */}
      <div className="relative h-24 shrink-0 border-b border-[var(--glass-border)] lg:hidden">
        <RippleField className="absolute inset-0" />
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <Logo className="h-6" />
        </div>
      </div>

      <main className="flex w-full flex-1 flex-col justify-center px-6 py-12 sm:px-10 lg:max-w-[30rem] lg:flex-none lg:px-12">
        <div className="mx-auto w-full max-w-[400px] lg:mx-0">
          <div className="mb-10 hidden lg:block">
            <Logo className="h-6" />
          </div>
          {children}
        </div>
      </main>

      <div className="relative hidden flex-1 border-l border-[var(--glass-border)] lg:block">
        <RippleField className="absolute inset-0" />
      </div>
    </div>
  );
}

/**
 * AuthHeading — the block above the card. `icon` renders the accent-tinted
 * chip the code/verify steps use; omit it for a plain heading.
 *
 * 24px at weight 510 with -0.018em tracking. Nothing here goes above 590
 * (spec §3) — the old `text-2xl font-bold` resolved to 700 before
 * tailwind.config clamped the scale.
 */
const HEADING_CHIPS = {
  accent:
    "border-[color-mix(in_srgb,var(--color-primary)_24%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)]",
  // Only for a screen that IS reporting success (spec §2: status colours are
  // for state, never decoration).
  success:
    "border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_14%,transparent)] text-[var(--color-success)]",
} as const;

export function AuthHeading({
  icon: Icon,
  tone = "accent",
  eyebrow,
  title,
  description,
  children,
}: {
  icon?: LucideIcon;
  tone?: keyof typeof HEADING_CHIPS;
  /** Micro-caps mono line above the title — tells otherwise-identical
   *  "Welcome back" entries apart (V2). */
  eyebrow?: string;
  title: React.ReactNode;
  /** Body line under the title. `children` is the same slot, kept for the
   *  pages that pass their supporting copy as children. */
  description?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="mb-6">
      {Icon ? (
        <div
          className={cn(
            "mb-4 inline-flex h-9 w-9 items-center justify-center rounded-md border",
            HEADING_CHIPS[tone],
          )}
        >
          <Icon size={17} />
        </div>
      ) : null}
      {eyebrow ? (
        <p className="mb-2.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">
          {eyebrow}
        </p>
      ) : null}
      <h1 className="text-[24px] font-medium leading-[1.2] tracking-[-0.018em] text-[var(--text-primary)]">
        {title}
      </h1>
      {description ? (
        <p className="mt-2 text-[14px] leading-[1.5] text-[var(--text-muted)]">
          {description}
        </p>
      ) : null}
      {children ? (
        <div className="mt-2 text-[14px] leading-[1.5] text-[var(--text-muted)]">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/**
 * AuthCard — the form panel. Opaque rung-2 surface, 12px radius, hairline
 * border, NO drop shadow. The optional `footer` is the inset strip pinned
 * under the body ("Already have an account? …").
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
        "w-full overflow-hidden rounded-xl border border-[var(--glass-border)] bg-[var(--surface-secondary)] text-left",
        className,
      )}
    >
      <div className="p-6">{children}</div>
      {footer ? (
        <div className="border-t border-[var(--glass-border)] bg-[var(--surface)] px-6 py-3.5 text-[13px] leading-[1.45] text-[var(--text-muted)]">
          {footer}
        </div>
      ) : null}
    </div>
  );
}

/** Hairline "or continue with" divider — background-independent. */
export function AuthDivider({ label = "or continue with" }: { label?: string }) {
  return (
    <div className="my-4 flex items-center gap-3 text-[12px] text-[var(--text-faint)]">
      <span aria-hidden="true" className="h-px flex-1 bg-[var(--glass-border)]" />
      {label}
      <span aria-hidden="true" className="h-px flex-1 bg-[var(--glass-border)]" />
    </div>
  );
}

/**
 * Status notice — error, confirmation, caution.
 *
 * Each plate is its own semantic token at 14% behind a 30% hairline, which is
 * the exact pairing `__tests__/design/palette-contrast.test.ts` measures to
 * WCAG AA in both themes (same recipe as components/shadcn/badge.tsx). The
 * nine hand-written copies this replaces used `bg-red-500/10` +
 * `text-red-400`: a fixed Tailwind red that neither flips with the theme nor
 * clears AA on a white card.
 */
const NOTICE_TONES = {
  danger:
    "border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] text-[var(--color-danger)]",
  success:
    "border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_14%,transparent)] text-[var(--color-success)]",
  warning:
    "border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_14%,transparent)] text-[var(--color-warning)]",
} as const;

export function AuthNotice({
  tone = "danger",
  icon: Icon = AlertCircle,
  className,
  children,
  ...rest
}: {
  tone?: keyof typeof NOTICE_TONES;
  icon?: LucideIcon;
  className?: string;
  children: React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "children">) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-md border p-2.5 text-[13px] leading-[1.45]",
        NOTICE_TONES[tone],
        className,
      )}
      {...rest}
    >
      <Icon size={15} className="mt-[1px] shrink-0" />
      <div className="min-w-0 [&_a]:font-medium [&_a]:underline">{children}</div>
    </div>
  );
}

/**
 * The 6-digit code field. Built on `.glass-input`, so the plate, the hairline
 * and the FOCUS RING all come from tokens. The three hand-rolled copies used
 * `focus:border-white/30 focus:ring-white/30`, i.e. a white focus ring on a
 * white card — no visible focus state at all in the light theme.
 *
 * `text-indent` cancels the trailing letter-space that otherwise pushes
 * centred, wide-tracked digits off-centre to the right.
 */
export const AuthCodeInput = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, ...props }, ref) => (
  <input
    ref={ref}
    type="text"
    inputMode="numeric"
    autoComplete="one-time-code"
    maxLength={6}
    placeholder="000000"
    className={cn(
      "glass-input h-12 w-full px-4 text-center text-[22px] font-medium tabular-nums tracking-[0.35em] [text-indent:0.35em] focus:outline-none",
      className,
    )}
    {...props}
  />
));
AuthCodeInput.displayName = "AuthCodeInput";

/** The shared Google OAuth button — the neutral ghost, never the second blue. */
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
      className="flex h-11 w-full items-center justify-center gap-2.5 rounded-md border border-[var(--border-strong)] bg-transparent px-3 text-[13px] font-medium text-[var(--text-body)] transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--surface-secondary)] disabled:opacity-50"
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

/**
 * AuthError — the one banner shape for every auth surface (V2). Thin wrapper
 * over AuthNotice so the plate, hairline and contrast stay production's.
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
    <AuthNotice
      tone={tone === "warn" ? "warning" : "danger"}
      role="alert"
      data-testid={testId}
    >
      {children}
    </AuthNotice>
  );
}

/**
 * CodeInput — the 6-digit readout as a CONTROLLED field (V2). Same plate as
 * AuthCodeInput; this one owns the digits-only filter so the five call sites
 * stop repeating it.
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
    <AuthCodeInput
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
      required
    />
  );
}
