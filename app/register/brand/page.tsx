"use client";

import { useState } from "react";
import Link from "next/link";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import {
  Mail,
  User,
  AlertCircle,
  Building2,
  MessageSquare,
  CheckCircle2,
} from "lucide-react";
import { motion } from "framer-motion";

export default function BrandRegisterPage() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setStatus("sending");

    try {
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, company, message }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(data.error ?? "Failed to send message");
      }

      setStatus("sent");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Something went wrong";
      setError(msg);
      setStatus("error");
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 relative overflow-hidden bg-gray-50 dark:bg-[var(--background)]">
      <div className="absolute top-1/4 right-1/4 w-96 h-96 bg-blue-600/40 rounded-full filter blur-[100px] animate-blob" />
      <div className="absolute bottom-1/3 left-1/4 w-96 h-96 bg-cyan-600/40 rounded-full filter blur-[100px] animate-blob animation-delay-2000" />
      <div className="absolute top-1/2 left-1/2 w-96 h-96 bg-indigo-600/30 rounded-full filter blur-[100px] animate-blob animation-delay-4000" />

      <div className="w-full max-w-md relative z-10">
        <div className="text-center mb-8">
          <h1 className="text-4xl font-extrabold text-themed tracking-tight">
            {status === "sent" ? "Message Sent!" : "Talk to Sales"}
          </h1>
        </div>

        {status === "sent" ? (
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
          >
            <GlassCard glowColor="secondary" className="p-8">
              <div className="text-center">
                <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 mb-6">
                  <CheckCircle2 size={32} className="text-emerald-400" />
                </div>
                <p className="text-themed-muted text-sm mb-6">
                  Thanks for reaching out! We&apos;ll get back to you shortly to set up your brand account.
                </p>
                <div className="flex flex-col gap-3">
                  <Link href="/">
                    <Button variant="primary" className="w-full bg-gradient-to-r from-blue-600 to-cyan-600">
                      Back to Home
                    </Button>
                  </Link>
                  <Link href="/login/brand" className="text-sm text-blue-400 hover:text-blue-300 transition-colors">
                    Already have an account? Sign in
                  </Link>
                </div>
              </div>
            </GlassCard>
          </motion.div>
        ) : (
          <motion.div
            initial={{ opacity: 0, x: -20 }}
            animate={{ opacity: 1, x: 0 }}
          >
            <GlassCard glowColor="secondary" className="p-8">
              <div className="text-center mb-8">
                <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-blue-500/10 border border-blue-500/20 mb-4">
                  <Building2 size={28} className="text-blue-400" />
                </div>
                <p className="text-themed-muted text-sm">
                  Brand accounts are set up by our team. Tell us about your needs and we&apos;ll get you started.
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
                    type="text"
                    placeholder="Your Name"
                    icon={User}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                  />
                  <Input
                    type="email"
                    placeholder="Work Email"
                    icon={Mail}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                  />
                  <Input
                    type="text"
                    placeholder="Company Name"
                    icon={Building2}
                    value={company}
                    onChange={(e) => setCompany(e.target.value)}
                  />
                  <div>
                    <div className="relative">
                      <MessageSquare className="absolute left-3 top-3 h-4 w-4 text-themed-dim" />
                      <textarea
                        placeholder="Tell us about your needs..."
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        required
                        rows={3}
                        className="w-full pl-10 pr-4 py-3 rounded-xl bg-black/5 dark:bg-white/5 border border-themed text-themed placeholder:text-themed-dim focus:outline-none focus:border-white/30 focus:ring-1 focus:ring-white/30 text-sm resize-none"
                      />
                    </div>
                  </div>
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  className="w-full mt-6 bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500"
                  isLoading={status === "sending"}
                >
                  Send Message
                </Button>
              </form>

              <div className="mt-6 text-center text-sm text-themed-muted">
                Already have an account?{" "}
                <Link
                  href="/login/brand"
                  className="text-blue-400 hover:text-blue-300 font-medium transition-colors"
                >
                  Sign in
                </Link>
              </div>

              <div className="mt-3 text-center text-xs text-themed-dim">
                <Link href="/register" className="hover:text-themed-muted transition-colors">
                  Looking to sign up as a Creator?
                </Link>
              </div>
            </GlassCard>
          </motion.div>
        )}
      </div>
    </div>
  );
}
