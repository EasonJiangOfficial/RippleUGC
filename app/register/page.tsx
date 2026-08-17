"use client";

import { useEffect, useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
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
import { motion, AnimatePresence } from "framer-motion";
import { stashPendingInviteToken } from "@/lib/invites/pending-invite-storage";
import { safeInternalPath } from "@/lib/safe-redirect";

/**
 * Auth-card redesign: heading above a white AuthCard on the near-white
 * (#F9FAFB) panel — Google first, "or continue with", labeled fields, footer
 * strip. ALL auth behavior below (register POST, email verification step,
 * resend cooldown, auto sign-in after verify, callbackUrl handling, error +
 * loading states, links) is unchanged from the previous layout.
 */
export default function RegisterPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  // Capture ?inviteToken=... so PendingInviteResolver auto-accepts it once the
  // new account is authenticated (works for email + Google signup alike).
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const inviteToken = new URLSearchParams(window.location.search).get(
        "inviteToken",
      );
      if (inviteToken) stashPendingInviteToken(inviteToken);
    } catch {
      // noop
    }
  }, []);
  // Public sign-up is creator-only — brand & community accounts are provisioned
  // by the team (admin panel), never self-created.
  const [role] = useState<"CREATOR" | "BRAND">("CREATOR");
  const [error, setError] = useState("");
  const [emailTaken, setEmailTaken] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);

  // Verification step
  const [step, setStep] = useState<"register" | "verify">("register");
  const [code, setCode] = useState("");

  // Resend-code state. The cooldown is purely client-side UX (the API has its
  // own hard rate limit); the notice is deliberately neutral — the resend API
  // returns the same generic 200 for every outcome (anti-enumeration), so the
  // UI must not pretend to know more than the server tells it.
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendNotice, setResendNotice] = useState("");
  const [isResending, setIsResending] = useState(false);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => setResendCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");
    setEmailTaken(false);

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      setError("Please enter a valid email address (e.g. name@example.com)");
      setIsLoading(false);
      return;
    }

    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, password, role }),
      });

      const data = await res.json();
      if (res.status === 409) { setEmailTaken(true); return; }
      if (!res.ok) throw new Error(data.error || "Registration failed");

      setStep("verify");
    } catch (err: any) {
      setError(err.message || "An unexpected error occurred");
    } finally {
      setIsLoading(false);
    }
  };

  const handleResend = async () => {
    if (resendCooldown > 0 || isResending) return;
    setIsResending(true);
    // Honest outcomes (Bugbot: a 429/500 used to show the success notice and
    // arm the cooldown, leaving users waiting on a code that was never sent):
    //  - 2xx  → neutral success notice + 60s cooldown.
    //  - 429  → "wait" notice + cooldown matching the server's retry window
    //           (the server IS enforcing a wait; let the UI mirror it).
    //  - other failures (5xx / network) → failure notice, NO cooldown so the
    //    user can retry immediately.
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
        setResendNotice(
          "Couldn't send a code right now. Please try again.",
        );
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

      // Email ownership was just proven by the verify-email code above. The
      // verify-email API ALREADY established this device's trust + 2fa-passed
      // state server-side (see lib/auth/establish-device.ts) and set the
      // rc_device cookie on its response, so the credential 2FA gate admits the
      // auto sign-in below WITHOUT a redundant emailed code. Nothing to do on
      // the client — there is no public password-only trust endpoint to call.

      // Auto sign-in after verification
      const result = await signIn("credentials", {
        redirect: false,
        email,
        password,
      });

      if (result?.error) throw new Error("Sign in failed after verification");

      // Honor an internal ?callbackUrl=... (e.g. returning to an /invite/[code]
      // landing page) for creators; brands always head to brand onboarding.
      const cb =
        typeof window !== "undefined"
          ? new URLSearchParams(window.location.search).get("callbackUrl")
          : null;
      // Open-redirect guarded by safeInternalPath (same-origin in-app path only).
      const safeCb = safeInternalPath(cb, "");
      router.push(safeCb || "/dashboard");
    } catch (err: any) {
      setError(err.message || "An unexpected error occurred");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthShell>
      <AnimatePresence mode="wait">
        {step === "register" ? (
          <motion.div
            key="register"
            initial={{ opacity: 0, x: -20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            transition={{ duration: 0.25 }}
          >
            <div className="mb-5 text-center">
              <h1 className="text-2xl font-bold tracking-tight text-themed">
                Create your account
              </h1>
              <p className="mt-1.5 text-sm text-themed-muted">
                Start automating your social drops today
              </p>
            </div>

            <AuthCard
              footer={
                <>
                  Already have an account?{" "}
                  <Link
                    href="/login"
                    className="font-medium text-[var(--link)] transition-colors hover:text-[var(--link)]"
                  >
                    Sign in
                  </Link>
                </>
              }
            >
              <GoogleAuthButton
                onClick={async () => {
                  setIsGoogleLoading(true);
                  try {
                    await signIn("google", { callbackUrl: "/dashboard" });
                  } catch {
                    setError("Failed to start Google sign-up");
                    setIsGoogleLoading(false);
                  }
                }}
                loading={isGoogleLoading}
                label="Sign up with Google"
              />

              <AuthDivider />

              <form onSubmit={handleRegister} className="space-y-4">
                {emailTaken && (
                  <motion.div
                    initial={{ opacity: 0, y: -10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="flex items-center gap-2 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_20%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] p-2.5 text-sm text-[var(--color-warning)]"
                    data-testid="existing-email-bridge"
                  >
                    <AlertCircle size={16} />
                    {/*
                      Anti-enumeration (feature #60): DELIBERATELY uniform,
                      non-confirmatory copy. It must NOT confirm the account
                      exists, NOR reveal its role (brand / community / staff /
                      admin) NOR whether a creator account is already enabled —
                      an unauthenticated observer learns nothing here beyond what
                      the register route's (directive-frozen) 409 already implies.
                      The bridge routes through the NORMAL login machinery with a
                      FIXED internal callbackUrl (the enable step) — never the
                      email, never credentials, never a role-specific login URL
                      (which would leak the role). After the user AUTHENTICATES
                      (proving they own the account — the binding security rail),
                      /enable-creator turns the creator side on.
                    */}
                    <p>
                      This email may already have an account.{" "}
                      <Link
                        href="/login?callbackUrl=%2Fenable-creator"
                        className="font-medium underline transition-colors hover:text-[var(--color-warning)]"
                      >
                        Sign in to continue
                      </Link>
                    </p>
                  </motion.div>
                )}
                {error && !emailTaken && (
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
                  label="Full Name"
                  className="h-11"
                  type="text"
                  placeholder="Your name"
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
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
                <Input
                  label="Password"
                  className="h-11"
                  type="password"
                  revealable
                  placeholder="••••••••"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />

                <Button
                  type="submit"
                  variant="primary"
                  className="h-11 w-full text-sm"
                  isLoading={isLoading}
                >
                  Continue
                </Button>
              </form>
            </AuthCard>

            <div className="mt-4 text-center text-xs text-themed-dim">
              <Link href="/register/brand" className="transition-colors hover:text-themed-muted">
                Want a managed brand account? Talk to sales
              </Link>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="verify"
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 20 }}
            transition={{ duration: 0.25 }}
          >
            <div className="mb-5 text-center">
              <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[color-mix(in_srgb,var(--link)_20%,transparent)] bg-[color-mix(in_srgb,var(--link)_10%,transparent)]">
                <ShieldCheck size={20} className="text-[var(--link)]" />
              </div>
              <h1 className="mb-1 text-2xl font-bold tracking-tight text-themed">
                Verify Email
              </h1>
              <p className="text-sm text-themed-muted">
                We sent a 6-digit code to{" "}
                <span className="font-medium text-themed">{email}</span>
              </p>
            </div>

            <AuthCard>
              <form onSubmit={handleVerify} className="space-y-3">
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

                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="000000"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  required
                  className="h-12 w-full rounded-lg border border-themed bg-black/5 text-center text-xl font-bold tracking-[0.25em] text-themed placeholder:text-themed-dim focus:border-white/30 focus:outline-none focus:ring-1 focus:ring-white/30 dark:bg-black/5 dark:bg-white/5 sm:text-2xl sm:tracking-[0.4em]"
                />

                <Button
                  type="submit"
                  variant="primary"
                  className="h-11 w-full text-sm"
                  isLoading={isLoading}
                >
                  Verify & Sign In
                </Button>
              </form>

              <div className="mt-4 space-y-1.5 text-center text-sm text-themed-dim">
                {resendNotice && (
                  <p className="text-themed-muted">{resendNotice}</p>
                )}
                <p>
                  Didn&apos;t get it?{" "}
                  <button
                    type="button"
                    onClick={handleResend}
                    disabled={resendCooldown > 0 || isResending}
                    className="font-medium text-[var(--link)] transition-colors hover:text-[var(--link)] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:text-[var(--link)]"
                  >
                    {resendCooldown > 0
                      ? `Resend code (${resendCooldown}s)`
                      : "Resend code"}
                  </button>
                  {" · "}
                  <button
                    type="button"
                    onClick={() => setStep("register")}
                    className="font-medium text-[var(--link)] transition-colors hover:text-[var(--link)]"
                  >
                    Go back
                  </button>
                </p>
              </div>
            </AuthCard>
          </motion.div>
        )}
      </AnimatePresence>
    </AuthShell>
  );
}
