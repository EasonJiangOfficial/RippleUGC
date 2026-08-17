"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Clock, Plus, Trash2 } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Badge } from "@/components/ui/Badge";
import { AdminSectionHeader } from "./AdminSectionHeader";
import {
  readAdminApiResponse,
  describeAdminApiError,
} from "@/lib/admin/api-fetch";

interface CapacityReport {
  ok: boolean;
  usableMinutes: number;
  requiredMinutes: number;
  phaseFeasible: boolean;
  timeFeasible: boolean;
}

interface WorkingHours {
  start: string;
  end: string;
  breaks?: { start: string; end: string }[];
  prePostScrollMin?: number;
  postPostScrollMin?: number;
}

interface ProfileResponse {
  profile: { timezone: string; workingHours: WorkingHours | null } | null;
  capacity: CapacityReport;
}

interface BreakRow {
  start: string;
  end: string;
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
  "glass-input h-9 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-2.5 text-sm text-themed";

function TimeInput({
  value,
  onChange,
  disabled,
  width,
}: {
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  width?: string;
}) {
  return (
    <input
      type="time"
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className={`${inputCls} ${width ?? ""} disabled:opacity-50`}
    />
  );
}

interface AdminVaShiftCardProps {
  vaUserId: string;
  vaLabel: string;
}

/** Per-VA shift editor + live capacity report (Inc 5, §2.4). */
export function AdminVaShiftCard({ vaUserId, vaLabel }: AdminVaShiftCardProps) {
  const tzOptions = useMemo(timezoneOptions, []);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [capacity, setCapacity] = useState<CapacityReport | null>(null);

  const [useDefault, setUseDefault] = useState(true);
  const [timezone, setTimezone] = useState(DEFAULT_TZ);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("17:00");
  const [breaks, setBreaks] = useState<BreakRow[]>([]);
  const [prePost, setPrePost] = useState("");
  const [postPost, setPostPost] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await fetch(
        `/api/admin/ultra/va-profile?vaUserId=${encodeURIComponent(vaUserId)}`,
      );
      const data = await readAdminApiResponse<ProfileResponse>(res);
      if (!data) return;
      setCapacity(data.capacity);
      const wh = data.profile?.workingHours ?? null;
      setTimezone(data.profile?.timezone ?? DEFAULT_TZ);
      if (wh) {
        setUseDefault(false);
        setStart(wh.start);
        setEnd(wh.end);
        setBreaks((wh.breaks ?? []).map((b) => ({ start: b.start, end: b.end })));
        setPrePost(wh.prePostScrollMin ? String(wh.prePostScrollMin) : "");
        setPostPost(wh.postPostScrollMin ? String(wh.postPostScrollMin) : "");
      } else {
        setUseDefault(true);
        setStart("09:00");
        setEnd("17:00");
        setBreaks([]);
        setPrePost("");
        setPostPost("");
      }
    } catch (e) {
      setErr(describeAdminApiError(e));
    } finally {
      setLoading(false);
    }
  }, [vaUserId]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = useCallback(async () => {
    setSaving(true);
    setErr(null);
    setMsg(null);
    try {
      const num = (s: string) => (s.trim() === "" ? undefined : Number(s));
      const workingHours = useDefault
        ? null
        : {
            start,
            end,
            breaks: breaks.filter((b) => b.start && b.end),
            ...(num(prePost) !== undefined ? { prePostScrollMin: num(prePost) } : {}),
            ...(num(postPost) !== undefined
              ? { postPostScrollMin: num(postPost) }
              : {}),
          };
      const res = await fetch("/api/admin/ultra/va-profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vaUserId, timezone, workingHours }),
      });
      await readAdminApiResponse(res);
      setMsg("Shift saved. Future grids use the new hours.");
      await load();
    } catch (e) {
      setErr(describeAdminApiError(e));
    } finally {
      setSaving(false);
    }
  }, [useDefault, start, end, breaks, prePost, postPost, timezone, vaUserId, load]);

  return (
    <Card className="p-5 space-y-4">
      <AdminSectionHeader
        eyebrow="Ultra managed"
        title={<><em>Shift</em> &amp; capacity</>}
        description={`Set ${vaLabel}'s timezone + working hours. Dispatch reads this fresh on every approval — changing a shift changes all future grids.`}
        icon={Clock}
        accent="blue"
        meta={
          capacity ? (
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant="default"
                className={`tabular-nums ${capacity.timeFeasible ? "" : "text-[var(--color-danger)]"}`}
              >
                {capacity.usableMinutes}m usable / {capacity.requiredMinutes}m needed
              </Badge>
              <Badge
                variant="default"
                className={capacity.phaseFeasible ? "text-[var(--color-success)]" : "text-[var(--color-danger)]"}
              >
                {capacity.phaseFeasible ? "phase OK" : "phase-infeasible"}
              </Badge>
            </div>
          ) : null
        }
      />

      {err && (
        <p role="alert" className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-3 py-2 text-sm text-[var(--color-danger)]">
          {err}
        </p>
      )}
      {msg && (
        <p className="rounded-lg border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] px-3 py-2 text-sm text-[var(--color-success)]">
          {msg}
        </p>
      )}

      {loading ? (
        <p className="text-sm text-themed-muted">Loading shift…</p>
      ) : (
        <div className="space-y-4">
          <label className="inline-flex items-center gap-2 text-sm text-themed">
            <input
              type="checkbox"
              checked={useDefault}
              onChange={(e) => setUseDefault(e.target.checked)}
            />
            Use default hours (09:00–17:00, no breaks)
          </label>

          <div className="grid gap-4 sm:grid-cols-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-themed-muted">Timezone</span>
              <Select value={timezone || "__empty__"} onValueChange={(v) => setTimezone(v)}>
                <SelectTrigger className={inputCls}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>

                {tzOptions.map((tz) => (
                  <SelectItem key={tz} value={tz}>{tz}</SelectItem>
                ))}
                              </SelectContent>
              </Select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-themed-muted">Shift start</span>
              <TimeInput value={start} disabled={useDefault} onChange={setStart} />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-themed-muted">Shift end</span>
              <TimeInput value={end} disabled={useDefault} onChange={setEnd} />
            </label>
          </div>

          {!useDefault && (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-themed-muted">Breaks (lunch, etc.)</span>
                  <button
                    type="button"
                    onClick={() => setBreaks([...breaks, { start: "", end: "" }])}
                    className="inline-flex items-center gap-1 text-xs text-[var(--link)] hover:text-[var(--link)]"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add break
                  </button>
                </div>
                {breaks.map((b, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <TimeInput
                      value={b.start}
                      width="w-32"
                      onChange={(v) => {
                        const next = [...breaks];
                        next[i] = { ...next[i], start: v };
                        setBreaks(next);
                      }}
                    />
                    <span className="text-themed-dim">–</span>
                    <TimeInput
                      value={b.end}
                      width="w-32"
                      onChange={(v) => {
                        const next = [...breaks];
                        next[i] = { ...next[i], end: v };
                        setBreaks(next);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => setBreaks(breaks.filter((_, j) => j !== i))}
                      className="text-[var(--color-danger)] hover:text-[var(--color-danger)]"
                      aria-label="Remove break"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-themed-muted">Pre-post scroll (min, optional)</span>
                  <input
                    value={prePost}
                    inputMode="numeric"
                    placeholder="10"
                    onChange={(e) => setPrePost(e.target.value)}
                    className={`${inputCls} tabular-nums`}
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-themed-muted">Post-post scroll (min, optional)</span>
                  <input
                    value={postPost}
                    inputMode="numeric"
                    placeholder="5"
                    onChange={(e) => setPostPost(e.target.value)}
                    className={`${inputCls} tabular-nums`}
                  />
                </label>
              </div>
            </>
          )}

          <button
            type="button"
            disabled={saving}
            onClick={() => void save()}
            className="glass-button-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
          >
            {saving ? <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} /> : <Clock className="h-4 w-4" />}
            Save shift
          </button>
        </div>
      )}
    </Card>
  );
}
