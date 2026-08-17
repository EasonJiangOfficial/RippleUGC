"use client";

import { useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Mail, Lock, AlertCircle, ShieldCheck } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

type Step = "email" | "code" | "password";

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
    <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--background)]">
      <div className="w-full max-w-md">

        <AnimatePresence mode="wait">
          {step === "email" && (
            <motion.div key="email" initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.25 }}>
              <GlassCard glowColor="none" className="p-8">
                <div className="text-center mb-8">
                  <h1 className="text-2xl font-bold text-themed">Forgot Password</h1>
                  <p className="text-themed-muted text-sm mt-2">
                    Enter your email and we&apos;ll send you a reset code.
                  </p>
                </div>

                <form onSubmit={handleSendCode} className="space-y-5">
                  {error && (
                    <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }}
                      className="p-3 bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] rounded-xl flex items-center gap-2 text-[var(--color-danger)] text-sm">
                      <AlertCircle size={16} /><p>{error}</p>
                    </motion.div>
                  )}
                  <Input type="email" placeholder="Email address" icon={Mail} value={email} onChange={(e) => setEmail(e.target.value)} required />
                  <Button type="submit" variant="primary" className="w-full mt-2" isLoading={isLoading}>
                    Send Reset Code
                  </Button>
                </form>

                <div className="mt-6 text-center text-sm text-themed-muted">
                  <Link href="/login" className="text-[var(--link)] hover:text-[var(--loud-link)] font-medium transition-colors">
                    Back to login
                  </Link>
                </div>
              </GlassCard>
            </motion.div>
          )}

          {step === "code" && (
            <motion.div key="code" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 20 }} transition={{ duration: 0.25 }}>
              <GlassCard glowColor="none" className="p-8">
                <div className="text-center mb-8">
                  <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-[color-mix(in_srgb,var(--link)_10%,transparent)] border border-[color-mix(in_srgb,var(--link)_20%,transparent)] mb-4">
                    <ShieldCheck size={28} className="text-[var(--link)]" />
                  </div>
                  <h1 className="text-2xl font-bold text-themed mb-2">Check Your Email</h1>
                  <p className="text-themed-muted text-sm">
                    We sent a 6-digit code to{" "}
                    <span className="text-themed font-medium">{email}</span>
                  </p>
                </div>

                <form onSubmit={handleVerifyCode} className="space-y-5">
                  {error && (
                    <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }}
                      className="p-3 bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] rounded-xl flex items-center gap-2 text-[var(--color-danger)] text-sm">
                      <AlertCircle size={16} /><p>{error}</p>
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
                    className="w-full text-center text-3xl font-bold tracking-[0.5em] h-16 rounded-xl bg-black/5 dark:bg-black/5 dark:bg-white/5 border border-themed text-themed placeholder:text-themed-dim focus:outline-none focus:border-white/30 focus:ring-1 focus:ring-white/30"
                  />
                  <Button type="submit" variant="primary" className="w-full" isLoading={isLoading}>
                    Continue
                  </Button>
                </form>

                <div className="mt-6 text-center text-sm text-themed-dim">
                  Didn&apos;t get it?{" "}
                  <button type="button" onClick={() => setStep("email")} className="text-[var(--link)] hover:text-[var(--loud-link)] font-medium transition-colors">
                    Go back
                  </button>
                </div>
              </GlassCard>
            </motion.div>
          )}

          {step === "password" && (
            <motion.div key="password" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 20 }} transition={{ duration: 0.25 }}>
              <GlassCard glowColor="none" className="p-8">
                <div className="text-center mb-8">
                  <h1 className="text-2xl font-bold text-themed">New Password</h1>
                  <p className="text-themed-muted text-sm mt-2">
                    Choose a new password for your account.
                  </p>
                </div>

                <form onSubmit={handleResetPassword} className="space-y-5">
                  {error && (
                    <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }}
                      className="p-3 bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] rounded-xl flex items-center gap-2 text-[var(--color-danger)] text-sm">
                      <AlertCircle size={16} /><p>{error}</p>
                    </motion.div>
                  )}
                  <Input type="password" placeholder="New password (min 8 characters)" icon={Lock} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required />
                  <Button type="submit" variant="primary" className="w-full mt-2" isLoading={isLoading}>
                    Reset Password & Sign In
                  </Button>
                </form>
              </GlassCard>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
