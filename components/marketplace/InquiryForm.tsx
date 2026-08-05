"use client";

/**
 * Public inquiry form on a creator's profile (/creators/[slug]). Posts to
 * POST /api/marketplace/creators/[slug]/inquiries. Provider-independent (renders
 * on the public surface) — plain styled controls, dark editorial palette.
 *
 * Includes the hidden `website` honeypot the API checks; humans never see it.
 * On success the form collapses into a thank-you so a sender can't accidentally
 * double-submit.
 */
import { useState } from "react";

type Status = "idle" | "sending" | "sent" | "error";

export function InquiryForm({
  slug,
  creatorName,
}: {
  slug: string;
  creatorName: string;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [brand, setBrand] = useState("");
  const [message, setMessage] = useState("");
  const [website, setWebsite] = useState(""); // honeypot
  const [status, setStatus] = useState<Status>("idle");
  const [errorMsg, setErrorMsg] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (status === "sending") return;
    setStatus("sending");
    setErrorMsg("");
    try {
      const res = await fetch(`/api/marketplace/creators/${slug}/inquiries`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fromName: name,
          fromEmail: email,
          fromBrand: brand.trim() || undefined,
          message,
          website, // honeypot — empty for humans
        }),
      });
      if (res.ok) {
        setStatus("sent");
        return;
      }
      if (res.status === 429) {
        setErrorMsg("You've sent a lot of messages recently — please try again later.");
      } else if (res.status === 404) {
        setErrorMsg("This creator isn't accepting inquiries right now.");
      } else {
        const json = await res.json().catch(() => null);
        setErrorMsg(json?.error ?? "Please check the form and try again.");
      }
      setStatus("error");
    } catch {
      setErrorMsg("Network error — please try again.");
      setStatus("error");
    }
  }

  if (status === "sent") {
    return (
      <div className="rounded-2xl border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] p-6 text-center">
        <p className="text-xl font-semibold text-themed">Message sent</p>
        <p className="mt-1 text-sm text-themed-muted">
          {creatorName.split(" ")[0]} will get back to you by email.
        </p>
      </div>
    );
  }

  const inputClass =
    "w-full rounded-xl border border-themed surface-card px-4 py-2.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_50%,transparent)]";

  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      {/* Honeypot — visually hidden, off the tab order, not announced. */}
      <div aria-hidden="true" className="absolute left-[-9999px] h-0 w-0 overflow-hidden">
        <label>
          Website
          <input
            type="text"
            tabIndex={-1}
            autoComplete="off"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
          />
        </label>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="inq-name" className="mb-1 block text-xs text-themed-muted">
            Your name
          </label>
          <input
            id="inq-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={120}
            className={inputClass}
            placeholder="Jane Smith"
          />
        </div>
        <div>
          <label htmlFor="inq-email" className="mb-1 block text-xs text-themed-muted">
            Email
          </label>
          <input
            id="inq-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            maxLength={254}
            className={inputClass}
            placeholder="you@brand.com"
          />
        </div>
      </div>
      <div>
        <label htmlFor="inq-brand" className="mb-1 block text-xs text-themed-muted">
          Brand / company <span className="text-themed-dim">(optional)</span>
        </label>
        <input
          id="inq-brand"
          value={brand}
          onChange={(e) => setBrand(e.target.value)}
          maxLength={160}
          className={inputClass}
          placeholder="Acme Co."
        />
      </div>
      <div>
        <label htmlFor="inq-msg" className="mb-1 block text-xs text-themed-muted">
          Message
        </label>
        <textarea
          id="inq-msg"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          required
          minLength={10}
          maxLength={4000}
          rows={4}
          className={inputClass}
          placeholder={`Tell ${creatorName.split(" ")[0]} about your project, timeline, and budget.`}
        />
      </div>

      {status === "error" && (
        <p className="text-sm text-[var(--color-danger)]">{errorMsg}</p>
      )}

      <button
        type="submit"
        disabled={status === "sending"}
        className="inline-flex items-center gap-2 rounded-full bg-[var(--color-primary)] px-6 py-2.5 text-sm font-medium text-[var(--color-primary-foreground)] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {status === "sending" ? "Sending…" : `Contact ${creatorName.split(" ")[0]}`}
      </button>
    </form>
  );
}
