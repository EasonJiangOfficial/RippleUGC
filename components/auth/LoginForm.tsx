"use client";

import React, { useState } from "react";
import { signIn } from "next-auth/react";
import Link from "next/link";
import {
  AuthCard,
  AuthDivider,
  AuthError,
  AuthHeading,
  CodeInput,
  GoogleAuthButton,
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

    try {
      // Pre-login: verify password + device. Recognized device → proceed;
      // unrecognized → a code is emailed and we show the code step.
      const start = await startTwoFactor(email, password);
      if (start.kind === "error") {
        setError(start.message);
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
          className="mt-6 w-full text-center font-mono text-micro uppercase text-themed-dim transition-colors hover:text-themed"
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
                className="font-mono text-micro uppercase text-themed-dim transition-colors hover:text-themed"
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
