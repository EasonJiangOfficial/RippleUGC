"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { AuthShell, AuthCard } from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { AlertCircle, ShieldCheck } from "lucide-react";

/**
 * /verify-email — the standalone, RETURNABLE half of email verification.
 *
 * Verification only ever existed as `useState` inside /register (and the
 * team-invite flow). Closing that tab destroyed the only way to finish signing
 * up: no URL returned to it, the login refusal ("Please verify your email
 * before signing in") offered no resend, and re-registering deliberately
 * refuses to rewrite the password — so the account became unreachable by its
 * own owner. This page is that URL.
 *
 * It is deliberately password-free: it proves email ownership with the emailed
 * code and hands off to /login. /register keeps its inline step because it
 * still holds the password in memory and can auto sign-in; this is the
 * recovery path, not a replacement.
 *
 * NOTE ON "TOKENS": RippleUGC's verification email carries a 6-DIGIT CODE and
 * no link (lib/notifications.ts sendVerificationEmail). There is no token in a
 * URL to consume, so this page is a code-entry surface. Nothing secret is ever
 * put into the URL or rendered as text.
 */

/**
 * Server error string → human copy. The API's own strings are terse and one of
 * them ("Code expired. Please sign up again.") actively misdirects, since a
 * resend fixes it and signing up again does not. Anything unrecognised falls
 * back to neutral copy rather than being echoed raw.
 */
function humanError(serverError: string | undefined, status: number): string {
  if (status === 429) {
    return "Too many tries. Please wait a moment, then try again.";
  }
  const raw = serverError ?? "";
  if (raw.startsWith("Code expired")) {
    return "That code has run out. Codes last 15 minutes. Send a new one below, then enter it here.";
  }
  if (raw === "Incorrect code") {
    return "That code is not right. Check the email again, or send a new code below.";
  }
  if (raw === "No pending verification") {
    // Deliberately non-committal. The API returns this for an unknown address
    // AND for one that is already verified, so the page must not guess which.
    return "There is no code waiting for this address. If you already verified, sign in below. If not, send a new code.";
  }
  if (raw === "Invalid request") {
    return "Please enter your email address and the 6-digit code.";
  }
  return "We could not check that code. Please try again in a moment.";
}

function VerifyEmailInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);

  // Resend state — same contract as /register's: the API returns ONE generic
  // 200 for every outcome (anti-enumeration), so the notice must never claim
  // to know whether an account exists.
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendNotice, setResendNotice] = useState("");
  const [isResending, setIsResending] = useState(false);

  // Prefill from ?email=… (the link on the login refusal). Read once into
  // state so the field stays editable: someone arriving from a stale bookmark
  // with the wrong address has to be able to correct it.
  useEffect(() => {
    const fromUrl = searchParams?.get("email");
    if (fromUrl) setEmail(fromUrl);
  }, [searchParams]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => setResendCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  const handleResend = async () => {
    if (resendCooldown > 0 || isResending || !email) return;
    setIsResending(true);
    setError("");
    // Honest outcomes (same rules as /register):
    //  - 2xx  → neutral notice + 60s cooldown.
    //  - 429  → "wait" notice + cooldown matching the server's retry window.
    //  - other → failure notice, NO cooldown, so retry is immediate.
    try {
      const res = await fetch("/api/auth/resend-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (res.ok) {
        setResendNotice("If that email needs verification, a new code is on its way.");
        setResendCooldown(60);
      } else if (res.status === 429) {
        const data = await res.json().catch(() => ({}) as { error?: string });
        const secs = /(\d+) seconds/.exec(data.error ?? "")?.[1];
        setResendNotice("Too many requests. Please wait a moment before asking again.");
        setResendCooldown(secs ? Number(secs) : 60);
      } else {
        setResendNotice("We could not send a code right now. Please try again.");
      }
    } catch {
      setResendNotice("We could not send a code right now. Please try again.");
    }
    setIsResending(false);
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");
    setResendNotice("");

    try {
      const res = await fetch("/api/auth/verify-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, code }),
      });
      const data = await res.json().catch(() => ({}) as { error?: string });
      if (!res.ok) {
        setError(humanError(data?.error, res.status));
        setIsLoading(false);
        return;
      }

      // No password in hand here, so no auto sign-in. Send them to the form
      // that has one, with the good news and "Forgot password?" both present.
      // The code is NEVER carried into this URL.
      router.push("/login?verified=1");
    } catch {
      setError("We could not reach the server. Please try again in a moment.");
      setIsLoading(false);
    }
  };

  return (
    <AuthShell>
      <div className="mb-5 text-center">
        <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-blue-500/20 bg-blue-500/10">
          <ShieldCheck size={20} className="text-blue-400" />
        </div>
        <h1 className="mb-1 text-2xl font-bold tracking-tight text-themed">
          Verify your email
        </h1>
        <p className="text-sm text-themed-muted">
          Enter the 6-digit code we emailed you. Codes last 15 minutes. If yours
          has run out, send a new one.
        </p>
      </div>

      <AuthCard
        footer={
          <>
            Already verified?{" "}
            <Link
              href="/login"
              className="font-medium text-blue-500 transition-colors hover:text-blue-400"
            >
              Sign in
            </Link>
          </>
        }
      >
        <form onSubmit={handleVerify} className="space-y-3">
          {error && (
            <div
              data-testid="verify-email-error"
              className="flex items-start gap-2 rounded-xl border border-red-500/20 bg-red-500/10 p-2.5 text-sm text-red-400"
            >
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
              <p>{error}</p>
            </div>
          )}

          <Input
            label="Email address"
            className="h-11"
            type="email"
            placeholder="you@example.com"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />

          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label="6-digit code"
            maxLength={6}
            placeholder="000000"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            required
            className="h-12 w-full rounded-lg border border-themed bg-black/5 text-center text-xl font-bold tracking-[0.25em] text-themed placeholder:text-themed-dim focus:border-white/30 focus:outline-none focus:ring-1 focus:ring-white/30 dark:bg-white/5 sm:text-2xl sm:tracking-[0.4em]"
          />

          <Button
            type="submit"
            variant="primary"
            className="h-11 w-full text-sm"
            isLoading={isLoading}
            disabled={code.length !== 6 || !email}
          >
            Verify email
          </Button>
        </form>

        <div className="mt-4 space-y-1.5 text-center text-sm text-themed-dim">
          {resendNotice && (
            <p data-testid="verify-email-resend-notice" className="text-themed-muted">
              {resendNotice}
            </p>
          )}
          <p>
            Did not get it?{" "}
            <button
              type="button"
              onClick={handleResend}
              disabled={resendCooldown > 0 || isResending || !email}
              data-testid="verify-email-resend"
              className="font-medium text-blue-500 transition-colors hover:text-blue-400 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:text-blue-500"
            >
              {resendCooldown > 0 ? `Send a new code (${resendCooldown}s)` : "Send a new code"}
            </button>
          </p>
        </div>
      </AuthCard>

      <div className="mt-6 text-center text-sm">
        <Link
          href="/register"
          className="font-medium text-themed-dim transition-colors hover:text-themed"
        >
          Need a new account? Sign up
        </Link>
      </div>
    </AuthShell>
  );
}

export default function VerifyEmailPage() {
  // useSearchParams() needs a Suspense boundary to keep the route statically
  // renderable (Next App Router).
  return (
    <Suspense fallback={null}>
      <VerifyEmailInner />
    </Suspense>
  );
}
