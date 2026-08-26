"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AUTH_LINK,
  AUTH_LINK_MUTED,
  AuthCard,
  AuthHeading,
  AuthNotice,
  AuthShell,
} from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Building2, CheckCircle2 } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

/**
 * Talk to Sales (brand account request) — same AuthCard aesthetic as the
 * login/register forms: heading + icon above the card, labeled fields, footer
 * strip. Submission behavior (POST /api/contact, sent/error states) is
 * unchanged; the RIPPLE x LINEAR pass moved every colour onto a token.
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
            transition={{ duration: 0.2 }}
          >
            <AuthHeading icon={CheckCircle2} tone="success" title="Message sent">
              Thanks for reaching out. We&apos;ll get back to you shortly to set
              up your brand account.
            </AuthHeading>

            <AuthCard
              footer={
                <>
                  Already have an account?{" "}
                  <Link href="/login/brand" className={AUTH_LINK}>
                    Sign in
                  </Link>
                </>
              }
            >
              <Link href="/">
                <Button variant="primary" className="h-11 w-full text-body">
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
            transition={{ duration: 0.2 }}
          >
            <AuthHeading icon={Building2} title="Talk to Sales">
              Brand accounts are set up by our team. Tell us about your needs
              and we&apos;ll get you started.
            </AuthHeading>

            <AuthCard
              footer={
                <>
                  Already have an account?{" "}
                  <Link href="/login/brand" className={AUTH_LINK}>
                    Sign in
                  </Link>
                </>
              }
            >
              <form onSubmit={handleSubmit} className="space-y-4">
                {error && <AuthNotice>{error}</AuthNotice>}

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
                    className="mb-1.5 block text-left text-sm font-medium text-[var(--text-primary)]"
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
                    className="glass-input w-full resize-none px-4 py-2.5 text-body"
                  />
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  className="h-11 w-full text-body"
                  isLoading={status === "sending"}
                >
                  Send Message
                </Button>
              </form>
            </AuthCard>

            <div className="mt-4 text-[13px]">
              <Link href="/register" className={AUTH_LINK_MUTED}>
                Looking to sign up as a Creator?
              </Link>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </AuthShell>
  );
}
