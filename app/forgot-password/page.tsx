"use client";

import { useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  AuthShell,
  AuthCard,
  AuthError,
  AuthHeading,
  CodeInput,
  AUTH_LINK_CLASS,
} from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { motion, AnimatePresence } from "framer-motion";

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
            transition={{ duration: 0.2 }}
          >
            <AuthHeading
              eyebrow="Password reset"
              title="Forgot password"
              description="Enter your email and we'll send you a reset code."
            />

            <AuthCard
              footer={
                <Link href="/login" className={AUTH_LINK_CLASS}>
                  Back to login
                </Link>
              }
            >
              <form onSubmit={handleSendCode} className="space-y-4">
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

                <Button
                  type="submit"
                  variant="primary"
                  className="h-11 w-full text-body"
                  isLoading={isLoading}
                >
                  Send Reset Code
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
            transition={{ duration: 0.2 }}
          >
            <AuthHeading
              eyebrow="Check your email"
              title="Enter your code"
              description={
                <>
                  We sent a 6-digit code to{" "}
                  <span className="font-mono text-body-sm text-themed">{email}</span>
                </>
              }
            />

            <AuthCard>
              <form onSubmit={handleVerifyCode} className="space-y-4">
                {error && <AuthError>{error}</AuthError>}

                <CodeInput label="6-digit code" value={code} onChange={setCode} />

                <Button
                  type="submit"
                  variant="primary"
                  className="h-11 w-full text-body"
                  isLoading={isLoading}
                >
                  Continue
                </Button>
              </form>
            </AuthCard>

            <button
              type="button"
              onClick={() => setStep("email")}
              className="mt-6 w-full text-center font-mono text-micro uppercase text-themed-dim transition-colors hover:text-themed"
            >
              Didn&apos;t get it? Go back
            </button>
          </motion.div>
        )}

        {step === "password" && (
          <motion.div
            key="password"
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 20 }}
            transition={{ duration: 0.2 }}
          >
            <AuthHeading
              eyebrow="Almost done"
              title="New password"
              description="Choose a new password for your account."
            />

            <AuthCard>
              <form onSubmit={handleResetPassword} className="space-y-4">
                {error && <AuthError>{error}</AuthError>}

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
                  className="h-11 w-full text-body"
                  isLoading={isLoading}
                >
                  Reset Password &amp; Sign In
                </Button>
              </form>
            </AuthCard>
          </motion.div>
        )}
      </AnimatePresence>
    </AuthShell>
  );
}
