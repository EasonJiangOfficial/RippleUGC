"use client";

import { useState } from "react";
import Link from "next/link";
import { AuthShell } from "@/components/auth/AuthShell";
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
import { motion, AnimatePresence } from "framer-motion";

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
    <AuthShell>
      <AnimatePresence mode="wait">
        {status === "sent" ? (
          <motion.div
            key="sent"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{ duration: 0.25 }}
          >
            <div className="text-center mb-4">
              <div className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 mb-3">
                <CheckCircle2 size={20} className="text-emerald-400" />
              </div>
              <h1 className="text-xl font-bold text-themed tracking-tight">
                Message Sent!
              </h1>
              <p className="text-themed-muted mt-1 text-sm">
                Thanks for reaching out! We&apos;ll get back to you shortly to set up your brand account.
              </p>
            </div>

            <div className="space-y-3">
              <Link href="/">
                <Button variant="primary" className="w-full h-10 text-sm">
                  Back to Home
                </Button>
              </Link>
              <div className="text-center text-sm text-themed-muted">
                <Link href="/login/brand" className="text-blue-400 hover:text-blue-300 font-medium transition-colors">
                  Already have an account? Sign in
                </Link>
              </div>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="form"
            initial={{ opacity: 0, x: -20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            transition={{ duration: 0.25 }}
          >
            <div className="text-center mb-4">
              <div className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-blue-500/10 border border-blue-500/20 mb-3">
                <Building2 size={20} className="text-blue-400" />
              </div>
              <h1 className="text-xl font-bold text-themed tracking-tight">
                Talk to Sales
              </h1>
              <p className="text-themed-muted mt-1 text-sm">
                Brand accounts are set up by our team. Tell us about your needs and we&apos;ll get you started.
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3">
              {error && (
                <motion.div
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="p-2.5 bg-red-500/10 border border-red-500/20 rounded-xl flex items-center gap-2 text-red-400 text-sm"
                >
                  <AlertCircle size={16} />
                  <p>{error}</p>
                </motion.div>
              )}

              <div className="space-y-2.5">
                <Input
                  className="h-10 pl-10"
                  type="text"
                  placeholder="Your Name"
                  icon={User}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
                <Input
                  className="h-10 pl-10"
                  type="email"
                  placeholder="Work Email"
                  icon={Mail}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
                <Input
                  className="h-10 pl-10"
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
                      className="w-full pl-10 pr-4 py-2.5 rounded-lg bg-black/5 dark:bg-white/5 border border-themed text-themed placeholder:text-themed-dim focus:outline-none focus:border-white/30 focus:ring-1 focus:ring-white/30 text-sm resize-none"
                    />
                  </div>
                </div>
              </div>

              <Button
                type="submit"
                variant="primary"
                className="w-full h-10 text-sm"
                isLoading={status === "sending"}
              >
                Send Message
              </Button>
            </form>

            <div className="mt-4 text-center text-sm text-themed-muted">
              Already have an account?{" "}
              <Link
                href="/login/brand"
                className="text-blue-400 hover:text-blue-300 font-medium transition-colors"
              >
                Sign in
              </Link>
            </div>

            <div className="mt-2 text-center text-xs text-themed-dim">
              <Link href="/register" className="hover:text-themed-muted transition-colors">
                Looking to sign up as a Creator?
              </Link>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </AuthShell>
  );
}
