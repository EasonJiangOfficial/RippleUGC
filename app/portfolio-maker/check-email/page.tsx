"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useState } from "react";
import Link from "next/link";
import { Mail } from "lucide-react";

/**
 * Shown after a submit (and reachable directly to re-request a magic link).
 * The resend endpoint always returns 200 — no account enumeration.
 */
export default function CheckEmailPage() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");

  const resend = async (): Promise<void> => {
    if (!email.trim()) return;
    setState("sending");
    try {
      await fetch("/api/portfolio/resend-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
    } catch {
      /* generic success regardless — no enumeration */
    }
    setState("sent");
  };

  return (
    <main className="mx-auto flex max-w-md flex-col items-center px-6 py-24 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] text-[var(--color-primary)]">
        <Mail className="h-7 w-7" />
      </div>
      <h1 className="mt-6 text-2xl font-bold">Check your email</h1>
      <p className="mt-2 text-sm text-[var(--glass-text-muted)]">
        We sent a private link to manage your portfolio and track its progress.
        It can take a couple of minutes to arrive, and check spam.
      </p>

      <div className="mt-8 w-full rounded-2xl border border-[var(--input-border)] bg-[var(--surface)] p-6 text-left">
        <p className="text-sm font-medium">Didn&apos;t get it?</p>
        {state === "sent" ? (
          <p className="mt-2 text-sm text-[var(--color-success)]">
            If a portfolio exists for that email, a secure link is on its way.
          </p>
        ) : (
          <div className="mt-3 flex gap-2">
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="flex-1 rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2 text-sm outline-none focus:border-[var(--color-primary)]"
            />
            <button
              type="button"
              onClick={resend}
              disabled={state === "sending"}
              className="flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-semibold text-[var(--color-primary-foreground)] disabled:opacity-60"
            >
              {state === "sending" && (
                <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
              )}
              Resend
            </button>
          </div>
        )}
      </div>

      <Link
        href="/portfolio-maker"
        className="mt-6 text-sm text-[var(--color-primary)] hover:underline"
      >
        Back to Portfolio Maker
      </Link>
    </main>
  );
}
