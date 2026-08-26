"use client";

import { useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AUTH_LINK,
  AuthCard,
  AuthCodeInput,
  AuthHeading,
  AuthNotice,
  AuthShell,
} from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ShieldCheck } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

/**
 * RIPPLE x LINEAR redesign — password recovery.
 *
 * This page was the odd one out of the seven auth surfaces: it did NOT use
 * AuthShell. It rendered a centred `GlassCard` on a bare `--background`, so
 * arriving here from the "Forgot password?" link on /login dropped the split
 * layout, the mark and the ripple panel, and the page read as a different
 * product. It now uses the same shell, heading, card, notice and code field
 * as every other auth step.
 *
 * Two other things this fixes, which were real defects rather than taste:
 *  - The 6-digit field's focus state was `focus:border-white/30
 *    focus:ring-white/30` — a white ring on a white card, i.e. no visible
 *    focus indicator at all in the light theme.
 *  - The email and password fields had a placeholder and NO label, so their
 *    accessible name vanished the moment a value was typed. Both now carry a
 *    real <label> (app/forgot-password/__tests__/page.test.tsx queries them by
 *    label instead of by placeholder as a result).
 *
 * Every step's behaviour (POST /api/auth/forgot-password, the local
 * 6-digit gate, POST /api/auth/reset-password, the auto sign-in that follows)
 * is untouched.
 */

type Step = "email" | "code" | "password";

/**
 * Password reset. Now on the same AuthShell/AuthCard chrome as the other four
 * auth entries — it was the one entry still drawing a bare GlassCard centred on
 * the page, which is why it read as a different product. The three-step flow
 * (send code → enter code → set password → auto sign-in) is unchanged.
 */
export default function ForgotPasswordPage() {
  const router = useRouter();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);

  const handleSendCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to send code");
      }
      setStep("code");
    } catch (err: any) {
      setError(err.message || "An unexpected error occurred");
    } finally {
      setIsLoading(false);
    }
  };

  const handleVerifyCode = (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (code.length === 6) setStep("password");
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, code, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Reset failed");

      // The reset code just proved ownership of this email. The reset-password
      // API ALREADY established this device's trust + 2fa-passed state
      // server-side (see lib/auth/establish-device.ts) and set the rc_device
      // cookie on its response, so the credential 2FA gate admits the auto
      // sign-in below WITHOUT a redundant emailed code. Nothing to do on the
      // client — there is no public password-only trust endpoint to call.

      // Auto sign-in after reset
      const result = await signIn("credentials", {
        redirect: false,
        email,
        password: newPassword,
      });
      if (result?.error) throw new Error("Sign in failed after reset");
      router.push("/dashboard");
    } catch (err: any) {
      setError(err.message || "An unexpected error occurred");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthShell>
      <AnimatePresence mode="wait">
        {step === "email" && (
          <motion.div
            key="email"
            initial={{ opacity: 0, x: -20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            transition={{ duration: 0.25 }}
          >
            <AuthHeading title="Forgot password">
              Enter your email and we&apos;ll send you a reset code.
            </AuthHeading>

            <AuthCard
              footer={
                <>
                  Remembered it?{" "}
                  <Link href="/login" className={AUTH_LINK}>
                    Back to login
                  </Link>
                </>
              }
            >
              <form onSubmit={handleSendCode} className="space-y-4">
                {error && <AuthNotice>{error}</AuthNotice>}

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

                <Button
                  type="submit"
                  variant="primary"
                  className="h-11 w-full text-sm"
                  isLoading={isLoading}
                >
                  Send reset code
                </Button>
              </form>
            </AuthCard>
          </motion.div>
        )}

        {step === "code" && (
          <motion.div
            key="code"
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 20 }}
            transition={{ duration: 0.25 }}
          >
            <AuthHeading icon={ShieldCheck} title="Check your email">
              We sent a 6-digit code to{" "}
              <span className="font-medium text-[var(--text-primary)]">
                {email}
              </span>
            </AuthHeading>

            <AuthCard>
              <form onSubmit={handleVerifyCode} className="space-y-4">
                {error && <AuthNotice>{error}</AuthNotice>}

                <AuthCodeInput
                  aria-label="6-digit code"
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
                >
                  Continue
                </Button>
              </form>

              <p className="mt-4 text-[13px] leading-[1.45] text-[var(--text-muted)]">
                Didn&apos;t get it?{" "}
                <button
                  type="button"
                  onClick={() => setStep("email")}
                  className={AUTH_LINK}
                >
                  Go back
                </button>
              </p>
            </AuthCard>
          </motion.div>
        )}

        {step === "password" && (
          <motion.div
            key="password"
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 20 }}
            transition={{ duration: 0.25 }}
          >
            <AuthHeading title="New password">
              Choose a new password for your account.
            </AuthHeading>

            <AuthCard>
              <form onSubmit={handleResetPassword} className="space-y-4">
                {error && <AuthNotice>{error}</AuthNotice>}

                <Input
                  label="New password"
                  className="h-11"
                  type="password"
                  revealable
                  placeholder="At least 8 characters"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                />

                <Button
                  type="submit"
                  variant="primary"
                  className="h-11 w-full text-sm"
                  isLoading={isLoading}
                >
                  Reset password &amp; sign in
                </Button>
              </form>
            </AuthCard>
          </motion.div>
        )}
      </AnimatePresence>
    </AuthShell>
  );
}
