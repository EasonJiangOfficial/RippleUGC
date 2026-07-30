"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * Email-confirmation form for the public `/portfolio/[id]/keep` relay.
 *
 * The deployed static portfolio is reachable by anyone, so the "Keep this
 * site live" button cannot carry a magic-link token in its URL without
 * leaking credentials. Instead, this lightweight client form asks the
 * creator to confirm the email the portfolio was registered with, then
 * POSTs to `/api/portfolio/[id]/keep` which validates the email matches
 * the portfolio email server-side, creates a Stripe Checkout session, and
 * returns the URL the client redirects to.
 *
 * The API endpoint is intentionally enumeration-resistant: a wrong email
 * gets the same generic "we couldn't verify" copy as a non-existent
 * portfolio. We never reveal whether an email is on file.
 */
import { useState } from "react";

interface KeepLiveFormProps {
  portfolioId: string;
}

type FormState = "idle" | "submitting";

export function KeepLiveForm({ portfolioId }: KeepLiveFormProps) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<FormState>("idle");
  const [message, setMessage] = useState<string | null>(null);

  const onSubmit = async (
    e: React.FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    e.preventDefault();
    if (state === "submitting") return;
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
        checkoutUrl?: string;
        error?: string;
      };

      if (res.ok && data.checkoutUrl) {
        // The server already verified ownership + minted a Stripe session.
        // A window.location swap keeps the user one tap away from Stripe.
        window.location.href = data.checkoutUrl;
        return;
      }

      // Status 429 (rate-limited) and 401/403 (mismatch) get distinct copy
      // (429 must point at retry-later, 401 stays enumeration-safe).
      if (res.status === 429) {
        setMessage("Too many attempts. Please try again in a few minutes.");
      } else if (res.status === 409) {
        // 409 covers BOTH "already paid" and "not yet payable" (PENDING /
        // GENERATING / GENERATION_FAILED) — prefer the server-provided
        // message and only fall back to the paid copy when the API omits
        // an error string.
        setMessage(data.error ?? "This portfolio is already paid for.");
      } else if (res.status === 503) {
        setMessage(
          "Checkout is temporarily unavailable. Please try again.",
        );
      } else {
        setMessage(
          data.error ??
            "We couldn't verify that email. Double-check the address you used when creating this portfolio.",
        );
      }
    } catch {
      setMessage("Network error. Please try again.");
    } finally {
      setState("idle");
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
        disabled={state === "submitting"}
        className="w-full rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2.5 text-sm outline-none focus:border-[var(--color-primary)] disabled:opacity-60"
      />
      <button
        type="submit"
        disabled={state === "submitting"}
        className="flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--color-primary)] px-6 py-3 text-sm font-semibold text-[var(--color-primary-foreground)] disabled:opacity-60"
      >
        {state === "submitting" && (
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
        )}
        Continue to checkout ($50)
      </button>
      {message && (
        <p
          role="status"
          aria-live="polite"
          className="rounded-lg bg-[var(--surface-secondary)] px-3 py-2 text-sm text-[var(--glass-text-muted)]"
        >
          {message}
        </p>
      )}
    </form>
  );
}
