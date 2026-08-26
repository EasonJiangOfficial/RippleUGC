"use client";

/**
 * Email-confirmation form for the public `/portfolio/[id]/keep` relay.
 *
 * The deployed static portfolio is reachable by anyone, so the "Keep this
 * site live" button cannot carry a magic-link token in its URL without
 * leaking credentials. Instead, this lightweight client form asks the
 * creator to confirm the email the portfolio was registered with, then
 * POSTs to `/api/portfolio/[id]/keep` which validates the email matches
 * the portfolio email server-side and then makes the portfolio permanent for
 * free — it is included on every plan, so there is no payment step.
 *
 * The API endpoint is intentionally enumeration-resistant: a wrong email
 * gets the same generic "we couldn't verify" copy as a non-existent
 * portfolio. We never reveal whether an email is on file.
 */
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

interface KeepLiveFormProps {
  portfolioId: string;
}

type FormState = "idle" | "submitting" | "done";

export function KeepLiveForm({ portfolioId }: KeepLiveFormProps) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<FormState>("idle");
  const [message, setMessage] = useState<string | null>(null);
  /** Kept permanently — hide the form so it cannot be re-submitted. */
  const [done, setDone] = useState(false);

  const onSubmit = async (
    e: React.FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    e.preventDefault();
    if (state !== "idle") return;
    const trimmed = email.trim();
    if (!trimmed) {
      setMessage("Please enter your email.");
      return;
    }
    setState("submitting");
    setMessage(null);
    try {
      const res = await fetch(
        `/api/portfolio/${encodeURIComponent(portfolioId)}/keep`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: trimmed }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as {
        granted?: boolean;
        restored?: boolean;
        statusUrl?: string;
        error?: string;
      };

      if (res.ok && data.granted) {
        // Ownership verified and the portfolio is permanent. Send the creator
        // to the status page the server minted a fresh MANAGE link for.
        setState("done");
        setMessage(
          data.restored
            ? "Your portfolio is yours to keep. We are putting it back online now."
            : "Your portfolio is yours to keep, permanently.",
        );
        if (data.statusUrl) window.location.href = data.statusUrl;
        return;
      }

      // Status 429 (rate-limited) and 401/403 (mismatch) get distinct copy
      // (429 must point at retry-later, 401 stays enumeration-safe).
      if (res.status === 429) {
        setMessage("Too many attempts. Please try again in a few minutes.");
      } else if (res.status === 409) {
        // 409 covers BOTH "already permanent" and "not ready yet" (PENDING /
        // GENERATING / GENERATION_FAILED) — prefer the server-provided
        // message and only fall back when the API omits an error string.
        setMessage(data.error ?? "This portfolio is already yours to keep.");
      } else {
        setMessage(
          data.error ??
            "We couldn't verify that email. Double-check the address you used when creating this portfolio.",
        );
      }
    } catch {
      setMessage("Network error. Please try again.");
    } finally {
      // A granted portfolio is navigating away; leave the form disabled so a
      // second submit cannot fire during the redirect.
      setState((prev) => (prev === "done" ? "done" : "idle"));
    }
  };

  return (
    <form onSubmit={onSubmit} className="space-y-3 text-left">
      <label
        htmlFor="keep-live-email"
        className="block text-sm font-medium text-[var(--glass-text)]"
      >
        Email
      </label>
      <input
        id="keep-live-email"
        type="email"
        autoComplete="email"
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="you@example.com"
        disabled={state !== "idle"}
        className="w-full rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2.5 text-sm outline-none focus:border-[var(--color-primary)] disabled:opacity-60"
      />
      <button
        type="submit"
        disabled={state !== "idle"}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--color-primary)] px-6 py-3 text-sm font-semibold text-[var(--color-primary-foreground)] disabled:opacity-60"
      >
        {state === "submitting" && (
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
        )}
        Keep my portfolio
      </button>
      {message && (
        <p
          role="status"
          aria-live="polite"
          className="border-l-2 border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2 text-body-sm text-themed-muted"
        >
          {message}
        </p>
      )}
    </form>
  );
}
