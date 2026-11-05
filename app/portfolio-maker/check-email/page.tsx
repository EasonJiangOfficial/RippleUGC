"use client";

import { useState } from "react";
import Link from "next/link";
import { Mail } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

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
      {/* ⚠️ `text-heading-2` (32px / 400), not a DISPLAY size.
            Owner, 2026-08-28: *"if theres any surfaces with that big ass ugly
            bolded font fix it"*. `.text-heading-1` is 48px at weight 700 and
            app/globals.css's own type scale classes it as a DISPLAY role — one
            of three allowed past the 590 weight ceiling BECAUSE they are 40px
            and up. This is a working screen, not a poster. Same change as
            components/ui/PageHeader.tsx. */}
      <h1 className="mt-6 text-heading-2 text-themed">Check your email</h1>
      <p className="mt-3 text-body text-themed-muted">
        We sent a private link to manage your portfolio and track its progress.
        It can take a couple of minutes to arrive, and check spam.
      </p>

      <div className="surface-card mt-8 w-full p-6 text-left">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
          Didn&apos;t get it?
        </p>
        {state === "sent" ? (
          <p
            role="status"
            aria-live="polite"
            className="mt-2.5 text-body-sm text-[var(--color-success)]"
          >
            If a portfolio exists for that email, a secure link is on its way.
          </p>
        ) : (
          <div className="mt-3 flex items-start gap-2">
            <div className="flex-1">
              <Input
                type="email"
                aria-label="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
            </div>
            <Button
              type="button"
              size="sm"
              onClick={resend}
              isLoading={state === "sending"}
              allowDuringImpersonation
              className="h-12 shrink-0"
            >
              Resend
            </Button>
          </div>
        )}
      </div>

      <Link
        href="/portfolio-maker"
        className="mt-6 text-body-sm font-medium text-[var(--link)] hover:underline"
      >
        Back to Portfolio Maker
      </Link>
    </main>
  );
}
