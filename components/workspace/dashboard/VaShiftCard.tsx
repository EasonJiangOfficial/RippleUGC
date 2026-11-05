"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useState } from "react";
import { CalendarClock, Coffee, Send } from "lucide-react";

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
 *
 * V2.1: hours are a figure, so they are set in Inter with tabular numerals
 * (owner 2026-11-04: no mono on cards); the amber
 * that used to tint this card is gone (warn is a status, not an identity —
 * one pigment, and shift hours are not a warning).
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
      <section className="surface-card p-5">
        <div className="flex items-center gap-2 text-body-sm text-themed-muted">
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} /> Loading your shift…
        </div>
      </section>
    );
  }

  if (!shift) {
    return (
      <section className="surface-card p-5">
        <p className="text-body-sm text-themed-muted">
          {error ?? "No shift set yet. Your admin will configure your hours."}
        </p>
      </section>
    );
  }

  return (
    <section className="surface-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <CalendarClock className="h-4 w-4 shrink-0 text-themed-dim" aria-hidden />
          <h2 className="text-base font-semibold text-themed">Your shift</h2>
        </div>
        <span className="text-micro uppercase text-themed-muted">{shift.timezone}</span>
      </div>

      <div className="mt-3 flex items-baseline gap-2">
        <span className="nums text-heading-3 text-themed">
          {shift.start} – {shift.end}
        </span>
        {shift.isDefault && (
          <span className="text-body-sm text-themed-dim">(default hours)</span>
        )}
      </div>

      {shift.breaks.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-body-sm text-themed-muted">
          <Coffee className="h-4 w-4 shrink-0" aria-hidden />
          {shift.breaks.map((b, i) => (
            <span key={i} className="text-mono-data tabular-nums">
              {b.start}–{b.end}
              {i < shift.breaks.length - 1 ? "," : ""}
            </span>
          ))}
        </div>
      )}

      {/*
        TOMBSTONE (2026-08-08): this read "Warmup window: N min before each post,
        M min after" — the PRE/POST `VaWarmupTask` block that used to be minted
        around every slot. The in-app warmup product is deleted, but the two
        VaProfile minutes are NOT: they still shape the posting grid's slot
        spacing and the VA's shift capacity (lib/va/schedule/*), so the label is
        re-worded to say what they actually do now.
      */}
      <p className="mt-3 text-body-sm text-themed-dim">
        Slot padding: {shift.prePostScrollMin} min before each post,{" "}
        {shift.postPostScrollMin} min after.
      </p>

      {sent ? (
        <p className="text-caption mt-4 text-[var(--color-success)]">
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
            className="w-full rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed placeholder:text-[var(--glass-text-dim)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
          />
          <div className="flex gap-2">
            <button
              type="button"
              disabled={requesting}
              onClick={() => void submitRequest()}
              className="glass-button-primary text-control inline-flex min-h-[32px] items-center gap-1.5 px-3 disabled:opacity-50"
            >
              {requesting ? (
                <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
              ) : (
                <Send className="h-4 w-4" aria-hidden />
              )}
              Send request
            </button>
            <button
              type="button"
              disabled={requesting}
              onClick={() => setOpen(false)}
              className="glass-button inline-flex h-9 items-center px-4 text-body-sm text-themed-muted hover:text-themed disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
          {error && <p className="text-body-sm text-[var(--color-danger)]">{error}</p>}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="text-caption mt-4 text-[var(--link)] hover:underline"
        >
          Request a change
        </button>
      )}
    </section>
  );
}
