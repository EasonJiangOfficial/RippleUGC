"use client";

import { isCreatorLoginCandidate, loginContinuationHref } from "@/lib/auth/login-continuation-href";
import { useState } from "react";
import { signIn, signOut } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  AUTH_LINK,
  AUTH_LINK_MUTED,
  AuthCard,
  AuthDivider,
  AuthHeading,
  AuthNotice,
  AuthShell,
  GoogleAuthButton,
} from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ShieldCheck } from "lucide-react";
import { startTwoFactor, verifyTwoFactorCode } from "@/lib/auth/client";
import { safeInternalPath } from "@/lib/safe-redirect";
import {
  resolveLoginRedirect,
  type AccountHomeUser,
} from "@/lib/account-home";

/**
 * RIPPLE x LINEAR redesign: left-aligned heading above a token-driven
 * AuthCard — Google first, "or continue with", labeled fields, footer strip.
 * The hardcoded blues, reds and greens are gone; every colour now comes from a
 * token, so both themes flip together. ALL auth behavior below (2FA start /
 * verify, credential signIn, brand-role bounce, VA / editor / coaching
 * landings, callbackUrl handling, error + loading states, links) is unchanged.
 */
export default function LoginPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawCallback = searchParams?.get("callbackUrl") ?? "";
  // Set by /verify-email after it consumes the emailed code. That page is
  // password-free (it is the recovery path, so it never holds one) and cannot
  // auto sign-in, so it hands off here — and without this banner the handoff
  // looked like a silent bounce back to a plain login form.
  const justVerified = searchParams?.get("verified") === "1";
  // Open-redirect guarded by safeInternalPath: only a same-origin in-app path
  // is honored; absolute, protocol-relative, backslash, encoded-control-char,
  // and userinfo "@" payloads fall back to /dashboard. rawCallback is kept raw
  // for the coach-landing default-vs-deeplink check below.
  // Google learns the role after authentication. The continuation checks the
  // server offer before the callback, then preserves the account home.
  const callbackUrl = loginContinuationHref(rawCallback);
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
      await signIn("google", { callbackUrl });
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

    // Brand accounts must use the brand login
    const sessionRes = await fetch("/api/auth/session");
    const session = await sessionRes.json();
    const role = session?.user?.role;
    if (!sessionRes.ok || !["CREATOR", "BRAND", "VA"].includes(role)) {
      setError("We couldn't check your account. Please try again.");
      setIsLoading(false);
      return;
    }

    if (role === "BRAND") {
      // The creator login never leaves a BRAND session active.
      await signOut({ redirect: false });
      // Dual-account bridge (#60): a brand/community owner who came from the
      // creator-signup bridge arrives here with a valid internal callbackUrl
      // (e.g. /enable-creator). Forward it to the brand login so the post-auth
      // destination survives this bounce — the ONLY way the bridge can land a
      // brand owner on the enable step without an unauthenticated observer ever
      // being told which login applied (anti-enumeration). Open-redirect guarded
      // by safeInternalPath (same-origin in-app path only — blocks absolute,
      // protocol-relative, backslash, encoded-control-char, and userinfo "@"
      // payloads). An empty result ⇒ no usable callbackUrl ⇒ the unchanged
      // error message.
      const fwd = safeInternalPath(rawCallback, "");
      if (fwd) {
        router.push(`/login/brand?callbackUrl=${encodeURIComponent(fwd)}`);
        return;
      }
      setError(
        "This is the creator login. Sign in at /login/brand with your brand account."
      );
      setIsLoading(false);
      return;
    }

    // VA / editor / coaching-account / default-creator landing: ONE shared
    // rule (lib/account-home.ts resolveLoginRedirect) also used by the
    // already-signed-in guard in middleware.ts, so the two can never drift.
    // VA and editor land unconditionally on their bare workspace root
    // (deep-link callbackUrls into a creator/brand page would just be
    // bounced back there by the role-confinement middleware anyway); a
    // coaching account homes in its org workspace unless an explicit
    // callbackUrl deep link overrides it; everyone else gets the
    // account-home default (Auto Poster for creators).
    //
    // Keep the button disabled (isLoading stays true) through the redirect so a
    // fast double-tap can't fire a SECOND login before navigation completes
    // (Codex). The component unmounts on navigation, so the spinner never sticks.
    const sessionUser = session?.user as AccountHomeUser | undefined;
    const destination = resolveLoginRedirect(sessionUser, rawCallback);
    router.push(isCreatorLoginCandidate(sessionUser) ? loginContinuationHref(destination) : destination);
    router.refresh();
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

  return (
    <AuthShell>
      {twoFactor ? (
        <>
          <AuthHeading icon={ShieldCheck} title="Enter your code">
            We emailed a 6-digit code{emailHint ? ` to ${emailHint}` : ""}. It
            expires in 10 minutes.
          </AuthHeading>

          <AuthCard>
            <form onSubmit={handleVerifyCode} className="space-y-3">
              {codeDelayed && (
                <AuthNotice tone="warning">
                  We&apos;re having trouble sending email right now, so your
                  code may take a minute or two to arrive.
                </AuthNotice>
              )}
              {error && <AuthNotice>{error}</AuthNotice>}

              <Input
                className="h-11"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="6-digit code"
                aria-label="6-digit code"
                icon={ShieldCheck}
                value={code}
                onChange={(e) =>
                  setCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                }
                required
              />

              <Button
                type="submit"
                variant="primary"
                className="h-11 w-full text-sm"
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
            className={`mt-4 text-[13px] ${AUTH_LINK_MUTED}`}
          >
            Use a different account
          </button>
        </>
      ) : (
        <>
          <AuthHeading title="Welcome back">
            Sign in to your account
          </AuthHeading>

          <AuthCard
            footer={
              <>
                Don&apos;t have an account?{" "}
                <Link href="/register" className={AUTH_LINK}>
                  Create one
                </Link>
              </>
            }
          >
            <GoogleAuthButton
              onClick={handleGoogleSignIn}
              loading={isGoogleLoading}
              label="Sign in with Google"
            />

            <AuthDivider />

            <form onSubmit={handleSubmit} className="space-y-4">
              {justVerified && !error && (
                <AuthNotice
                  tone="success"
                  icon={ShieldCheck}
                  data-testid="login-verified-banner"
                >
                  Your email is verified. Sign in to finish setting up.
                </AuthNotice>
              )}
              {error && (
                <AuthNotice>
                  {error}
                  {/*
                    The one refusal a user cannot act on from here: the
                    account exists and the password is right, but the email
                    was never verified. Until now the only code entry point
                    was the /register tab they had already closed, which
                    stranded the account for good. /verify-email is the way
                    back. Rendered ONLY for this message, so it adds no
                    enumeration signal the message itself did not already
                    carry.
                  */}
                  {error.includes("verify your email") && (
                    <>
                      {" "}
                      <Link
                        href={`/verify-email${email ? `?email=${encodeURIComponent(email)}` : ""}`}
                        data-testid="login-verify-email-link"
                      >
                        Enter your code
                      </Link>
                    </>
                  )}
                </AuthNotice>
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
                    className={`text-[12px] ${AUTH_LINK_MUTED}`}
                  >
                    Forgot password?
                  </Link>
                </div>
              </div>

              <Button
                type="submit"
                variant="primary"
                className="h-11 w-full text-sm"
                isLoading={isLoading}
              >
                Sign In
              </Button>
            </form>
          </AuthCard>

          <div className="mt-4 text-[13px]">
            <Link href="/login/brand" className={AUTH_LINK_MUTED}>
              Looking for Brand login?
            </Link>
          </div>
        </>
      )}
    </AuthShell>
  );
}
