"use client";

import { useState } from "react";
import Link from "next/link";
import { AuthShell, AuthCard } from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { AlertCircle, Building2, CheckCircle2 } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

/**
 * Talk to Sales (brand account request) — same AuthCard aesthetic as the
 * login/register forms: heading + icon above a white card, labeled fields,
 * footer strip. Submission behavior (POST /api/contact, sent/error states)
 * is unchanged.
 */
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
            <div className="mb-5 text-center">
              <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[color-mix(in_srgb,var(--color-success)_20%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)]">
                <CheckCircle2 size={20} className="text-[var(--color-success)]" />
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-themed">
                Message sent
              </h1>
              <p className="mt-1.5 text-sm text-themed-muted">
                Thanks for reaching out! We&apos;ll get back to you shortly to set
                up your brand account.
              </p>
            </div>

            <AuthCard
              footer={
                <>
                  Already have an account?{" "}
                  <Link
                    href="/login/brand"
                    className="font-medium text-[var(--link)] transition-colors hover:text-[var(--link)]"
                  >
                    Sign in
                  </Link>
                </>
              }
            >
              <Link href="/">
                <Button variant="primary" className="h-11 w-full text-sm">
                  Back to Home
                </Button>
              </Link>
            </AuthCard>
          </motion.div>
        ) : (
          <motion.div
            key="form"
            initial={{ opacity: 0, x: -20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            transition={{ duration: 0.25 }}
          >
            <div className="mb-5 text-center">
              <div className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[color-mix(in_srgb,var(--link)_20%,transparent)] bg-[color-mix(in_srgb,var(--link)_10%,transparent)]">
                <Building2 size={20} className="text-[var(--link)]" />
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-themed">
                Talk to Sales
              </h1>
              <p className="mt-1.5 text-sm text-themed-muted">
                Brand accounts are set up by our team. Tell us about your needs
                and we&apos;ll get you started.
              </p>
            </div>

            <AuthCard
              footer={
                <>
                  Already have an account?{" "}
                  <Link
                    href="/login/brand"
                    className="font-medium text-[var(--link)] transition-colors hover:text-[var(--link)]"
                  >
                    Sign in
                  </Link>
                </>
              }
            >
              <form onSubmit={handleSubmit} className="space-y-4">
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

                <Input
                  label="Your name"
                  className="h-11"
                  type="text"
                  placeholder="Jane Doe"
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
                <Input
                  label="Work email"
                  className="h-11"
                  type="email"
                  placeholder="you@company.com"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
                <Input
                  label="Company name"
                  className="h-11"
                  type="text"
                  placeholder="Acme Inc."
                  autoComplete="organization"
                  value={company}
                  onChange={(e) => setCompany(e.target.value)}
                />

                <div className="w-full">
                  <label
                    htmlFor="brand-message"
                    className="mb-1.5 block text-left text-sm font-medium text-themed"
                  >
                    Message
                  </label>
                  <textarea
                    id="brand-message"
                    placeholder="Tell us about your needs..."
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    required
                    rows={3}
                    className="glass-input w-full resize-none px-4 py-2.5 text-sm"
                  />
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  className="h-11 w-full text-sm"
                  isLoading={status === "sending"}
                >
                  Send Message
                </Button>
              </form>
            </AuthCard>

            <div className="mt-4 text-center text-xs text-themed-dim">
              <Link href="/register" className="transition-colors hover:text-themed-muted">
                Looking to sign up as a Creator?
              </Link>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </AuthShell>
  );
}
