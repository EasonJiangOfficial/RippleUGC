"use client";

/**
 * UltraApplyButton — the "Apply for Ultra" CTA + its qualification modal.
 * Self-contained so the pricing surfaces only swap one element for it.
 *
 * Collects email + monthly UGC revenue + # deals + # videos/day, POSTs to
 * /api/ultra-lead, and (server-decided) either sends a qualified applicant to
 * the Calendly booking link or shows a friendly hold message. Owner spec
 * 2026-07-02.
 */
import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Sparkles, Loader2 } from "lucide-react";

export function UltraApplyButton({
  className,
  label = "Apply for Ultra",
}: {
  className?: string;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [revenue, setRevenue] = useState("");
  const [deals, setDeals] = useState("");
  const [videos, setVideos] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ qualified: boolean; redirectUrl: string | null } | null>(null);

  const reset = () => {
    setOpen(false);
    setTimeout(() => {
      setResult(null);
      setError(null);
    }, 200);
  };

  const submit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/ultra-lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          monthlyRevenue: Math.round(Number(revenue) || 0),
          deals: Math.round(Number(deals) || 0),
          videosPerDay: Math.round(Number(videos) || 0),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        qualified?: boolean;
        redirectUrl?: string | null;
        error?: unknown;
      };
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Please check your answers and try again.",
        );
      }
      setResult({ qualified: !!data.qualified, redirectUrl: data.redirectUrl ?? null });
      if (data.qualified && data.redirectUrl) {
        setTimeout(() => {
          window.location.href = data.redirectUrl as string;
        }, 1400);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setSubmitting(false);
    }
  };

  const inputCls =
    "w-full rounded-xl border border-themed bg-transparent px-3 py-2.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/40";
  const labelCls = "block text-xs font-medium text-themed-muted mb-1.5";

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className}>
        {label}
      </button>

      <Modal isOpen={open} onClose={reset} title="Apply for Ripple Ultra" size="lg">
        {result ? (
          <div className="text-center py-4">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--color-primary)]/15">
              <Sparkles className="h-6 w-6 text-[var(--color-primary)]" />
            </div>
            {result.qualified ? (
              <>
                <h4 className="text-lg font-bold text-themed">You&apos;re a great fit for Ultra</h4>
                <p className="mt-2 text-sm text-themed-muted">
                  Taking you to book your onboarding call now…
                </p>
                {result.redirectUrl && (
                  <a
                    href={result.redirectUrl}
                    className="mt-4 inline-block text-sm font-semibold text-[var(--color-primary)] underline"
                  >
                    Click here if you&apos;re not redirected
                  </a>
                )}
              </>
            ) : (
              <>
                <h4 className="text-lg font-bold text-themed">Thanks for applying</h4>
                <p className="mt-2 text-sm text-themed-muted">
                  Ultra is built for high-volume creators, and you&apos;re just below our current
                  threshold. We&apos;ve saved your details and our team will reach out as you scale.
                </p>
              </>
            )}
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
            className="space-y-4"
          >
            <p className="text-sm text-themed-muted">
              Ultra is our managed, done-for-you service — dedicated VA, auto editing, scripting and
              posting. Tell us about your operation so we can see if it&apos;s a fit.
            </p>
            <div>
              <label className={labelCls}>Your email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className={inputCls}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Monthly UGC revenue ($)</label>
                <input
                  type="number"
                  min="0"
                  required
                  value={revenue}
                  onChange={(e) => setRevenue(e.target.value)}
                  placeholder="5000"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Brand deals you&apos;re in</label>
                <input
                  type="number"
                  min="0"
                  required
                  value={deals}
                  onChange={(e) => setDeals(e.target.value)}
                  placeholder="3"
                  className={inputCls}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Videos you post per day</label>
              <input
                type="number"
                min="0"
                required
                value={videos}
                onChange={(e) => setVideos(e.target.value)}
                placeholder="5"
                className={inputCls}
              />
            </div>
            {error && <p className="text-sm text-red-500">{error}</p>}
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-xl bg-[var(--color-primary)] px-4 py-3 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-60 inline-flex items-center justify-center gap-2"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              {submitting ? "Submitting…" : "Submit application"}
            </button>
          </form>
        )}
      </Modal>
    </>
  );
}
