"use client";

/**
 * Brand-manager per-VA shift editor (non-Ultra VAs only — the API fences to the
 * acting brand's own VAs; an Ultra/platform-org VA never reaches this component
 * because it is not seated in the brand org). Folded into each VA row in
 * VaManager. Deliberately compact: timezone + shift start/end + a "use default
 * hours" toggle. Any advanced fields an admin set (breaks, pre/post scroll) are
 * PRESERVED verbatim on save — this editor never silently drops them.
 *
 * A brand manager only sets their VA's working window here.
 */
import { useCallback, useEffect, useState } from "react";
import { Clock, ChevronDown, ChevronUp } from "lucide-react";
import { SelectField } from "@/components/ui/SelectField";
import { TimeField } from "@/components/ui/TimeField";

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

/** The canonical flat input (globals.css): raised fill, load-bearing 1px, radius 0. */
const inputCls = "glass-input h-9 w-full px-2.5 text-body-sm";

/** Inter eyebrow caps in muted — the spec's field label (DESIGN.md). */
const labelCls = "text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted";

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
      // `||`, not `??`: a stored "" would render a blank trigger and a blank
      // first row, and the PUT schema refuses "" anyway (min(1)).
      setTimezone(profile?.timezone || DEFAULT_TZ);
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
    <div className="rounded-lg border border-[var(--glass-border)] bg-[var(--surface-secondary)]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-3 py-2 text-control text-themed"
      >
        <span className="flex items-center gap-1.5">
          <Clock className="h-3.5 w-3.5 text-themed-muted" />
          Shift &amp; hours
        </span>
        {open ? (
          <ChevronUp className="h-4 w-4 text-themed-muted" />
        ) : (
          <ChevronDown className="h-4 w-4 text-themed-muted" />
        )}
      </button>

      {open && (
        <div className="space-y-3 border-t border-[var(--hairline)] px-3 py-3">
          {!loaded && !err ? (
            <p className="text-body-sm text-themed-muted">
              Loading {vaLabel}&apos;s shift…
            </p>
          ) : (
            <>
              {err && (
                <p
                  role="alert"
                  className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-2.5 py-1.5 text-xs text-[var(--color-danger)]"
                >
                  {err}
                </p>
              )}
              {msg && (
                <p className="rounded-lg border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] px-2.5 py-1.5 text-xs text-[var(--color-success)]">
                  {msg}
                </p>
              )}

              <label className="inline-flex items-center gap-2 text-body-sm text-themed">
                <input
                  type="checkbox"
                  checked={useDefault}
                  onChange={(e) => setUseDefault(e.target.checked)}
                  className="h-4 w-4 rounded-sm accent-[var(--color-primary)]"
                />
                Use default hours (09:00–17:00)
              </label>

              <div className="grid gap-2 sm:grid-cols-3">
                <label className="block space-y-1">
                  <span className={labelCls}>Timezone</span>
                  {/* ~400 zones: Radix typeahead + scrolling viewport. A
                      saved zone the runtime does not list (e.g. "UTC") is
                      kept as an option so the trigger still shows it. */}
                  <SelectField
                    value={timezone}
                    onValueChange={setTimezone}
                    aria-label="Timezone"
                    options={(tzOptions.includes(timezone)
                      ? tzOptions
                      : [timezone, ...tzOptions]
                    ).map((tz) => ({ value: tz, label: tz }))}
                    className="px-2.5"
                    contentClassName="max-h-[min(18rem,var(--radix-select-content-available-height))]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--glass-text-muted)]">
                    Shift start
                  </span>
                  <TimeField
                    value={start}
                    disabled={useDefault}
                    onChange={setStart}
                    ariaLabel="Shift start"
                    size="sm"
                    className={`${inputCls} disabled:opacity-50`}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--glass-text-muted)]">
                    Shift end
                  </span>
                  <TimeField
                    value={end}
                    disabled={useDefault}
                    onChange={setEnd}
                    ariaLabel="Shift end"
                    size="sm"
                    className={`${inputCls} disabled:opacity-50`}
                  />
                </label>
              </div>

              {preservedBreaks.length > 0 && !useDefault && (
                <p className="text-body-sm text-themed-muted">
                  {preservedBreaks.length} break
                  {preservedBreaks.length === 1 ? "" : "s"} set by an admin are
                  kept. Ask an admin to change breaks.
                </p>
              )}

              <button
                type="button"
                disabled={saving}
                onClick={() => void save()}
                className="inline-flex items-center gap-1.5 rounded-md bg-[var(--color-primary)] px-3 py-1.5 text-xs font-medium text-[var(--color-primary-foreground)] transition-opacity hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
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
