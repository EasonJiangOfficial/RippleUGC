"use client";

import { useState } from "react";
import { signIn, signOut } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Mail, Lock, AlertCircle, ShieldCheck } from "lucide-react";
import { motion } from "framer-motion";
import { startTwoFactor, verifyTwoFactorCode } from "@/lib/auth/client";
import {
  resolveHomeWorkspace,
  workspaceDashboard,
} from "@/lib/team/workspace";
import { sessionIsVa } from "@/lib/va/session";
import { sessionIsEditor } from "@/lib/editor/session";

export default function LoginPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawCallback = searchParams?.get("callbackUrl") ?? "";
  const callbackUrl = rawCallback.startsWith("/") && !rawCallback.startsWith("//")
    ? rawCallback
    : "/dashboard";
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
      await signOut({ redirect: false });
      setError(
        "This is the creator login. Sign in at /login/brand with your brand account."
      );
      setIsLoading(false);
      return;
    }

    // VA (virtual-assistant) staff accounts are org team staff confined to the
    // /va workspace. Their VA-ness lives in a team-membership claim (role
    // "VA"), NOT the global role — so land them on /va regardless of any
    // callbackUrl deep link into a creator/brand page (middleware would bounce
    // them there anyway; this skips the extra hop). See lib/va/session.ts.
    if (sessionIsVa(session?.user)) {
      router.push("/va");
      router.refresh();
      return;
    }

    // EDITOR staff accounts are org team staff confined to the /editor
    // workspace. Like VAs, their editor-ness lives in a team-membership claim
    // (role "EDITOR"), NOT the global role — so land them on /editor regardless
    // of any callbackUrl deep link (middleware would bounce them there anyway;
    // this skips the extra hop). See lib/editor/session.ts.
    if (sessionIsEditor(session?.user)) {
      router.push("/editor");
      router.refresh();
      return;
    }

    // Coaching accounts (auto-provisioned by a brand/community TEAM invite,
    // no creator life of their own) home in their org workspace — never the
    // creator dashboard/onboarding. Only the DEFAULT landing is overridden;
    // an explicit callbackUrl deep link is honored. Existing creators who
    // ALSO coach keep the normal creator landing (isCoachingAccount=false).
    //
    // The workspace pick follows the ONE deterministic home rule
    // (lib/team/workspace.ts): brand wins over community for multi-org
    // coaches, and memberships with a missing orgType claim pick nothing
    // (never `teamMemberships[0]` — Bugbot: row order is arbitrary). The
    // claims are fresh: this very sign-in just re-read them from the DB.
    const sessionUser = session?.user as
      | {
          isCoachingAccount?: boolean;
          teamMemberships?: { orgType?: string }[];
        }
      | undefined;
    const homeKind = resolveHomeWorkspace(sessionUser?.teamMemberships ?? []);
    const coachHome =
      sessionUser?.isCoachingAccount && homeKind
        ? workspaceDashboard(homeKind)
        : null;

    // Keep the button disabled (isLoading stays true) through the redirect so a
    // fast double-tap can't fire a SECOND login before navigation completes
    // (Codex). The component unmounts on navigation, so the spinner never sticks.
    router.push(coachHome && !rawCallback ? coachHome : callbackUrl);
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
    <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
      <div className="w-full max-w-sm relative z-10">
        <div className="text-center mb-8">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo-black.webp"
            alt="RippleUGC"
            className="h-8 mx-auto mb-6 dark:hidden"
          />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo-white.webp"
            alt="RippleUGC"
            className="h-8 mx-auto mb-6 hidden dark:block"
          />
        </div>
        <GlassCard className="p-8">
          {twoFactor ? (
            <>
              <div className="text-center mb-6">
                <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-blue-500/10 border border-blue-500/20 mb-4">
                  <ShieldCheck size={24} className="text-blue-400" />
                </div>
                <h1 className="text-2xl font-bold text-themed tracking-tight">
                  Enter your code
                </h1>
                <p className="text-themed-muted mt-1 text-sm">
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

              <form onSubmit={handleVerifyCode} className="space-y-5">
                {error && (
                  <motion.div
                    initial={{ opacity: 0, y: -10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="p-3 bg-red-500/10 border border-red-500/20 rounded-xl flex items-center gap-2 text-red-400 text-sm"
                  >
                    <AlertCircle size={16} />
                    <p>{error}</p>
                  </motion.div>
                )}

                <Input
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
                  className="w-full"
                  isLoading={isLoading}
                  disabled={code.length !== 6}
                >
                  Verify and sign in
                </Button>
              </form>

              <button
                type="button"
                onClick={() => {
                  setTwoFactor(false);
                  setCode("");
                  setError("");
                }}
                className="mt-4 w-full text-center text-xs text-themed-dim hover:text-themed-muted transition-colors"
              >
                Use a different account
              </button>
            </>
          ) : (
            <>
          <div className="text-center mb-6">
            <h1 className="text-2xl font-bold text-themed tracking-tight">
              Welcome back
            </h1>
            <p className="text-themed-muted mt-1 text-sm">
              Sign in to your account
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5">
            {error && (
              <motion.div
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                className="p-3 bg-red-500/10 border border-red-500/20 rounded-xl flex items-center gap-2 text-red-400 text-sm"
              >
                <AlertCircle size={16} />
                <p>{error}</p>
              </motion.div>
            )}

            <div className="space-y-4">
              <Input
                type="email"
                placeholder="Email address"
                aria-label="Email address"
                icon={Mail}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              <Input
                type="password"
                placeholder="Password"
                aria-label="Password"
                icon={Lock}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>

            <div className="flex justify-end">
              <Link
                href="/forgot-password"
                className="text-xs text-themed-dim hover:text-themed-muted transition-colors"
              >
                Forgot password?
              </Link>
            </div>

            <Button
              type="submit"
              variant="primary"
              className="w-full"
              isLoading={isLoading}
            >
              Sign In
            </Button>
          </form>

          <div className="relative my-6">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-themed" />
            </div>
            <div className="relative flex justify-center text-xs">
              <span className="bg-[var(--surface)] px-3 text-themed-dim">or</span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={isGoogleLoading}
            className="w-full flex items-center justify-center gap-3 px-4 py-2.5 rounded-xl border border-themed bg-white dark:bg-white/5 hover:bg-black/5 dark:hover:bg-white/10 text-themed font-medium text-sm transition-all disabled:opacity-50"
          >
            <svg className="w-5 h-5" viewBox="0 0 24 24">
              <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/>
              <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
              <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
              <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
            </svg>
            {isGoogleLoading ? "Connecting..." : "Continue with Google"}
          </button>

          <div className="mt-6 text-center text-sm text-themed-muted">
            Don&apos;t have an account?{" "}
            <Link
              href="/register"
              className="text-blue-400 hover:text-blue-300 font-medium transition-colors"
            >
              Create one
            </Link>
          </div>

          <div className="mt-3 text-center text-xs text-themed-dim">
            <Link href="/login/brand" className="hover:text-themed-muted transition-colors">
              Looking for Brand login?
            </Link>
          </div>
            </>
          )}
        </GlassCard>
      </div>
    </div>
  );
}
