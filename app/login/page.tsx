"use client";

import { useState } from "react";
import { signIn, signOut } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  AuthShell,
  AuthCard,
  AuthDivider,
  GoogleAuthButton,
} from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { AlertCircle, ShieldCheck } from "lucide-react";
import { motion } from "framer-motion";
import { startTwoFactor, verifyTwoFactorCode } from "@/lib/auth/client";
import { safeInternalPath } from "@/lib/safe-redirect";
import {
  resolveLoginRedirect,
  type AccountHomeUser,
} from "@/lib/account-home";

/**
 * Auth-card redesign: heading above a white AuthCard on the near-white
 * (#F9FAFB) panel — Google first, "or continue with", labeled fields, footer
 * strip. ALL auth behavior below (2FA start / verify, credential signIn,
 * brand-role bounce, VA / editor / coaching landings, callbackUrl handling,
 * error + loading states, links) is unchanged from the previous layout.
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
  // Default landing = Auto Poster (the creator home). Google OAuth can't
  // know the role pre-auth; non-creator sessions get bounced to their own
  // workspace by the role guards, same as the old /dashboard default did.
  const callbackUrl = safeInternalPath(rawCallback, "/posts/create");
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
    router.push(resolveLoginRedirect(sessionUser, rawCallback));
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
          <AuthCard>
            <div className="mb-5 text-center">
              <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-blue-500/20 bg-blue-500/10">
                <ShieldCheck size={20} className="text-blue-400" />
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-themed">
                Enter your code
              </h1>
              <p className="mt-1.5 text-sm text-themed-muted">
                We emailed a 6-digit code{emailHint ? ` to ${emailHint}` : ""}.
                It expires in 10 minutes.
              </p>
              {codeDelayed && (
                <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">
                  We&apos;re having trouble sending email right now, so your
                  code may take a minute or two to arrive.
                </p>
              )}
            </div>

            <form onSubmit={handleVerifyCode} className="space-y-3">
              {error && (
                <motion.div
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="flex items-center gap-2 rounded-xl border border-red-500/20 bg-red-500/10 p-2.5 text-sm text-red-400"
                >
                  <AlertCircle size={16} />
                  <p>{error}</p>
                </motion.div>
              )}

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
            className="mt-4 w-full text-center text-xs text-themed-dim transition-colors hover:text-themed-muted"
          >
            Use a different account
          </button>
        </>
      ) : (
        <>
          <div className="mb-5 text-center">
            <h1 className="text-2xl font-bold tracking-tight text-themed">
              Welcome back
            </h1>
            <p className="mt-1.5 text-sm text-themed-muted">
              Sign in to your account
            </p>
          </div>

          <AuthCard
            footer={
              <>
                Don&apos;t have an account?{" "}
                <Link
                  href="/register"
                  className="font-medium text-blue-500 transition-colors hover:text-blue-400"
                >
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
                <div
                  data-testid="login-verified-banner"
                  className="flex items-start gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-2.5 text-sm text-emerald-500"
                >
                  <ShieldCheck size={16} className="mt-0.5 shrink-0" />
                  <p>Your email is verified. Sign in to finish setting up.</p>
                </div>
              )}
              {error && (
                <motion.div
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="flex items-start gap-2 rounded-xl border border-red-500/20 bg-red-500/10 p-2.5 text-sm text-red-400"
                >
                  <AlertCircle size={16} className="mt-0.5 shrink-0" />
                  <p>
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
                          className="font-medium underline transition-colors hover:text-red-300"
                          data-testid="login-verify-email-link"
                        >
                          Enter your code
                        </Link>
                      </>
                    )}
                  </p>
                </motion.div>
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
                <div className="mt-1.5 flex justify-end">
                  <Link
                    href="/forgot-password"
                    className="text-xs text-themed-dim transition-colors hover:text-themed-muted"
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

          <div className="mt-4 text-center text-xs text-themed-dim">
            <Link href="/login/brand" className="transition-colors hover:text-themed-muted">
              Looking for Brand login?
            </Link>
          </div>
        </>
      )}
    </AuthShell>
  );
}
