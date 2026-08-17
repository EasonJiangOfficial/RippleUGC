"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useState } from "react";
import { CalendarClock, Coffee, Send } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";

interface ShiftBreak {
  start: string;
  end: string;
}

interface Shift {
  timezone: string;
  start: string;
  end: string;
  breaks: ShiftBreak[];
  prePostScrollMin: number;
  postPostScrollMin: number;
  isDefault: boolean;
}

/**
 * Read-only "Your shift" card for the VA dashboard (Inc 5, §2.4). Shows the
 * admin-set timezone + hours + breaks. The VA cannot edit their shift here —
 * "Request change" only NOTIFIES admins. MONEY-FREE (hours only, no pay).
 */
export function VaShiftCard() {
  const [shift, setShift] = useState<Shift | null>(null);
  const [loading, setLoading] = useState(true);
  const [requesting, setRequesting] = useState(false);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/va/profile");
        if (!res.ok) throw new Error();
        const data = (await res.json()) as { shift: Shift };
        if (!cancelled) setShift(data.shift);
      } catch {
        if (!cancelled) setError("Couldn't load your shift.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const submitRequest = async () => {
    setRequesting(true);
    setError(null);
    try {
      const res = await fetch("/api/va/profile/request-change", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(message.trim() ? { message: message.trim() } : {}),
      });
      if (!res.ok) throw new Error();
      setSent(true);
      setOpen(false);
      setMessage("");
    } catch {
      setError("Couldn't send your request. Try again.");
    } finally {
      setRequesting(false);
    }
  };

  if (loading) {
    return (
      <GlassCard>
        <div className="flex items-center gap-2 text-sm text-[var(--glass-text-muted)]">
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} /> Loading your shift…
        </div>
      </GlassCard>
    );
  }

  if (!shift) {
    return (
      <GlassCard>
        <p className="text-sm text-[var(--glass-text-muted)]">
          {error ?? "No shift set yet — your admin will configure your hours."}
        </p>
      </GlassCard>
    );
  }

  return (
    <GlassCard>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <CalendarClock className="h-5 w-5 text-[var(--color-warning)]" aria-hidden />
          <h2 className="text-base font-semibold text-themed">Your shift</h2>
        </div>
        <span className="text-xs text-[var(--glass-text-dim)]">{shift.timezone}</span>
      </div>

      <div className="mt-3 flex items-baseline gap-2">
        <span className="text-2xl font-bold tabular-nums text-themed">
          {shift.start} – {shift.end}
        </span>
        {shift.isDefault && (
          <span className="text-xs text-[var(--glass-text-dim)]">(default hours)</span>
        )}
      </div>

      {shift.breaks.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-[var(--glass-text-muted)]">
          <Coffee className="h-4 w-4" aria-hidden />
          {shift.breaks.map((b, i) => (
            <span key={i} className="tabular-nums">
              {b.start}–{b.end}
              {i < shift.breaks.length - 1 ? "," : ""}
            </span>
          ))}
        </div>
      )}

      <p className="mt-2 text-xs text-[var(--glass-text-dim)]">
        Warmup window: {shift.prePostScrollMin} min before each post,{" "}
        {shift.postPostScrollMin} min after.
      </p>

      {sent ? (
        <p className="mt-4 text-sm text-[var(--color-success)]">
          Change request sent to your admin.
        </p>
      ) : open ? (
        <div className="mt-4 space-y-2">
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={2}
            maxLength={1000}
            placeholder="What would you like changed? (optional)"
            className="w-full rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed placeholder:text-[var(--glass-text-dim)] focus:outline-none focus:ring-2 focus:ring-[var(--color-warning)]/40"
          />
          <div className="flex gap-2">
            <button
              type="button"
              disabled={requesting}
              onClick={() => void submitRequest()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-warning)]/15 px-3 py-1.5 text-sm font-medium text-[var(--color-warning)] hover:bg-[var(--color-warning)]/25 disabled:opacity-50"
            >
              {requesting ? (
                <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
              ) : (
                <Send className="h-4 w-4" />
              )}
              Send request
            </button>
            <button
              type="button"
              disabled={requesting}
              onClick={() => setOpen(false)}
              className="rounded-lg px-3 py-1.5 text-sm text-[var(--glass-text-muted)] hover:text-themed disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
          {error && <p className="text-sm text-[var(--color-danger)]">{error}</p>}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-4 text-sm font-medium text-[var(--color-warning)] hover:underline"
        >
          Request a change
        </button>
      )}
    </GlassCard>
  );
}
