"use client";

import { useEffect, useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Mail, Lock, User, AlertCircle, ShieldCheck, Video, Building2 } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

export default function RegisterPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  // Capture ?inviteToken=... so we can auto-accept after onboarding completes
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const inviteToken = new URLSearchParams(window.location.search).get(
        "inviteToken",
      );
      if (inviteToken) {
        window.localStorage.setItem("pendingBrandInviteToken", inviteToken);
      }
    } catch {
      // noop
    }
  }, []);
  const [role, setRole] = useState<"CREATOR" | "BRAND">("CREATOR");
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
          "Too many requests — please wait a moment before trying again.",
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
      const safeCb =
        cb && cb.startsWith("/") && !cb.startsWith("//") ? cb : null;
      router.push(
        role === "BRAND" ? "/onboarding/brand" : safeCb ?? "/dashboard",
      );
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
          {step === "register" ? (
            <motion.div
              key="register"
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
              transition={{ duration: 0.25 }}
            >
              <GlassCard glowColor="none" className="p-8">
                <div className="text-center mb-8">
                  <h1 className="text-2xl font-bold text-themed">Sign Up</h1>
                  <p className="text-themed-muted text-sm mt-2">
                    Start automating your social drops today
                  </p>
                </div>

                <form onSubmit={handleRegister} className="space-y-5">
                  {emailTaken && (
                    <motion.div
                      initial={{ opacity: 0, y: -10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="p-3 bg-yellow-500/10 border border-yellow-500/20 rounded-xl flex items-center gap-2 text-yellow-400 text-sm"
                    >
                      <AlertCircle size={16} />
                      <p>
                        This email is already registered.{" "}
                        <Link href="/login" className="underline font-medium hover:text-yellow-300 transition-colors">
                          Sign in instead
                        </Link>
                      </p>
                    </motion.div>
                  )}
                  {error && !emailTaken && (
                    <motion.div
                      initial={{ opacity: 0, y: -10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="p-3 bg-red-500/10 border border-red-500/20 rounded-xl flex items-center gap-2 text-red-400 text-sm"
                    >
                      <AlertCircle size={16} />
                      <p>{error}</p>
                    </motion.div>
                  )}

                  <div className="grid grid-cols-2 gap-3 mb-2">
                    <button
                      type="button"
                      onClick={() => setRole("CREATOR")}
                      className={`flex flex-col items-center gap-2 p-4 rounded-xl border transition-all duration-200 ${
                        role === "CREATOR"
                          ? "border-blue-600 bg-blue-600/10 text-blue-600 dark:text-blue-300 shadow-[0_0_12px_rgba(37,99,235,0.15)]"
                          : "border-themed bg-black/5 dark:bg-white/5 text-themed-muted hover:border-blue-600/50"
                      }`}
                    >
                      <Video size={24} />
                      <span className="text-sm font-semibold">I&apos;m a Creator</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRole("BRAND")}
                      className={`flex flex-col items-center gap-2 p-4 rounded-xl border transition-all duration-200 ${
                        role === "BRAND"
                          ? "border-blue-500 bg-blue-500/10 text-blue-500 dark:text-blue-300 shadow-[0_0_12px_rgba(59,130,246,0.15)]"
                          : "border-themed bg-black/5 dark:bg-white/5 text-themed-muted hover:border-blue-500/50"
                      }`}
                    >
                      <Building2 size={24} />
                      <span className="text-sm font-semibold">I&apos;m a Brand</span>
                    </button>
                  </div>

                  <div className="space-y-4">
                    <Input
                      type="text"
                      placeholder="Full Name"
                      icon={User}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                    />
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

                  <Button
                    type="submit"
                    variant="primary"
                    className="w-full mt-6"
                    isLoading={isLoading}
                  >
                    Continue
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
                  onClick={async () => {
                    setIsGoogleLoading(true);
                    try {
                      await signIn("google", { callbackUrl: "/dashboard" });
                    } catch {
                      setError("Failed to start Google sign-up");
                      setIsGoogleLoading(false);
                    }
                  }}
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
                  Already have an account?{" "}
                  <Link
                    href="/login"
                    className="text-blue-400 hover:text-blue-300 font-medium transition-colors"
                  >
                    Sign in
                  </Link>
                </div>

                <div className="mt-3 text-center text-xs text-themed-dim">
                  <Link href="/register/brand" className="hover:text-themed-muted transition-colors">
                    Want a managed brand account? Talk to sales
                  </Link>
                </div>
              </GlassCard>
            </motion.div>
          ) : (
            <motion.div
              key="verify"
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 20 }}
              transition={{ duration: 0.25 }}
            >
              <GlassCard glowColor="none" className="p-8">
                <div className="text-center mb-8">
                  <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-blue-500/10 border border-blue-500/20 mb-4">
                    <ShieldCheck size={28} className="text-blue-400" />
                  </div>
                  <h1 className="text-2xl font-bold text-themed mb-2">Verify Email</h1>
                  <p className="text-themed-muted text-sm">
                    We sent a 6-digit code to{" "}
                    <span className="text-themed font-medium">{email}</span>
                  </p>
                </div>

                <form onSubmit={handleVerify} className="space-y-5">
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

                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="000000"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    required
                    className="w-full text-center text-2xl sm:text-3xl font-bold tracking-[0.3em] sm:tracking-[0.5em] h-16 rounded-xl bg-black/5 dark:bg-white/5 border border-themed text-themed placeholder:text-themed-dim focus:outline-none focus:border-white/30 focus:ring-1 focus:ring-white/30"
                  />

                  <Button
                    type="submit"
                    variant="primary"
                    className="w-full"
                    isLoading={isLoading}
                  >
                    Verify & Sign In
                  </Button>
                </form>

                <div className="mt-6 text-center text-sm text-themed-dim space-y-2">
                  {resendNotice && (
                    <p className="text-themed-muted">{resendNotice}</p>
                  )}
                  <p>
                    Didn&apos;t get it?{" "}
                    <button
                      type="button"
                      onClick={handleResend}
                      disabled={resendCooldown > 0 || isResending}
                      className="text-blue-400 hover:text-blue-300 font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:text-blue-400"
                    >
                      {resendCooldown > 0
                        ? `Resend code (${resendCooldown}s)`
                        : "Resend code"}
                    </button>
                    {" · "}
                    <button
                      type="button"
                      onClick={() => setStep("register")}
                      className="text-blue-400 hover:text-blue-300 font-medium transition-colors"
                    >
                      Go back
                    </button>
                  </p>
                </div>
              </GlassCard>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
