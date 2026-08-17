"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

/**
 * Leader-facing PERSONAL INFO card for one community member, on the creator-
 * detail page. The leader records the member's phone, weekly meeting day/time,
 * and portfolio link (typed manually, or one-click auto-filled from the
 * member's live Ripple portfolio). Email is read-only from the member's account.
 * Backed by /api/community/creators/[id]/info.
 *
 * The "Daily Discord digest" checkbox that used to live here (+ its "send
 * test digest now" affordance) was relocated to the Alerts page's
 * per-creator list (owner decision 2026-07-16, see
 * components/alerts/AlertsDigestCreatorList.tsx). The PATCH payload below no
 * longer sends `discordDigestEnabled` — the API contract stays backward
 * compatible (that field is `.optional()` on the info route's schema, so
 * omitting it is a no-op, not a breaking change).
 */
import { useEffect, useState } from "react";
import { IdCard, Sparkles, Check } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";

interface Info {
  phone: string | null;
  meetingDayOfWeek: number | null;
  meetingTime: string | null;
  portfolioUrl: string | null;
}

const DAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const inputCls =
  "w-full rounded-lg border border-themed surface-secondary px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:border-[var(--color-primary)] focus:outline-none";
const labelCls = "block text-xs font-medium text-themed-muted mb-1";

export function CreatorInfoCard({
  memberId,
  /** When true (tab pane): skip GlassCard shell + title header. */
  embedded = false,
}: {
  memberId: string;
  embedded?: boolean;
}) {
  const [loaded, setLoaded] = useState(false);
  const [email, setEmail] = useState<string | null>(null);
  const [suggestedUrl, setSuggestedUrl] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [day, setDay] = useState<string>(""); // "" = unset
  const [time, setTime] = useState("");
  const [portfolioUrl, setPortfolioUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/community/creators/${memberId}/info`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("load failed"))))
      .then(
        (d: {
          info: Info;
          email: string | null;
          suggestedPortfolioUrl: string | null;
        }) => {
          if (cancelled) return;
          setEmail(d.email);
          setSuggestedUrl(d.suggestedPortfolioUrl);
          setPhone(d.info.phone ?? "");
          setDay(d.info.meetingDayOfWeek === null ? "" : String(d.info.meetingDayOfWeek));
          setTime(d.info.meetingTime ?? "");
          setPortfolioUrl(d.info.portfolioUrl ?? "");
          setLoaded(true);
        },
      )
      .catch(() => setLoaded(true));
    return () => {
      cancelled = true;
    };
  }, [memberId]);

  const save = async () => {
    setBusy(true);
    setErr(null);
    setSaved(false);
    try {
      const res = await fetch(`/api/community/creators/${memberId}/info`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: phone.trim(),
          meetingDayOfWeek: day === "" ? null : Number(day),
          meetingTime: time,
          portfolioUrl: portfolioUrl.trim(),
        }),
      });
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setErr(d.error ?? "Could not save.");
        return;
      }
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch {
      setErr("Connection error.");
    } finally {
      setBusy(false);
    }
  };

  const body = (
    <>
      {!embedded && (
        <div className="mb-4 flex items-center gap-2">
          <IdCard className="h-5 w-5 text-[var(--color-primary)]" />
          <h3 className="text-sm font-semibold text-themed">Personal info</h3>
        </div>
      )}

      {!loaded ? (
        <p className="text-sm text-themed-dim">Loading…</p>
      ) : (
        <div className="space-y-4">
          <div>
            <span className={labelCls}>Email</span>
            <p className="text-sm text-themed-muted break-all">
              {email ?? "—"}
            </p>
          </div>

          <div>
            <label className={labelCls} htmlFor="ci-phone">
              Phone
            </label>
            <input
              id="ci-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="(555) 123-4567"
              className={inputCls}
            />
          </div>

          <div>
            <span className={labelCls}>Weekly meeting</span>
            <div className="flex gap-2">
              <Select value={day || "__empty__"} onValueChange={(v) => setDay(v)}>
                <SelectTrigger className={inputCls} aria-label="Meeting day of week">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>

                <SelectItem value="__empty__">No set day</SelectItem>
                {DAYS.map((d, i) => (
                  <SelectItem key={i} value={String(i)}>
                    {d}
                  </SelectItem>
                ))}
                              </SelectContent>
              </Select>
              <input
                aria-label="Meeting time"
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className={labelCls} htmlFor="ci-portfolio">
                Portfolio link
              </label>
              {suggestedUrl && suggestedUrl !== portfolioUrl && (
                <button
                  type="button"
                  onClick={() => setPortfolioUrl(suggestedUrl)}
                  className="flex items-center gap-1 text-xs font-medium text-[var(--color-primary)] hover:underline"
                >
                  <Sparkles className="h-3 w-3" /> Auto-fill from Ripple
                </button>
              )}
            </div>
            <input
              id="ci-portfolio"
              type="url"
              value={portfolioUrl}
              onChange={(e) => setPortfolioUrl(e.target.value)}
              placeholder="https://…"
              className={inputCls}
            />
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={save}
              disabled={busy}
              className="rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-semibold text-[var(--color-primary-foreground)] hover:opacity-90 disabled:opacity-50"
            >
              {busy ? "Saving…" : "Save"}
            </button>
            {saved && (
              <span className="flex items-center gap-1 text-sm text-[var(--color-success)]">
                <Check className="h-4 w-4" /> Saved
              </span>
            )}
            {err && <span className="text-sm text-[var(--color-danger)]">{err}</span>}
          </div>
        </div>
      )}
    </>
  );

  return embedded ? <div>{body}</div> : <GlassCard>{body}</GlassCard>;
}
