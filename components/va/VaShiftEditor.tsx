"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

/**
 * Brand-manager per-VA shift editor (non-Ultra VAs only — the API fences to the
 * acting brand's own VAs; an Ultra/platform-org VA never reaches this component
 * because it is not seated in the brand org). Folded into each VA row in
 * VaManager. Deliberately compact: timezone + shift start/end + a "use default
 * hours" toggle. Any advanced fields an admin set (breaks, pre/post scroll) are
 * PRESERVED verbatim on save — this editor never silently drops them.
 *
 * The heavy shift math + capacity report live on the admin surface
 * (AdminVaShiftCard); a brand manager only sets their VA's working window.
 */
import { useCallback, useEffect, useState } from "react";
import { Clock, ChevronDown, ChevronUp } from "lucide-react";

interface WorkingHours {
  start: string;
  end: string;
  breaks?: { start: string; end: string }[];
  prePostScrollMin?: number;
  postPostScrollMin?: number;
}

interface ProfileResponse {
  profile: { timezone: string; workingHours: WorkingHours | null } | null;
}

const DEFAULT_TZ = "America/Los_Angeles";

/** IANA zones from the runtime when available, else a small curated fallback. */
function timezoneOptions(): string[] {
  const intl = Intl as typeof Intl & {
    supportedValuesOf?: (k: string) => string[];
  };
  try {
    if (typeof intl.supportedValuesOf === "function") {
      return intl.supportedValuesOf("timeZone");
    }
  } catch {
    /* fall through */
  }
  return [
    "America/Los_Angeles",
    "America/Denver",
    "America/Chicago",
    "America/New_York",
    "Europe/London",
    "Europe/Berlin",
    "Asia/Manila",
    "Asia/Kolkata",
    "UTC",
  ];
}

const inputCls =
  "h-9 w-full rounded-lg border border-[var(--glass-border)] bg-[var(--surface-secondary)] px-2.5 text-sm text-themed outline-none focus:border-[var(--color-primary)]";

export function VaShiftEditor({
  vaUserId,
  vaLabel,
}: {
  vaUserId: string;
  vaLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const [useDefault, setUseDefault] = useState(true);
  const [timezone, setTimezone] = useState(DEFAULT_TZ);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("17:00");
  // Advanced fields an admin may have set — preserved untouched on save.
  const [preservedBreaks, setPreservedBreaks] = useState<
    { start: string; end: string }[]
  >([]);
  const [preservedPre, setPreservedPre] = useState<number | undefined>();
  const [preservedPost, setPreservedPost] = useState<number | undefined>();

  const load = useCallback(async () => {
    setErr(null);
    setMsg(null);
    try {
      const res = await fetch(
        `/api/brand/team/vas/${encodeURIComponent(vaUserId)}/shift`,
      );
      const data = (await res.json().catch(() => ({}))) as
        | ProfileResponse
        | { error?: string };
      if (!res.ok) {
        throw new Error(
          ("error" in data && data.error) || `Failed to load (${res.status})`,
        );
      }
      const profile = (data as ProfileResponse).profile;
      const wh = profile?.workingHours ?? null;
      setTimezone(profile?.timezone ?? DEFAULT_TZ);
      if (wh) {
        setUseDefault(false);
        setStart(wh.start);
        setEnd(wh.end);
        setPreservedBreaks(wh.breaks ?? []);
        setPreservedPre(wh.prePostScrollMin);
        setPreservedPost(wh.postPostScrollMin);
      } else {
        setUseDefault(true);
        setStart("09:00");
        setEnd("17:00");
        setPreservedBreaks([]);
        setPreservedPre(undefined);
        setPreservedPost(undefined);
      }
      setLoaded(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not load shift");
    }
  }, [vaUserId]);

  // Lazy-load the shift only when the editor is first expanded.
  useEffect(() => {
    if (open && !loaded) void load();
  }, [open, loaded, load]);

  const save = useCallback(async () => {
    setSaving(true);
    setErr(null);
    setMsg(null);
    try {
      const workingHours = useDefault
        ? null
        : {
            start,
            end,
            // Preserve any admin-set breaks/scroll overrides verbatim.
            breaks: preservedBreaks.filter((b) => b.start && b.end),
            ...(preservedPre !== undefined
              ? { prePostScrollMin: preservedPre }
              : {}),
            ...(preservedPost !== undefined
              ? { postPostScrollMin: preservedPost }
              : {}),
          };
      const res = await fetch(
        `/api/brand/team/vas/${encodeURIComponent(vaUserId)}/shift`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ timezone, workingHours }),
        },
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error ?? "Could not save shift");
      setMsg("Shift saved.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save shift");
    } finally {
      setSaving(false);
    }
  }, [
    useDefault,
    start,
    end,
    timezone,
    preservedBreaks,
    preservedPre,
    preservedPost,
    vaUserId,
  ]);

  const tzOptions = timezoneOptions();

  return (
    <div className="rounded-lg border border-[var(--glass-border)] bg-[var(--surface-secondary)]/40">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-3 py-2 text-xs font-medium text-themed"
      >
        <span className="flex items-center gap-1.5">
          <Clock className="h-3.5 w-3.5 text-[var(--glass-text-muted)]" />
          Shift &amp; hours
        </span>
        {open ? (
          <ChevronUp className="h-4 w-4 text-[var(--glass-text-muted)]" />
        ) : (
          <ChevronDown className="h-4 w-4 text-[var(--glass-text-muted)]" />
        )}
      </button>

      {open && (
        <div className="space-y-3 border-t border-[var(--glass-border)] px-3 py-3">
          {!loaded && !err ? (
            <p className="text-xs text-[var(--glass-text-muted)]">
              Loading {vaLabel}&apos;s shift…
            </p>
          ) : (
            <>
              {err && (
                <p
                  role="alert"
                  className="rounded-lg border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/5 px-2.5 py-1.5 text-xs text-[var(--color-danger)]"
                >
                  {err}
                </p>
              )}
              {msg && (
                <p className="rounded-lg border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] px-2.5 py-1.5 text-xs text-[var(--color-success)]">
                  {msg}
                </p>
              )}

              <label className="inline-flex items-center gap-2 text-xs text-themed">
                <input
                  type="checkbox"
                  checked={useDefault}
                  onChange={(e) => setUseDefault(e.target.checked)}
                />
                Use default hours (09:00–17:00)
              </label>

              <div className="grid gap-2 sm:grid-cols-3">
                <label className="block space-y-1">
                  <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--glass-text-muted)]">
                    Timezone
                  </span>
                  <Select value={timezone || "__empty__"} onValueChange={(v) => setTimezone(v)}>
                    <SelectTrigger className={inputCls}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>

                    {tzOptions.map((tz) => (
                      <SelectItem key={tz} value={tz}>
                        {tz}
                      </SelectItem>
                    ))}
                                      </SelectContent>
                  </Select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--glass-text-muted)]">
                    Shift start
                  </span>
                  <input
                    type="time"
                    value={start}
                    disabled={useDefault}
                    onChange={(e) => setStart(e.target.value)}
                    className={`${inputCls} disabled:opacity-50`}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--glass-text-muted)]">
                    Shift end
                  </span>
                  <input
                    type="time"
                    value={end}
                    disabled={useDefault}
                    onChange={(e) => setEnd(e.target.value)}
                    className={`${inputCls} disabled:opacity-50`}
                  />
                </label>
              </div>

              {preservedBreaks.length > 0 && !useDefault && (
                <p className="text-[10px] text-[var(--glass-text-dim)]">
                  {preservedBreaks.length} break
                  {preservedBreaks.length === 1 ? "" : "s"} set by an admin are
                  kept. Ask an admin to change breaks.
                </p>
              )}

              <button
                type="button"
                disabled={saving}
                onClick={() => void save()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--color-primary)] px-3 py-1.5 text-xs font-medium text-[var(--color-primary-foreground)] transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <Clock className="h-3.5 w-3.5" />
                {saving ? "Saving…" : "Save shift"}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
