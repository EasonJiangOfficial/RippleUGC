"use client";

/**
 * Leader-facing PERSONAL INFO card for one community member, on the creator-
 * detail page. The leader records the member's phone, weekly meeting day/time,
 * and portfolio link (typed manually, or one-click auto-filled from the
 * member's live Ripple portfolio). Email is read-only from the member's account.
 * Backed by /api/community/creators/[id]/info.
 */
import { useEffect, useState } from "react";
import { IdCard, Sparkles, Check, MessageSquare, AlertTriangle } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";

interface Info {
  phone: string | null;
  meetingDayOfWeek: number | null;
  meetingTime: string | null;
  portfolioUrl: string | null;
  discordDigestEnabled: boolean;
}

interface DiscordStatus {
  connected: boolean;
  channelMapped: boolean;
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

export function CreatorInfoCard({ memberId }: { memberId: string }) {
  const [loaded, setLoaded] = useState(false);
  const [email, setEmail] = useState<string | null>(null);
  const [suggestedUrl, setSuggestedUrl] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [day, setDay] = useState<string>(""); // "" = unset
  const [time, setTime] = useState("");
  const [portfolioUrl, setPortfolioUrl] = useState("");
  const [digestEnabled, setDigestEnabled] = useState(false);
  const [discord, setDiscord] = useState<DiscordStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/community/creators/${memberId}/info`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("load failed"))))
      .then(
        (d: {
          info: Info;
          email: string | null;
          suggestedPortfolioUrl: string | null;
          discord?: DiscordStatus;
        }) => {
          if (cancelled) return;
          setEmail(d.email);
          setSuggestedUrl(d.suggestedPortfolioUrl);
          setPhone(d.info.phone ?? "");
          setDay(d.info.meetingDayOfWeek === null ? "" : String(d.info.meetingDayOfWeek));
          setTime(d.info.meetingTime ?? "");
          setPortfolioUrl(d.info.portfolioUrl ?? "");
          setDigestEnabled(d.info.discordDigestEnabled ?? false);
          setDiscord(d.discord ?? null);
          setLoaded(true);
        },
      )
      .catch(() => setLoaded(true));
    return () => {
      cancelled = true;
    };
  }, [memberId]);

  const REASON_MSG: Record<string, string> = {
    not_connected: "Connect your community's Discord first.",
    no_channel: "Map a Discord channel for this member first.",
    send_failed: "Discord didn't accept the message — check the connection.",
  };

  const sendTest = async () => {
    setTesting(true);
    setTestMsg(null);
    try {
      const res = await fetch(`/api/community/creators/${memberId}/digest/test`, {
        method: "POST",
      });
      const d = (await res.json().catch(() => ({}))) as { reason?: string };
      if (res.ok) {
        setTestMsg({ ok: true, text: "Test digest sent" });
      } else {
        setTestMsg({
          ok: false,
          text: d.reason ? REASON_MSG[d.reason] ?? "Could not send test" : "Could not send test",
        });
      }
    } catch {
      setTestMsg({ ok: false, text: "Connection error." });
    } finally {
      setTesting(false);
    }
  };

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
          discordDigestEnabled: digestEnabled,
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

  return (
    <GlassCard>
      <div className="mb-4 flex items-center gap-2">
        <IdCard className="h-5 w-5 text-[var(--color-primary)]" />
        <h3 className="text-sm font-semibold text-themed">Personal info</h3>
      </div>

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
              <select
                aria-label="Meeting day of week"
                value={day}
                onChange={(e) => setDay(e.target.value)}
                className={inputCls}
              >
                <option value="">No set day</option>
                {DAYS.map((d, i) => (
                  <option key={i} value={String(i)}>
                    {d}
                  </option>
                ))}
              </select>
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

          <div className="border-t border-themed pt-4">
            <label className="flex items-start gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={digestEnabled}
                onChange={(e) => setDigestEnabled(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-themed accent-[var(--color-primary)]"
              />
              <span>
                <span className="flex items-center gap-1.5 text-sm font-medium text-themed">
                  <MessageSquare className="h-4 w-4 text-[var(--color-primary)]" />
                  Daily Discord digest
                </span>
                <span className="mt-0.5 block text-xs text-themed-dim">
                  A morning rundown (views, videos, to-dos, roadmap) sent to this
                  member&apos;s Discord channel each day.
                </span>
              </span>
            </label>
            {digestEnabled && discord && !discord.connected && (
              <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-500">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                Connect your community&apos;s Discord to start sending.
              </p>
            )}
            {digestEnabled && discord?.connected && !discord.channelMapped && (
              <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-500">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                Map a Discord channel for this member so the digest has somewhere
                to go.
              </p>
            )}
            {digestEnabled && discord?.connected && discord.channelMapped && (
              <div className="mt-3 flex items-center gap-3">
                <button
                  type="button"
                  onClick={sendTest}
                  disabled={testing}
                  className="text-xs font-medium text-[var(--color-primary)] hover:underline disabled:opacity-50"
                >
                  {testing ? "Sending…" : "Send test digest now"}
                </button>
                {testMsg && (
                  <span
                    className={`text-xs ${testMsg.ok ? "text-emerald-500" : "text-red-500"}`}
                  >
                    {testMsg.text}
                  </span>
                )}
              </div>
            )}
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
              <span className="flex items-center gap-1 text-sm text-emerald-500">
                <Check className="h-4 w-4" /> Saved
              </span>
            )}
            {err && <span className="text-sm text-red-500">{err}</span>}
          </div>
        </div>
      )}
    </GlassCard>
  );
}
