"use client";

/**
 * Leader-facing PERSONAL INFO card for one member, on BOTH leader creator-
 * detail pages (community + brand). The leader records the member's phone,
 * weekly meeting day/time, and portfolio link (typed manually, or one-click
 * auto-filled from the member's live Ripple portfolio). Email is read-only from
 * the member's account. Backed by `${apiPrefix}/[id]/info`.
 *
 * The "Daily Discord digest" checkbox that used to live here (+ its "send
 * test digest now" affordance) was relocated to the Alerts page's
 * per-creator list (owner decision 2026-07-16, see
 * components/alerts/AlertsDigestCreatorList.tsx). The PATCH payload below no
 * longer sends `discordDigestEnabled` — the API contract stays backward
 * compatible: the info route no longer accepts that field AT ALL (it moved to
 * the dedicated `${apiPrefix}/[id]/digest` endpoint), and zod strips unknown
 * keys, so a stale client that still sent it would get a harmless no-op.
 *
 * `readOnly` (read-only "View as") renders the stored values as STATIC text —
 * every control here is a write path and the impersonation middleware 403s the
 * PATCH, so showing an enabled Save button would only mislead. Same prop name
 * and treatment as CreatorTracker / ProgressLogTimeline on the same pages.
 */
import { useEffect, useState } from "react";
import { IdCard, Sparkles, Check } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { TimeField } from "@/components/ui/TimeField";
import { SelectField } from "@/components/ui/SelectField";
import type { MemberOpsApiPrefix } from "@/components/community/member-ops-api";
import { useUnmountSafeTimeout } from "@/lib/hooks/useUnmountSafeTimeout";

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

// The one input treatment: `.glass-input` (app/globals.css) already IS the
// V2.1 field — raised fill, 1px load-bearing `--input-border`, radius 0, and a
// focus state that is an accent border plus a 1px accent ring. This used to be
// a hand-rolled copy of all four, repeated verbatim in three sibling editors.
export const inputCls = "glass-input w-full px-3 py-2 text-body-sm";
// Labels are the Inter micro-caps eyebrow in `muted` (visual spec § Inputs).
const labelCls = "mb-1 block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted";

/** The weekly-meeting slot as one static line (read-only "View as"). */
function meetingSummary(day: string, time: string): string {
  const dayLabel = day === "" ? null : (DAYS[Number(day)] ?? null);
  if (!dayLabel && !time) return "—";
  if (!dayLabel) return time;
  return time ? `${dayLabel} at ${time}` : dayLabel;
}

export function CreatorInfoCard({
  memberId,
  apiPrefix,
  /** Read-only "View as": render the stored values as STATIC text. */
  readOnly = false,
  /** When true (tab pane): skip GlassCard shell + title header. */
  embedded = false,
}: {
  memberId: string;
  apiPrefix: MemberOpsApiPrefix;
  readOnly?: boolean;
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
  const armTimeout = useUnmountSafeTimeout();

  useEffect(() => {
    let cancelled = false;
    fetch(`${apiPrefix}/${memberId}/info`)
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
  }, [memberId, apiPrefix]);

  const save = async () => {
    setBusy(true);
    setErr(null);
    setSaved(false);
    try {
      const res = await fetch(`${apiPrefix}/${memberId}/info`, {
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
      armTimeout(() => setSaved(false), 2000);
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
          <h3 className="text-heading-3 text-themed">Personal info</h3>
        </div>
      )}

      {!loaded ? (
        <p className="text-body-sm text-themed-dim">Loading…</p>
      ) : (
        <div className="space-y-4">
          <div>
            <span className={labelCls}>Email</span>
            <p className="break-all text-body-sm text-themed-muted">
              {email ?? "—"}
            </p>
          </div>

          {readOnly ? (
            <>
              {/* Read-only "View as": the SAME fields as static text. Every
                  control below is a write path (the PATCH is 403'd by the
                  impersonation middleware), so none of them are rendered —
                  same treatment CreatorTracker gives its own cells. */}
              <div>
                <span className={labelCls}>Phone</span>
                <p className="text-body-sm text-themed-muted">{phone || "—"}</p>
              </div>

              <div>
                <span className={labelCls}>Weekly meeting</span>
                <p className="text-body-sm text-themed-muted">
                  {meetingSummary(day, time)}
                </p>
              </div>

              <div>
                <span className={labelCls}>Portfolio link</span>
                <p className="break-all text-body-sm text-themed-muted">
                  {portfolioUrl || "—"}
                </p>
              </div>
            </>
          ) : (
            <>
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
                  <SelectField
                    aria-label="Meeting day of week"
                    // h-auto + stretch: same height as the TimeField beside it;
                    // text-body-sm: same type size as this form's inputs.
                    className="h-auto self-stretch text-body-sm"
                    value={day}
                    onValueChange={setDay}
                    options={[
                      { value: "", label: "No set day" },
                      ...DAYS.map((d, i) => ({ value: String(i), label: d })),
                    ]}
                  />
                  <TimeField
                    ariaLabel="Meeting time"
                    value={time}
                    onChange={setTime}
                    placeholder="No set time"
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
                  className="border border-[var(--accent-fill-border)] bg-[var(--color-primary)] px-4 py-2 text-body-sm font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
                >
                  {busy ? "Saving…" : "Save"}
                </button>
                {saved && (
                  <span className="flex items-center gap-1 text-body-sm text-[var(--color-success)]">
                    <Check className="h-4 w-4" /> Saved
                  </span>
                )}
                {err && (
                  <span className="text-body-sm text-[var(--color-danger)]">{err}</span>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </>
  );

  return embedded ? <div>{body}</div> : <GlassCard>{body}</GlassCard>;
}
