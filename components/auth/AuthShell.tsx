"use client";

import React from "react";
import { RippleField } from "@/components/auth/RippleField";

/**
 * AuthShell - split-screen chrome for the auth pages (TASK #192 redesign).
 *
 * Desktop (lg+): a compact form column on the LEFT (logo on top, page content
 * below) and the blue water-ripple field filling the rest of the viewport.
 * Mobile: stacks gracefully - a short ripple band with the white logo on top,
 * then the form below, full width.
 *
 * Purely presentational: no auth logic lives here. Pages keep their own
 * submit handlers, error states and links; this component only positions them.
 *
 * Theming follows the app's CSS variables (globals.css): the form column sits
 * on var(--background) and page copy keeps using text-themed / text-themed-*.
 * The ripple panel is the fixed deep-blue brand water in BOTH themes, so the
 * logo over it is always the white variant; the form-column logo swaps
 * black/white via Tailwind's `dark:` classes exactly like the old login page.
 */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-[var(--background)]">
      {/* Mobile: compact ripple band with the white logo over the water */}
      <div className="relative h-36 shrink-0 lg:hidden">
        <RippleField className="absolute inset-0" />
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-white.webp" alt="RippleUGC" className="h-8" />
        </div>
      </div>

      {/* Left: compact form column */}
      <main className="flex w-full flex-1 flex-col justify-center px-6 py-10 sm:px-10 lg:max-w-[30rem] lg:flex-none lg:px-14 xl:max-w-[34rem]">
        <div className="mx-auto w-full max-w-sm">
          <div className="mb-8 hidden text-center lg:block">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-black.webp"
              alt="RippleUGC"
              className="mx-auto h-8 dark:hidden"
            />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-white.webp"
              alt="RippleUGC"
              className="mx-auto hidden h-8 dark:block"
            />
          </div>
          {children}
        </div>
      </main>

      {/* Right: the water-ripple field fills everything else (desktop only) */}
      <div className="relative hidden flex-1 lg:block">
        <RippleField className="absolute inset-0" />
      </div>
    </div>
  );
}
