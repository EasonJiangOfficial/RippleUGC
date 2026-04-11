"use client";

import { useState } from "react";
import { CheckCircle, Loader2 } from "lucide-react";

interface FeedbackFormProps {
  onSwitchToHelp: () => void;
}

type Category = "BUG" | "FEATURE_REQUEST" | "USABILITY" | "OTHER";

const CATEGORIES: { value: Category; label: string }[] = [
  { value: "BUG", label: "Bug" },
  { value: "FEATURE_REQUEST", label: "Feature Request" },
  { value: "USABILITY", label: "Usability" },
  { value: "OTHER", label: "Other" },
];

export function FeedbackForm({ onSwitchToHelp }: FeedbackFormProps) {
  const [category, setCategory] = useState<Category>("BUG");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async () => {
    if (message.trim().length < 10 || submitting) return;

    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/help/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category,
          message: message.trim(),
          pageUrl: window.location.href,
          userAgent: navigator.userAgent,
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Something went wrong" }));
        setError(data.error ?? "Failed to submit feedback");
        return;
      }

      setSubmitted(true);
    } catch {
      setError("Failed to submit feedback. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  if (submitted) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        <CheckCircle className="h-10 w-10 text-emerald-500" />
        <div>
          <p className="text-sm font-semibold text-[var(--glass-text)]">
            Thanks for your feedback!
          </p>
          <p className="mt-1 text-xs text-[var(--glass-text-muted)]">
            We&apos;ll review it and get back to you if needed.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => {
              setSubmitted(false);
              setMessage("");
              setCategory("BUG");
            }}
            className="rounded-xl px-4 py-2 text-sm font-medium text-[var(--glass-text-muted)] hover:bg-[var(--surface-hover)] transition-colors"
          >
            Submit another
          </button>
          <button
            type="button"
            onClick={onSwitchToHelp}
            className="rounded-xl bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-white"
          >
            Ask a question
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col p-4">
      <p className="mb-4 text-xs text-[var(--glass-text-muted)]">
        Report bugs, request features, or share any feedback.
      </p>

      {/* Category pills */}
      <div className="mb-4 flex flex-wrap gap-2">
        {CATEGORIES.map((cat) => (
          <button
            key={cat.value}
            type="button"
            onClick={() => setCategory(cat.value)}
            className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
              category === cat.value
                ? "bg-[var(--color-primary)] text-white"
                : "bg-[var(--surface-secondary)] text-[var(--glass-text-muted)] hover:text-[var(--glass-text)]"
            }`}
          >
            {cat.label}
          </button>
        ))}
      </div>

      {/* Message */}
      <textarea
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        placeholder={
          category === "BUG"
            ? "Describe the bug — what happened and what you expected..."
            : category === "FEATURE_REQUEST"
              ? "What feature would you like to see?"
              : category === "USABILITY"
                ? "What's hard to use or confusing?"
                : "Share your feedback..."
        }
        rows={6}
        className="mb-3 flex-1 resize-none rounded-xl border border-[var(--glass-border)] bg-[var(--surface-secondary)] px-3 py-2 text-sm text-[var(--glass-text)] placeholder:text-[var(--glass-text-dim)] focus:border-[var(--color-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]"
      />

      {error && (
        <p className="mb-2 text-xs text-red-500">{error}</p>
      )}

      {/* Submit */}
      <button
        type="button"
        onClick={handleSubmit}
        disabled={message.trim().length < 10 || submitting}
        className="flex h-10 items-center justify-center rounded-xl bg-[var(--color-primary)] text-sm font-medium text-white transition-opacity disabled:opacity-40"
      >
        {submitting ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          "Submit Feedback"
        )}
      </button>

      <p className="mt-2 text-center text-[10px] text-[var(--glass-text-dim)]">
        {message.trim().length < 10 && message.trim().length > 0
          ? `${10 - message.trim().length} more characters needed`
          : ""}
      </p>
    </div>
  );
}
