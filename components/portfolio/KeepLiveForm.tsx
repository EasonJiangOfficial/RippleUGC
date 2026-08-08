"use client";

/**
 * Email-confirmation form for the public `/portfolio/[id]/keep` relay.
 *
 * The deployed static portfolio is reachable by anyone, so the "Keep this
 * site live" button cannot carry a magic-link token in its URL without
 * leaking credentials. Instead, this lightweight client form asks the
 * creator to confirm the email the portfolio was registered with, then
 * POSTs to `/api/portfolio/[id]/keep`, which validates the email matches
 * the portfolio email server-side and makes the site permanent.
 *
 * NO PAYMENT. The creator portfolio is included free on every plan since
 * 2026-08-08, so there is no Stripe redirect and no amount on the button —
 * confirming the email IS the whole flow. The email check is still required:
 * without it anyone could make a stranger's abandoned site permanent, or probe
 * which addresses are on file.
 *
 * The API endpoint is intentionally enumeration-resistant: a wrong email
 * gets the same generic "we couldn't verify" copy as a non-existent
 * portfolio. We never reveal whether an email is on file.
 */
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

interface KeepLiveFormProps {
  portfolioId: string;
}

type FormState = "idle" | "submitting";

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
        free?: boolean;
        kept?: boolean;
        message?: string;
        error?: string;
      };

      if (res.ok && data.free) {
        // Done — the site is permanent. There is nowhere to redirect to.
        setDone(true);
        setMessage(
          data.message ??
            "Your portfolio is included free and stays online permanently.",
        );
        return;
      }

      // 202 = still building; the worker keeps it for free when it lands.
      if (res.status === 202) {
        setMessage(
          data.message ??
            "Your portfolio is still building. It's included free — nothing to pay.",
        );
        return;
      }

      // Status 429 (rate-limited) and 401/403 (mismatch) get distinct copy
      // (429 must point at retry-later, 401 stays enumeration-safe).
      if (res.status === 429) {
        setMessage("Too many attempts. Please try again in a few minutes.");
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
      {!done && (
        <>
          <Input
            id="keep-live-email"
            label="Email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            disabled={state === "submitting"}
            className="disabled:opacity-60"
          />
          <Button
            type="submit"
            size="sm"
            isLoading={state === "submitting"}
            className="w-full"
          >
            Keep my portfolio online
          </Button>
        </>
      )}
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
