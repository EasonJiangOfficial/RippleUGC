"use client";

/**
 * Creator marketplace inbox (/dashboard/inbox). Lists inquiries from
 * GET /api/creator/inquiries by tab (Active = NEW+READ, Archived, Spam) and
 * triages them via PATCH /api/creator/inquiries/[id]. Renders inside the authed
 * dashboard shell, so it uses the app component kit.
 */
import { useCallback, useEffect, useState } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import type { CreatorInquiryDTO, InquiryStatus } from "@/lib/marketplace/types";

type Tab = "active" | "ARCHIVED" | "SPAM";

const TABS: { key: Tab; label: string }[] = [
  { key: "active", label: "Active" },
  { key: "ARCHIVED", label: "Archived" },
  { key: "SPAM", label: "Spam" },
];

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function InboxClient() {
  const [tab, setTab] = useState<Tab>("active");
  const [items, setItems] = useState<CreatorInquiryDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(async (which: Tab, signal?: AbortSignal) => {
    setLoading(true);
    setError(false);
    try {
      const qs = which === "active" ? "" : `?status=${which}`;
      const res = await fetch(`/api/creator/inquiries${qs}`, { signal });
      if (!res.ok) throw new Error(String(res.status));
      const json = (await res.json()) as { inquiries: CreatorInquiryDTO[] };
      setItems(json.inquiries);
    } catch (e) {
      if ((e as { name?: string }).name !== "AbortError") setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    void load(tab, ctrl.signal);
    return () => ctrl.abort();
  }, [tab, load]);

  async function setStatus(id: string, status: InquiryStatus) {
    // Optimistic removal from the current view, then reconcile.
    setItems((prev) => prev.filter((i) => i.id !== id));
    try {
      await fetch(`/api/creator/inquiries/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
    } catch {
      void load(tab); // restore on failure
    }
  }

  return (
    <div>
      <div className="mb-5 flex gap-2">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            aria-pressed={tab === t.key}
            /* Klein = selection — the idiom `components/brand/DaysOfMonthPicker`
               already uses, and both states carry a 1px border so the row never
               shifts a pixel. The old `bg-white/10` pill measured 1.00:1 against
               the #FAFAFA page in Day, so which tab was selected was invisible
               to anyone who could not read `aria-pressed`. */
            className={`rounded-full border px-4 py-1.5 text-sm transition ${
              tab === t.key
                ? "border-[var(--accent-fill-border)] bg-[var(--accent-fill)] text-[var(--accent-fill-label)]"
                : "border-transparent text-themed/60 hover:text-themed"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : error ? (
        <GlassCard className="p-6">
          <p className="text-themed/70">Couldn&apos;t load your inbox. Please refresh.</p>
        </GlassCard>
      ) : items.length === 0 ? (
        <GlassCard className="p-8 text-center">
          <p className="text-themed/70">
            {tab === "active"
              ? "No inquiries yet. When a brand reaches out through your portfolio, it'll show up here."
              : `No ${tab.toLowerCase()} inquiries.`}
          </p>
        </GlassCard>
      ) : (
        <div className="space-y-3">
          {items.map((inq) => (
            <GlassCard key={inq.id} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-themed">{inq.fromName}</span>
                    {inq.fromBrand && (
                      <span className="text-sm text-themed/60">· {inq.fromBrand}</span>
                    )}
                    {inq.status === "NEW" && (
                      <span className="rounded-full bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] px-2 py-0.5 text-xs text-[var(--color-primary)]">
                        New
                      </span>
                    )}
                  </div>
                  <a
                    href={`mailto:${inq.fromEmail}`}
                    className="text-sm text-[var(--color-primary)] hover:text-[var(--color-primary-hover)]"
                  >
                    {inq.fromEmail}
                  </a>
                </div>
                <span className="text-xs text-themed/50">{fmtDate(inq.createdAt)}</span>
              </div>

              <p className="mt-3 whitespace-pre-line text-sm leading-relaxed text-themed/90">
                {inq.message}
              </p>

              <div className="mt-4 flex flex-wrap gap-2">
                <a href={`mailto:${inq.fromEmail}`}>
                  <Button size="sm" variant="primary">
                    Reply by email
                  </Button>
                </a>
                {inq.status === "NEW" && (
                  <Button size="sm" variant="secondary" onClick={() => setStatus(inq.id, "READ")}>
                    Mark read
                  </Button>
                )}
                {tab === "active" ? (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => setStatus(inq.id, "ARCHIVED")}>
                      Archive
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setStatus(inq.id, "SPAM")}>
                      Spam
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => setStatus(inq.id, "READ")}>
                    Restore
                  </Button>
                )}
              </div>
            </GlassCard>
          ))}
        </div>
      )}
    </div>
  );
}
