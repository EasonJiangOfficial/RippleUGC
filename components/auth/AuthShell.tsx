"use client";

import React from "react";
import { RippleField } from "@/components/auth/RippleField";

/**
 * AuthShell — split-screen chrome for login/register.
 * Left: logo + form. Right (desktop): neutral pixel-ripple field.
 */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-[var(--background)]">
      <div className="relative h-36 shrink-0 lg:hidden">
        <RippleField className="absolute inset-0" />
        <div className="absolute inset-0 flex items-center px-6 pointer-events-none">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-black.webp" alt="RippleUGC" className="h-8 dark:hidden" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-white.webp" alt="RippleUGC" className="hidden h-8 dark:block" />
        </div>
      </div>

      <main className="flex w-full flex-1 flex-col justify-center px-6 py-10 sm:px-10 lg:max-w-[30rem] lg:flex-none lg:px-14 xl:max-w-[34rem]">
        <div className="w-full max-w-sm">
          <div className="mb-8 hidden lg:block">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-black.webp" alt="RippleUGC" className="h-8 dark:hidden" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-white.webp" alt="RippleUGC" className="hidden h-8 dark:block" />
          </div>
          {children}
        </div>
      </main>

      <div className="relative hidden flex-1 lg:block">
        <RippleField className="absolute inset-0" />
      </div>
    </div>
  );
}
