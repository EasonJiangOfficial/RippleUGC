"use client";

import { useState } from "react";
import { signIn, signOut } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Mail, Lock, AlertCircle, Building2, ShieldCheck } from "lucide-react";
import { motion } from "framer-motion";
import { startTwoFactor, verifyTwoFactorCode } from "@/lib/auth/client";

export default function BrandLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);

  // 2FA step state — shown when /2fa/start says a code was emailed.
  const [twoFactor, setTwoFactor] = useState(false);
  const [code, setCode] = useState("");
  const [emailHint, setEmailHint] = useState("");
  const [codeDelayed, setCodeDelayed] = useState(false);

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
    // on navigation so the spinner never sticks.
    router.push("/brand/dashboard");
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
    <div className="min-h-screen flex items-center justify-center p-4 relative overflow-hidden bg-gray-50 dark:bg-[var(--background)]">
      <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-blue-600/20 dark:bg-blue-600/40 rounded-full filter blur-[100px] animate-blob" />
      <div className="absolute top-1/3 right-1/4 w-96 h-96 bg-cyan-600/20 dark:bg-cyan-600/40 rounded-full filter blur-[100px] animate-blob animation-delay-2000" />
      <div className="absolute bottom-1/4 left-1/3 w-96 h-96 bg-indigo-600/15 dark:bg-indigo-600/30 rounded-full filter blur-[100px] animate-blob animation-delay-4000" />

      <div className="w-full max-w-md relative z-10">
        <div className="text-center mb-8">
          <h1 className="text-4xl font-extrabold text-gray-900 dark:text-white tracking-tight">Brand Login</h1>
        </div>
        <GlassCard glowColor="none" className="p-8">
          {twoFactor ? (
            <>
              <div className="text-center mb-8">
                <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-blue-500/10 border border-blue-500/20 mb-4">
                  <ShieldCheck size={28} className="text-blue-400" />
                </div>
                <h2 className="text-2xl font-bold text-black dark:text-white tracking-tight">
                  Enter your code
                </h2>
                <p className="text-themed-muted mt-2 text-sm">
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
                  className="w-full bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500"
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
          <div className="text-center mb-8">
            <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-blue-500/10 border border-blue-500/20 mb-4">
              <Building2 size={28} className="text-blue-400" />
            </div>
            <h2 className="text-2xl font-bold text-black dark:text-white tracking-tight">
              Welcome Back
            </h2>
            <p className="text-themed-muted mt-2 text-sm">
              Sign in to your brand dashboard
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
                icon={Mail}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              <Input
                type="password"
                placeholder="Password"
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
              className="w-full bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500"
              isLoading={isLoading}
            >
              Sign In
            </Button>
          </form>

          <div className="mt-6 text-center text-sm text-themed-muted">
            Don&apos;t have an account?{" "}
            <Link
              href="/register/brand"
              className="text-blue-400 hover:text-blue-300 font-medium transition-colors"
            >
              Talk to Sales
            </Link>
          </div>

          <div className="mt-3 text-center text-xs text-themed-dim">
            <Link href="/login" className="hover:text-themed-muted transition-colors">
              Looking for Creator login?
            </Link>
          </div>
            </>
          )}
        </GlassCard>
      </div>
    </div>
  );
}
