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

/**
 * Brand login — same AuthCard layout as the creator login (Google-first,
 * "or continue with", labeled fields, footer strip). Auth behavior (2FA
 * start / verify, brand-role assertion, redirect) is unchanged.
 */
export default function BrandLoginPage() {
  const router = useRouter();
  // Honor a validated internal callbackUrl so the dual-account bridge (#60) can
  // land a brand/community owner on the enable step (/enable-creator) after the
  // creator-login bounce forwards them here. Open-redirect guarded by
  // safeInternalPath: anything that is not a same-origin in-app path — absolute,
  // protocol-relative ("//evil.com"), backslash ("/\\evil.com"), an encoded
  // control char, or a userinfo "@" — falls back to the brand dashboard.
  const searchParams = useSearchParams();
  const callbackUrl = safeInternalPath(
    searchParams?.get("callbackUrl"),
    "/brand/dashboard",
  );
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
   * (recognized, or just passed the 2FA code).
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

    // Verify this is a brand account — creators must use the creator login
    const sessionRes = await fetch("/api/auth/session");
    const session = await sessionRes.json();
    const role = session?.user?.role;

    if (role !== "BRAND") {
      // Sign them out of the just-created session so they aren't left in an
      // inconsistent state, then show a clear error.
      await signOut({ redirect: false });
      setError(
        "This is the brand login. Use the creator login to sign in with this account."
      );
      setIsLoading(false);
      return;
    }

    // Keep isLoading true through the redirect so a double-tap can't fire a
    // second login before navigation completes (Codex); the component unmounts
    // on navigation so the spinner never sticks. The destination is the
    // validated callbackUrl (default /brand/dashboard) — see its guard above.
    router.push(callbackUrl);
    router.refresh();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");

    try {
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
          <div className="mb-5 text-center">
            <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[color-mix(in_srgb,var(--link)_20%,transparent)] bg-[color-mix(in_srgb,var(--link)_10%,transparent)]">
              <ShieldCheck size={20} className="text-[var(--link)]" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-themed">
              Enter your code
            </h1>
            <p className="mt-1.5 text-sm text-themed-muted">
              We emailed a 6-digit code{emailHint ? ` to ${emailHint}` : ""}.
              It expires in 10 minutes.
            </p>
            {codeDelayed && (
              <p className="mt-2 text-xs text-[var(--color-warning)]">
                We&apos;re having trouble sending email right now, so your
                code may take a minute or two to arrive.
              </p>
            )}
          </div>

          <AuthCard>
            <form onSubmit={handleVerifyCode} className="space-y-3">
              {error && (
                <motion.div
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="flex items-center gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] p-2.5 text-sm text-[var(--color-danger)]"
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
              Sign in to your brand dashboard
            </p>
          </div>

          <AuthCard
            footer={
              <>
                Don&apos;t have an account?{" "}
                <Link
                  href="/register/brand"
                  className="font-medium text-[var(--link)] transition-colors hover:text-[var(--link)]"
                >
                  Talk to Sales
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
              {error && (
                <motion.div
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="flex items-center gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] p-2.5 text-sm text-[var(--color-danger)]"
                >
                  <AlertCircle size={16} />
                  <p>{error}</p>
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
            <Link href="/login" className="transition-colors hover:text-themed-muted">
              Looking for Creator login?
            </Link>
          </div>
        </>
      )}
    </AuthShell>
  );
}
