"use client";

import React from "react";
import { RippleField } from "@/components/auth/RippleField";

/**
 * AuthShell — split-screen chrome for login/register.
 * Left: centered logo + form. Right (desktop): dark pixel-ripple field.
 */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-[var(--background)]">
      <div className="relative h-36 shrink-0 lg:hidden">
        <RippleField className="absolute inset-0" />
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-white.webp" alt="RippleUGC" className="h-8" />
        </div>
      </div>

      <main className="flex w-full flex-1 flex-col items-center justify-center px-6 py-10 sm:px-10 lg:max-w-[30rem] lg:flex-none lg:px-14 xl:max-w-[34rem]">
        <div className="mx-auto w-full max-w-sm text-center">
          <div className="mb-8 hidden lg:flex lg:justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-black.webp" alt="RippleUGC" className="h-8 dark:hidden" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-white.webp" alt="RippleUGC" className="hidden h-8 dark:block" />
          </div>
          {children}
        </div>
      </main>

      <div className="relative hidden flex-1 lg:block border-l border-black/5 dark:border-white/5">
        <RippleField className="absolute inset-0" />
      </div>
    </div>
  );
}
