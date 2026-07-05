"use client";

import React from "react";
import { RippleField } from "@/components/auth/RippleField";

/** Left form column — darker light gray in light mode. */
export const AUTH_PANEL_BG = "#e2e4e9";

/**
 * AuthShell — split-screen chrome for login/register.
 * Left: centered logo + form on a muted gray panel.
 * Right (desktop): off-white ripple field.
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
        <div className="mx-auto w-full max-w-sm text-center">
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
