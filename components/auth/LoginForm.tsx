"use client";

import React, { useEffect, useState } from "react";
import { signIn } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  AuthCard,
  AuthDivider,
  AuthError,
  AuthHeading,
  CodeInput,
  GoogleAuthButton,
  AUTH_LINK_CLASS,
} from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { startTwoFactor, verifyTwoFactorCode } from "@/lib/auth/client";

/**
 * LoginForm — the credential + email-code 2FA state machine, ONCE.
 *
 * It was re-implemented three times (`/login`, `/login/brand`,
 * `/community/login` — redesign plan §3A #4). This is the gate every real user
 * passes through, so three copies was three chances to drift; the community
 * login already had to be retrofitted once (Codex lockout) when it skipped the
 * 2FA start/verify hop the other two did.
 *
 * The flow is byte-for-byte what the three pages did: POST /2fa/start with the
 * password first — a recognized device proceeds straight to
 * signIn("credentials"), an unrecognized one (new browser / new IP) is shown
 * the emailed 6-digit code step (/2fa/verify) before signIn. Calling
 * signIn("credentials") directly instead is what the `authorize` 2FA gate
 * rejects.
 *
 * What actually differs per entry is only copy, the Google callbackUrl, the
 * footer / alternate links, and what happens AFTER NextAuth accepts the
 * credentials — which is `onAuthenticated`.
 */
export interface LoginFormProps {
  /** Micro-caps eyebrow — what distinguishes three "Welcome back" screens. */
  eyebrow: string;
  description: string;
  /** Where Google OAuth returns to. Callers pass a safeInternalPath() result. */
  googleCallbackUrl: string;
  /**
   * Runs once NextAuth has accepted the credentials. Return a message to show
   * it and re-enable the form; return nothing when you have started a
   * navigation — the form deliberately stays disabled through the redirect so
   * a fast double-tap cannot fire a SECOND login before it completes (the
   * component unmounts on navigation, so nothing sticks).
   */
  onAuthenticated: () => Promise<string | void>;
  /** Card footer strip ("Don't have an account? …"). */
  footer?: React.ReactNode;
  /** The quiet cross-entry link under the card. */
  altLink?: React.ReactNode;
}

export function LoginForm({
  eyebrow,
  description,
  googleCallbackUrl,
  onAuthenticated,
  footer,
  altLink,
}: LoginFormProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);

  // 2FA step state — shown when /2fa/start says a code was emailed.
  const [twoFactor, setTwoFactor] = useState(false);
  const [code, setCode] = useState("");
  const [emailHint, setEmailHint] = useState("");
  const [codeDelayed, setCodeDelayed] = useState(false);

  // ── Unverified-email recovery ────────────────────────────────────────────
  // "Please verify your email before signing in" used to be a dead end: no
  // resend, no link, and re-registering will not rewrite the password — so a
  // user whose code email was lost or expired had NO route back into their own
  // account. /api/auth/resend-verification existed but the register tab was
  // its only caller.
  const [unverified, setUnverified] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendNotice, setResendNotice] = useState("");
  const [isResending, setIsResending] = useState(false);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => setResendCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  // /verify-email sends the freshly verified user here; confirm it so the trip
  // does not end on a bare "Welcome back".
  const searchParams = useSearchParams();
  const justVerified = searchParams?.get("verified") === "1";

  const handleResendVerification = async () => {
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

  const handleGoogleSignIn = async () => {
    setIsGoogleLoading(true);
    try {
      await signIn("google", { callbackUrl: googleCallbackUrl });
    } catch {
      setError("Failed to start Google sign-in");
      setIsGoogleLoading(false);
    }
  };

  /**
   * Complete a credential sign-in once the device is allowed to proceed
   * (recognized, or just passed the 2FA code). NextAuth re-verifies the
   * password; the `authorize` 2FA gate then admits the now-trusted device.
   */
  const completeSignIn = async () => {
    const res = await signIn("credentials", {
      redirect: false,
      email,
      password,
    });

    if (res?.error) {
      setError("Invalid email or password");
      setIsLoading(false);
      return;
    }

    const failure = await onAuthenticated();
    if (failure) {
      setError(failure);
      setIsLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");
    setUnverified(false);
    setResendNotice("");

    try {
      // Pre-login: verify password + device. Recognized device → proceed;
      // unrecognized → a code is emailed and we show the code step.
      const start = await startTwoFactor(email, password);
      if (start.kind === "error") {
        setError(start.message);
        setUnverified(start.unverified === true);
        setIsLoading(false);
        return;
      }
      if (start.kind === "2fa_required") {
        setEmailHint(start.emailHint);
        setCodeDelayed(start.delayed);
        setTwoFactor(true);
        setIsLoading(false);
        return;
      }
      await completeSignIn();
    } catch {
      setError("An unexpected error occurred");
      setIsLoading(false);
    }
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");

    try {
      const verify = await verifyTwoFactorCode(email, password, code);
      if (verify.kind === "error") {
        setError(verify.message);
        setIsLoading(false);
        return;
      }
      await completeSignIn();
    } catch {
      setError("An unexpected error occurred");
      setIsLoading(false);
    }
  };

  if (twoFactor) {
    return (
      <>
        <AuthHeading
          eyebrow="Security check"
          title="Enter your code"
          description={`We emailed a 6-digit code${
            emailHint ? ` to ${emailHint}` : ""
          }. It expires in 10 minutes.`}
        >
          {codeDelayed && (
            <p className="mt-2 text-body-sm text-[var(--color-warning)]">
              We&apos;re having trouble sending email right now, so your code
              may take a minute or two to arrive.
            </p>
          )}
        </AuthHeading>

        <AuthCard>
          <form onSubmit={handleVerifyCode} className="space-y-4">
            {error && <AuthError>{error}</AuthError>}

            <CodeInput label="6-digit code" value={code} onChange={setCode} />

            <Button
              type="submit"
              variant="primary"
              className="h-11 w-full text-body"
              isLoading={isLoading}
              disabled={code.length !== 6}
            >
              Verify and sign in
            </Button>
          </form>
        </AuthCard>

        <button
          type="button"
          onClick={() => {
            setTwoFactor(false);
            setCode("");
            setError("");
          }}
          className="mt-6 w-full text-center text-control text-themed-dim transition-colors hover:text-themed"
        >
          Use a different account
        </button>
      </>
    );
  }

  return (
    <>
      <AuthHeading
        eyebrow={eyebrow}
        title="Welcome back"
        description={description}
      />

      <AuthCard footer={footer}>
        <GoogleAuthButton
          onClick={handleGoogleSignIn}
          loading={isGoogleLoading}
          label="Sign in with Google"
        />

        <AuthDivider />

        <form onSubmit={handleSubmit} className="space-y-4">
          {justVerified && !error && (
            <p
              data-testid="login-just-verified"
              role="status"
              className="border border-[var(--color-success)] bg-[color-mix(in_srgb,var(--color-success)_8%,transparent)] p-3 text-body-sm text-[var(--color-success)]"
            >
              Email verified. Sign in to finish setting up your account.
            </p>
          )}

          {error && <AuthError>{error}</AuthError>}

          {/* The way OUT of the refusal above. Both routes are offered because
              they fail differently: the code may simply be sitting in a spam
              folder (enter it), or it may be gone/expired (resend). */}
          {unverified && (
            <div
              data-testid="login-unverified-recovery"
              className="space-y-1.5 text-body-sm text-themed-dim"
            >
              {resendNotice && (
                <p className="text-themed-muted">{resendNotice}</p>
              )}
              <p>
                <Link
                  href={`/verify-email?email=${encodeURIComponent(email)}`}
                  className={AUTH_LINK_CLASS}
                >
                  Enter your code
                </Link>
                {" · "}
                <button
                  type="button"
                  onClick={handleResendVerification}
                  disabled={resendCooldown > 0 || isResending || !email}
                  data-testid="login-resend-verification"
                  className={`${AUTH_LINK_CLASS} disabled:cursor-not-allowed disabled:no-underline disabled:opacity-50`}
                >
                  {resendCooldown > 0
                    ? `Resend code (${resendCooldown}s)`
                    : "Resend code"}
                </button>
              </p>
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

          <div>
            <Input
              label="Password"
              className="h-11"
              type="password"
              revealable
              placeholder="••••••••"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <div className="mt-2 flex justify-end">
              <Link
                href="/forgot-password"
                className="text-control text-themed-dim transition-colors hover:text-themed"
              >
                Forgot password?
              </Link>
            </div>
          </div>

          <Button
            type="submit"
            variant="primary"
            className="h-11 w-full text-body"
            isLoading={isLoading}
          >
            Sign In
          </Button>
        </form>
      </AuthCard>

      {altLink ? <div className="mt-6 text-center">{altLink}</div> : null}
    </>
  );
}
