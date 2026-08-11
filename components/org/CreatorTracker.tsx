"use client";

/**
 * CreatorTracker — the traffic-light PROGRESS TRACKER table rendered on BOTH
 * creators pages (brand + community), behind a "Roster | Tracker" toggle. One
 * row per roster creator with, for the org owner + managers:
 *   - a traffic light (green/yellow/red), changeable inline;
 *   - the program start date (date input);
 *   - the next milestone (inline text);
 *   - bottleneck notes (inline textarea);
 *   - the current phase (a dropdown of the org's own TrackerPhase rows, or a
 *     "Set up phases…" settings link when the org has none yet).
 *
 * Self-contained like the settings cards: it owns the PATCH to
 * /api/org/members/[creatorId]/tracker plus the optimistic update, rollback, and
 * error toast (mirroring the member-status picker pattern). Under read-only
 * "View as" it renders static values only — no controls (mutations are
 * middleware-blocked under impersonation regardless).
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useToast } from "@/lib/toast-context";
import type {
  TrackerFieldsPayload,
  TrackerLight,
  TrackerPhasePayload,
} from "@/lib/org/tracker";

type TrackerOrgKind = "brand" | "community";

export interface TrackerCreator {
  id: string;
  name: string | null;
  email?: string | null;
  image: string | null;
  /** ISO membership join date (OrgRosterCreator.joinedAt, ridden verbatim —
   *  both callers already pass the full roster row here). */
  joinedAt: string;
  tracker: TrackerFieldsPayload;
}

/** A partial write echoing the tracker PATCH body. */
type TrackerPatch = Partial<{
  light: TrackerLight | null;
  startDate: string | null;
  milestone: string | null;
  notes: string | null;
  phaseId: string | null;
}>;

/* A traffic light: the HUE is the signal, so it stays green/amber/red — but
   as the semantic tokens, not the pre-V2 Tailwind literals it used to hold.
   Those did not follow the theme, and the amber in particular (#f59e0b) sat
   below the body floor on the Day ground. */
const LIGHT_META: Record<TrackerLight, { label: string; color: string }> = {
  GREEN: { label: "On track", color: "var(--color-success)" },
  YELLOW: { label: "At risk", color: "var(--color-warning)" },
  RED: { label: "Blocked", color: "var(--color-danger)" },
};

const LIGHT_ORDER: TrackerLight[] = ["GREEN", "YELLOW", "RED"];

/** ISO datetime → the "YYYY-MM-DD" a native date input expects (or ""). */
function toDateInputValue(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "";
}

/** ISO membership join date → a locale-formatted display date. */
function formatJoinedDate(iso: string): string {
  return new Date(iso).toLocaleDateString();
}

/** Whole days between the membership join date and now (never negative —
 *  clock skew or a same-day join both read as 0, not -1). */
function daysInProgram(iso: string, now: Date = new Date()): number {
  const ms = now.getTime() - new Date(iso).getTime();
  return Math.max(0, Math.floor(ms / 86_400_000));
}

/** Merge a PATCH partial into a tracker payload, translating phaseId → phase. */
function applyPatch(
  t: TrackerFieldsPayload,
  patch: TrackerPatch,
  phaseOptions: TrackerPhasePayload[],
): TrackerFieldsPayload {
  const next = { ...t };
  if ("light" in patch) next.light = patch.light ?? null;
  if ("startDate" in patch) next.startDate = patch.startDate ?? null;
  if ("milestone" in patch) next.milestone = patch.milestone ?? null;
  if ("notes" in patch) next.notes = patch.notes ?? null;
  if ("phaseId" in patch) {
    next.phase = patch.phaseId
      ? (phaseOptions.find((p) => p.id === patch.phaseId) ?? null)
      : null;
  }
  return next;
}

interface Props {
  orgKind: TrackerOrgKind;
  creators: TrackerCreator[];
  phaseOptions: TrackerPhasePayload[];
  /** Static, control-free rendering for read-only "View as". */
  readOnly?: boolean;
  /** Where "Set up phases…" points (the unified settings page). */
  settingsHref?: string;
}

export function CreatorTracker({
  orgKind,
  creators,
  phaseOptions,
  readOnly = false,
  settingsHref = "/settings",
}: Props) {
  const toast = useToast();
  const [rows, setRows] = useState<TrackerCreator[]>(creators);
  // Resync when the parent reloads the roster (new array reference).
  useEffect(() => {
    setRows(creators);
  }, [creators]);
  // A live mirror so `commit` can read the current tracker for rollback without
  // re-subscribing (avoids a stale-closure or per-render handler identity).
  const rowsRef = useRef(rows);
  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);

  const commit = async (creatorId: string, patch: TrackerPatch) => {
    const prev =
      rowsRef.current.find((r) => r.id === creatorId)?.tracker ?? null;
    // Optimistic: apply the patch immediately.
    setRows((cur) =>
      cur.map((r) =>
        r.id === creatorId
          ? { ...r, tracker: applyPatch(r.tracker, patch, phaseOptions) }
          : r,
      ),
    );
    try {
      const res = await fetch(
        `/api/org/members/${creatorId}/tracker?orgKind=${orgKind}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
      );
      if (!res.ok) {
        const body = await res
          .json()
          .catch(() => ({ error: "Could not update tracker" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      // Reconcile with the server's authoritative tracker (normalizes the
      // start date to ISO, resolves the phase relation, etc.).
      const data = (await res.json()) as { tracker: TrackerFieldsPayload };
      setRows((cur) =>
        cur.map((r) =>
          r.id === creatorId ? { ...r, tracker: data.tracker } : r,
        ),
      );
    } catch (err: unknown) {
      // Roll the edited row back to its prior tracker.
      if (prev !== null) {
        setRows((cur) =>
          cur.map((r) => (r.id === creatorId ? { ...r, tracker: prev } : r)),
        );
      }
      toast.error(
        err instanceof Error ? err.message : "Could not update tracker",
      );
    }
  };

  return (
    <div className="surface-card relative p-6">
      <p className="mb-4 text-sm text-themed-muted">
        Track each creator&apos;s progress: set a traffic light, their start
        date, the next milestone, any bottlenecks, and their current phase.
        Manage the phase list in{" "}
        <Link href={settingsHref} className="font-medium text-[var(--color-primary)] hover:underline">
          settings
        </Link>
        .
      </p>
      <div className="-mx-6 overflow-x-auto">
        <table className="w-full min-w-[1200px]">
          <thead>
            <tr className="border-b border-themed">
              <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                Creator
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                Date joined
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                Days in program
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                Light
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                Start date
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                Next milestone
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                Bottleneck notes
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                Phase
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <TrackerRow
                key={c.id}
                creator={c}
                phaseOptions={phaseOptions}
                readOnly={readOnly}
                settingsHref={settingsHref}
                onCommit={commit}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** A colored dot for a traffic-light value. */
function LightDot({ light }: { light: TrackerLight }) {
  return (
    <span
      aria-hidden
      className="h-2.5 w-2.5 shrink-0 rounded-full"
      style={{ backgroundColor: LIGHT_META[light].color }}
    />
  );
}

function TrackerRow({
  creator: c,
  phaseOptions,
  readOnly,
  settingsHref,
  onCommit,
}: {
  creator: TrackerCreator;
  phaseOptions: TrackerPhasePayload[];
  readOnly: boolean;
  settingsHref: string;
  onCommit: (creatorId: string, patch: TrackerPatch) => void;
}) {
  const t = c.tracker;
  const displayName = c.name ?? c.email ?? "Creator";
  // Local text state for the free-text fields — committed on blur (only when
  // changed) so typing doesn't fire a PATCH per keystroke.
  const [milestone, setMilestone] = useState(t.milestone ?? "");
  const [notes, setNotes] = useState(t.notes ?? "");
  useEffect(() => setMilestone(t.milestone ?? ""), [t.milestone]);
  useEffect(() => setNotes(t.notes ?? ""), [t.notes]);

  const commitText = (
    field: "milestone" | "notes",
    value: string,
    current: string | null,
  ) => {
    const trimmed = value.trim();
    const next = trimmed.length === 0 ? null : trimmed;
    if (next === (current ?? null)) return; // unchanged — no PATCH
    onCommit(c.id, { [field]: next } as TrackerPatch);
  };

  return (
    <tr className="border-b border-themed align-top last:border-0">
      {/* Creator identity */}
      <td className="px-4 py-3 text-sm">
        <div className="flex items-center gap-3">
          {c.image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={c.image}
              alt={displayName}
              className="h-8 w-8 rounded-full object-cover"
            />
          ) : (
            <div className="flex h-8 w-8 items-center justify-center rounded-full surface-secondary text-xs font-bold text-themed-muted">
              {displayName[0]?.toUpperCase()}
            </div>
          )}
          <span className="min-w-0 truncate font-medium text-themed">
            {c.name ?? "Unknown Creator"}
          </span>
        </div>
      </td>

      {/* Date joined + days in program — membership join date, distinct from
          the tracker's own (leader-editable) Start date column. */}
      <td className="px-4 py-3 text-sm text-themed-muted">
        {formatJoinedDate(c.joinedAt)}
      </td>
      <td className="px-4 py-3 text-sm text-themed-muted">
        {daysInProgram(c.joinedAt)}
      </td>

      {/* Traffic light */}
      <td className="px-4 py-3 text-sm">
        {readOnly ? (
          <span className="inline-flex items-center gap-1.5 text-themed-muted">
            {t.light ? (
              <>
                <LightDot light={t.light} />
                {LIGHT_META[t.light].label}
              </>
            ) : (
              "—"
            )}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5">
            {t.light && <LightDot light={t.light} />}
            <select
              aria-label={`Set tracker light for ${displayName}`}
              value={t.light ?? ""}
              onChange={(e) =>
                onCommit(c.id, {
                  light: e.target.value === "" ? null : (e.target.value as TrackerLight),
                })
              }
              className="glass-input rounded-lg py-1 pl-2 pr-6 text-xs text-themed"
            >
              <option value="">No light</option>
              {LIGHT_ORDER.map((l) => (
                <option key={l} value={l}>
                  {LIGHT_META[l].label}
                </option>
              ))}
            </select>
          </span>
        )}
      </td>

      {/* Start date */}
      <td className="px-4 py-3 text-sm">
        {readOnly ? (
          <span className="text-themed-muted">
            {toDateInputValue(t.startDate) || "—"}
          </span>
        ) : (
          <input
            type="date"
            aria-label={`Start date for ${displayName}`}
            value={toDateInputValue(t.startDate)}
            onChange={(e) =>
              onCommit(c.id, { startDate: e.target.value || null })
            }
            className="glass-input rounded-lg px-2 py-1 text-xs text-themed"
          />
        )}
      </td>

      {/* Next milestone */}
      <td className="px-4 py-3 text-sm">
        {readOnly ? (
          <span className="text-themed-muted">{t.milestone || "—"}</span>
        ) : (
          <input
            type="text"
            aria-label={`Milestone for ${displayName}`}
            value={milestone}
            maxLength={200}
            placeholder="Next milestone"
            onChange={(e) => setMilestone(e.target.value)}
            onBlur={() => commitText("milestone", milestone, t.milestone)}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
            className="glass-input w-40 rounded-lg px-2 py-1 text-xs text-themed"
          />
        )}
      </td>

      {/* Bottleneck notes */}
      <td className="px-4 py-3 text-sm">
        {readOnly ? (
          <span className="whitespace-pre-wrap text-themed-muted">
            {t.notes || "—"}
          </span>
        ) : (
          <textarea
            aria-label={`Notes for ${displayName}`}
            value={notes}
            maxLength={2000}
            rows={2}
            placeholder="Bottlenecks / context"
            onChange={(e) => setNotes(e.target.value)}
            onBlur={() => commitText("notes", notes, t.notes)}
            className="glass-input w-52 resize-y rounded-lg px-2 py-1 text-xs text-themed"
          />
        )}
      </td>

      {/* Phase */}
      <td className="px-4 py-3 text-sm">
        {readOnly ? (
          <span className="text-themed-muted">{t.phase?.label || "—"}</span>
        ) : phaseOptions.length === 0 ? (
          <Link
            href={settingsHref}
            className="inline-flex w-fit items-center text-xs font-medium text-[var(--color-primary)] transition hover:underline"
          >
            Set up phases…
          </Link>
        ) : (
          <select
            aria-label={`Set phase for ${displayName}`}
            value={t.phase?.id ?? ""}
            onChange={(e) =>
              onCommit(c.id, {
                phaseId: e.target.value === "" ? null : e.target.value,
              })
            }
            className="glass-input rounded-lg py-1 pl-2 pr-6 text-xs text-themed"
          >
            <option value="">No phase</option>
            {phaseOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        )}
      </td>
    </tr>
  );
}
