"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  AuthShell,
  AuthCard,
  AuthError,
  AuthHeading,
  CodeInput,
  AUTH_ALT_LINK_CLASS,
  AUTH_LINK_CLASS,
} from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

/**
 * /verify-email — the standalone, RETURNABLE half of email verification.
 *
 * Verification used to live only as `useState` inside /register. Closing that
 * tab destroyed the only way to finish signing up: no URL returned to it, the
 * login refusal ("Please verify your email before signing in") offered no
 * resend, and re-registering deliberately refuses to rewrite the password — so
 * the account was permanently unreachable by its own owner.
 *
 * This page is that URL. It is deliberately password-free: it proves email
 * ownership with the emailed code and then hands off to /login. /register keeps
 * its inline step because it still holds the password in memory and can auto
 * sign-in; this is the recovery path, not a replacement.
 */
function VerifyEmailInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);

  // Resend state — same contract as /register's: the API returns one generic
  // 200 for every outcome (anti-enumeration), so the notice must not claim to
  // know whether an account exists.
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendNotice, setResendNotice] = useState("");
  const [isResending, setIsResending] = useState(false);

  // Prefill from ?email=… (the link on /register and on the login refusal).
  // Read once into state so the field stays editable — a user who lands here
  // from a bookmark with the wrong address must be able to correct it.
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
    try {
      const res = await fetch("/api/auth/resend-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (res.ok) {
        setResendNotice("If that email needs verification, a new code was sent.");
        setResendCooldown(60);
      } else if (res.status === 429) {
        const data = await res.json().catch(() => ({}) as { error?: string });
        const secs = /(\d+) seconds/.exec(data.error ?? "")?.[1];
        setResendNotice(
          "Too many requests. Please wait a moment before trying again.",
        );
        setResendCooldown(secs ? Number(secs) : 60);
      } else {
        setResendNotice("Couldn't send a code right now. Please try again.");
      }
    } catch {
      setResendNotice("Couldn't send a code right now. Please try again.");
    }
    setIsResending(false);
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");

    try {
      const res = await fetch("/api/auth/verify-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, code }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Verification failed");

      // No password in hand here, so no auto sign-in — send them to the form
      // that has one, with the good news and "Forgot password?" both present.
      router.push("/login?verified=1");
    } catch (err: any) {
      setError(err.message || "An unexpected error occurred");
      setIsLoading(false);
    }
  };

  return (
    <AuthShell>
      <AuthHeading
        eyebrow="Almost there"
        title="Verify your email"
        description="Enter the 6-digit code we emailed you. Codes expire after 15 minutes — send a fresh one if yours has."
      />

      <AuthCard
        footer={
          <>
            Already verified?{" "}
            <Link href="/login" className={AUTH_LINK_CLASS}>
              Sign in
            </Link>
          </>
        }
      >
        <form onSubmit={handleVerify} className="space-y-4">
          {error && <AuthError>{error}</AuthError>}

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

          <CodeInput label="6-digit code" value={code} onChange={setCode} />

          <Button
            type="submit"
            variant="primary"
            className="h-11 w-full text-body"
            isLoading={isLoading}
            disabled={code.length !== 6 || !email}
          >
            Verify email
          </Button>
        </form>

        <div className="mt-5 space-y-1.5 text-center text-body-sm text-themed-dim">
          {resendNotice && <p className="text-themed-muted">{resendNotice}</p>}
          <p>
            Didn&apos;t get it?{" "}
            <button
              type="button"
              onClick={handleResend}
              disabled={resendCooldown > 0 || isResending || !email}
              data-testid="verify-email-resend"
              className={`${AUTH_LINK_CLASS} disabled:cursor-not-allowed disabled:no-underline disabled:opacity-50`}
            >
              {resendCooldown > 0
                ? `Resend code (${resendCooldown}s)`
                : "Resend code"}
            </button>
          </p>
        </div>
      </AuthCard>

      <div className="mt-6 text-center">
        <Link href="/register" className={AUTH_ALT_LINK_CLASS}>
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
