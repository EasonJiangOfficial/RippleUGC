"use client";

import { useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Mail, Lock, User, AlertCircle, ShieldCheck, Video } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

export default function RegisterPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // BRAND FEATURE — hardcoded to CREATOR for now
  const role = "CREATOR";
  const [error, setError] = useState("");
  const [emailTaken, setEmailTaken] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  // Verification step
  const [step, setStep] = useState<"register" | "verify">("register");
  const [code, setCode] = useState("");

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

      // Auto sign-in after verification
      const result = await signIn("credentials", {
        redirect: false,
        email,
        password,
      });

      if (result?.error) throw new Error("Sign in failed after verification");

      router.push("/dashboard");
    } catch (err: any) {
      setError(err.message || "An unexpected error occurred");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 relative overflow-hidden bg-gray-50 dark:bg-[#09090b]">
      <div className="absolute top-1/4 right-1/4 w-96 h-96 bg-blue-700/40 rounded-full filter blur-[100px] animate-blob" />
      <div className="absolute bottom-1/3 left-1/4 w-96 h-96 bg-blue-500/40 rounded-full filter blur-[100px] animate-blob animation-delay-2000" />
      <div className="absolute top-1/2 left-1/2 w-96 h-96 bg-blue-600/30 rounded-full filter blur-[100px] animate-blob animation-delay-4000" />

      <div className="w-full max-w-md relative z-10">
        <div className="text-center mb-8">
          <h1 className="text-4xl font-extrabold text-themed tracking-tight">
            {step === "register" ? "Sign Up" : "Verify Email"}
          </h1>
        </div>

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
                  <p className="text-themed-muted text-sm">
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

                  {/* BRAND FEATURE — role selector commented out for now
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
                  */}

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

                <div className="mt-6 text-center text-sm text-themed-muted">
                  Already have an account?{" "}
                  <Link
                    href="/login"
                    className="text-blue-400 hover:text-blue-300 font-medium transition-colors"
                  >
                    Sign in
                  </Link>
                </div>

                {/* BRAND FEATURE — commented out for now
                <div className="mt-3 text-center text-xs text-themed-dim">
                  <Link href="/register/brand" className="hover:text-themed-muted transition-colors">
                    Looking to sign up as a Brand?
                  </Link>
                </div>
                */}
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
                    className="w-full text-center text-3xl font-bold tracking-[0.5em] h-16 rounded-xl bg-black/5 dark:bg-white/5 border border-themed text-themed placeholder:text-themed-dim focus:outline-none focus:border-white/30 focus:ring-1 focus:ring-white/30"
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

                <div className="mt-6 text-center text-sm text-themed-dim">
                  Didn&apos;t get it?{" "}
                  <button
                    type="button"
                    onClick={() => setStep("register")}
                    className="text-blue-400 hover:text-blue-300 font-medium transition-colors"
                  >
                    Go back
                  </button>
                </div>
              </GlassCard>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
