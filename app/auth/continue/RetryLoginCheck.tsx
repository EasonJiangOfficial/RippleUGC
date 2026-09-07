"use client";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
export function RetryLoginCheck() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return <div className="mx-auto max-w-md px-6 py-16 text-center">
    <p role="alert" className="text-sm text-[var(--text-primary)]">We couldn&apos;t check your trial offer. Please try again.</p>
    <button type="button" disabled={pending} onClick={() => startTransition(() => router.refresh())} className="mt-5 rounded-md bg-[var(--accent-fill)] px-5 py-3 text-sm font-semibold text-[var(--accent-fill-label)] disabled:opacity-50">{pending ? "Checking…" : "Try again"}</button>
  </div>;
}
