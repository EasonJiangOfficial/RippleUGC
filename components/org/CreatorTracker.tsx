"use client";

/**
 * CreatorTracker — the traffic-light PROGRESS TRACKER table rendered on BOTH
 * creators pages (brand + community), behind a "Roster | Tracker" toggle. One
 * row per roster creator with, for the org owner + managers:
 *   - Activity — how long since the member's last progress-log entry;
 *   - Phase — the org's own TrackerPhase AND the traffic light, in ONE cell
 *     (owner, 2026-08-14: "make the phases and light into one column so its
 *     easily digestable"). The light is never colour-only: the dot always sits
 *     beside its word ("On track" / "At risk" / "Blocked");
 *   - Notes — ONE dropdown holding what used to be two columns (next milestone
 *     + bottleneck notes) plus the member's portfolio link, their account
 *     email, and the org-assigned status control that used to duplicate this
 *     table's light on the roster card;
 *   - Start date — the program start date (date input);
 *   - Days since joined — derived from the membership join date, never stored.
 *
 * NOTHING WAS MERGED IN STORAGE. "Next milestone" and "bottleneck notes" remain
 * two separate columns (BrandMembership.trackerMilestone / .trackerNotes) with
 * their own PATCH keys and their own length bounds; only the PRESENTATION
 * collapsed into one dropdown, so a member carrying values in both keeps both.
 *
 * Self-contained like the settings cards: it owns the PATCH to
 * /api/org/members/[creatorId]/tracker plus the optimistic update, rollback, and
 * error toast (mirroring the member-status picker pattern). The portfolio link
 * is the one field that is NOT a tracker column — it belongs to the leader-
 * maintained personal-info block, so it reuses that block's existing validated
 * endpoint (`/api/{orgKind}/creators/[id]/info`, http(s)-only zod schema) rather
 * than opening a second write path to the same column. That endpoint also
 * returns the member's account email, which is why the dropdown fetches it
 * lazily on first open — one request per opened row, never one per render.
 *
 * Under read-only "View as" it renders static values only — no controls
 * (mutations are middleware-blocked under impersonation regardless).
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import {
  MemberStatusPicker,
  type MemberStatusOption,
} from "@/components/org/MemberStatusPicker";
import { ProgressLogFreshnessChip } from "@/components/org/ProgressLogFreshnessChip";
import type { LatestProgressLogEntryPayload } from "@/lib/org/progress-log";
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
  /** ISO membership join date, for the derived "Days since joined" column
   *  (OrgRosterCreator.joinedAt, ridden verbatim — both callers already pass
   *  the full roster row here). */
  joinedAt?: string | null;
  /** Latest progress-log entry, for the Activity column. */
  latestEntry?: LatestProgressLogEntryPayload | null;
  /** Org-assigned status, edited from inside the Notes dropdown. */
  status?: MemberStatusOption | null;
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

/**
 * Whole days between the membership join date and now — DERIVED on every
 * render, never stored, so it can never go stale the way a counter column
 * would.
 *
 * MISSING JOIN DATE. `BrandMembership.joinedAt` is non-nullable
 * (`@default(now())`), so a real member always has one. But the roster payload
 * degrades an ABSENT or unparseable join date to the Unix EPOCH rather than
 * throwing (`toIso` in lib/org/roster-row.ts, guarding orphaned rows), so a
 * null check alone is not enough: the epoch would render as ~20,700 days and
 * read as a real, absurd tenure. Epoch is therefore treated as "no join date"
 * and the cell shows a dash. That is safe as a sentinel because it is 1970 —
 * this product did not exist, so no genuine membership can carry it.
 *
 * A future-dated join clamps to 0 rather than showing negative days.
 */
export function daysSinceJoined(
  iso: string | null | undefined,
  now: number = Date.now(),
): number | null {
  if (!iso) return null;
  const joined = Date.parse(iso);
  if (Number.isNaN(joined) || joined === 0) return null;
  const days = Math.floor((now - joined) / 86_400_000);
  return days < 0 ? 0 : days;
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
  /** Org-defined member statuses for the status control in the Notes dropdown. */
  statusOptions?: MemberStatusOption[];
  /** Assign/clear a status (the page owns the PATCH + optimistic update).
   *  Omit — e.g. read-only view-as — to render the pill without a dropdown. */
  onStatusChange?: (creatorId: string, statusId: string | null) => void;
  /** Static, control-free rendering for read-only "View as". */
  readOnly?: boolean;
  /** Where "Set up phases…" points (the unified settings page). */
  settingsHref?: string;
}

export function CreatorTracker({
  orgKind,
  creators,
  phaseOptions,
  statusOptions = [],
  onStatusChange,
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
        Track each creator&apos;s progress: set their phase and traffic light,
        their start date, and open Notes for milestones, bottlenecks, their
        portfolio link and status. Manage the phase list in{" "}
        <Link href={settingsHref} className="font-medium text-[var(--color-primary)] hover:underline">
          settings
        </Link>
        .
      </p>
      <div className="-mx-6 overflow-x-auto">
        <table className="w-full min-w-[880px]">
          <thead>
            <tr className="border-b border-themed">
              <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                Creator
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                Activity
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                Phase
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                Notes
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-themed-dim">
                Start date
              </th>
              <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-wide text-themed-dim">
                Days since joined
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <TrackerRow
                key={c.id}
                orgKind={orgKind}
                creator={c}
                phaseOptions={phaseOptions}
                statusOptions={statusOptions}
                onStatusChange={onStatusChange}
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
  orgKind,
  creator: c,
  phaseOptions,
  statusOptions,
  onStatusChange,
  readOnly,
  settingsHref,
  onCommit,
}: {
  orgKind: TrackerOrgKind;
  creator: TrackerCreator;
  phaseOptions: TrackerPhasePayload[];
  statusOptions: MemberStatusOption[];
  onStatusChange?: (creatorId: string, statusId: string | null) => void;
  readOnly: boolean;
  settingsHref: string;
  onCommit: (creatorId: string, patch: TrackerPatch) => void;
}) {
  const t = c.tracker;
  const displayName = c.name ?? c.email ?? "Creator";
  const days = daysSinceJoined(c.joinedAt);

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

      {/* Activity — last progress-log entry. The SAME chip the roster card
          renders, so a leader reads one idiom on both surfaces (and a member
          who has never logged gets an empty cell, not an apology). */}
      <td className="whitespace-nowrap px-4 py-3 text-sm">
        <ProgressLogFreshnessChip latestEntry={c.latestEntry ?? null} />
      </td>

      {/* Phase AND light in ONE cell. Stacked so both stay legible in a narrow
          column, and the light always carries its WORD beside the dot so the
          signal is never colour-only. */}
      <td className="px-4 py-3 text-sm">
        <div className="flex flex-col gap-1.5">
          {readOnly ? (
            <span className="text-themed">{t.phase?.label || "No phase"}</span>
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

          {readOnly ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-themed-muted">
              {t.light ? (
                <>
                  <LightDot light={t.light} />
                  {LIGHT_META[t.light].label}
                </>
              ) : (
                "No light"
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
        </div>
      </td>

      {/* Notes — one dropdown carrying what used to be two columns, plus the
          portfolio link, the account email and the status control. */}
      <td className="px-4 py-3 text-sm">
        <NotesDropdown
          orgKind={orgKind}
          creator={c}
          statusOptions={statusOptions}
          onStatusChange={onStatusChange}
          readOnly={readOnly}
          settingsHref={settingsHref}
          onCommit={onCommit}
        />
      </td>

      {/* Start date */}
      <td className="px-4 py-3 text-sm">
        {readOnly ? (
          <span className="text-themed-muted tabular-nums">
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
            className="glass-input rounded-lg px-2 py-1 text-xs text-themed tabular-nums"
          />
        )}
      </td>

      {/* Days since joined — derived, right-aligned, tabular so the column
          lines up digit-for-digit. */}
      <td
        className="px-4 py-3 text-right text-sm tabular-nums text-themed"
        title={
          days === null
            ? "No join date on record"
            : `Joined ${toDateInputValue(c.joinedAt ?? null)}`
        }
      >
        {days === null ? (
          <span className="text-themed-dim">—</span>
        ) : (
          days.toLocaleString()
        )}
      </td>
    </tr>
  );
}

/** What the leader-maintained personal-info endpoint returns that we use. */
interface MemberInfo {
  portfolioUrl: string | null;
  personalBrand: string | null;
  email: string | null;
}

/** The info columns this dropdown can WRITE (email is read-only). */
type EditableInfoField = "portfolioUrl" | "personalBrand";

/**
 * The Notes cell. Collapsed it shows a one-line summary; expanded it holds the
 * next milestone, the bottleneck notes, the portfolio link, the member's
 * account email and the status control.
 *
 * A native <details> on purpose (no popover library, no open-state plumbing):
 * it is keyboard-operable and screen-reader-labelled for free, and it collapses
 * the whole surface back to one line so a 20-row tracker stays scannable.
 */
function NotesDropdown({
  orgKind,
  creator: c,
  statusOptions,
  onStatusChange,
  readOnly,
  settingsHref,
  onCommit,
}: {
  orgKind: TrackerOrgKind;
  creator: TrackerCreator;
  statusOptions: MemberStatusOption[];
  onStatusChange?: (creatorId: string, statusId: string | null) => void;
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

  // Personal-info block (portfolio link + personal brand + account email).
  // Fetched lazily the first time this row's dropdown is opened, never on
  // render, so a tracker of N members costs zero extra requests until a leader
  // actually opens one.
  const [info, setInfo] = useState<MemberInfo | null>(null);
  const [portfolio, setPortfolio] = useState("");
  const [brand, setBrand] = useState("");
  const [infoErrors, setInfoErrors] = useState<
    Partial<Record<EditableInfoField, string>>
  >({});
  const infoRequested = useRef(false);

  const loadInfo = async () => {
    if (infoRequested.current) return;
    infoRequested.current = true;
    try {
      const res = await fetch(`/api/${orgKind}/creators/${c.id}/info`);
      if (!res.ok) return;
      const data = (await res.json()) as {
        info?: { portfolioUrl?: string | null; personalBrand?: string | null };
        email?: string | null;
      };
      const loaded: MemberInfo = {
        portfolioUrl: data.info?.portfolioUrl ?? null,
        personalBrand: data.info?.personalBrand ?? null,
        email: data.email ?? null,
      };
      setInfo(loaded);
      setPortfolio(loaded.portfolioUrl ?? "");
      setBrand(loaded.personalBrand ?? "");
    } catch {
      // A failed info load leaves the two optional fields blank. The tracker's
      // own columns are already rendered and editable — one dead sub-request
      // must not take the row down with it.
      infoRequested.current = false;
    }
  };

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

  /**
   * Save ONE personal-info field through the personal-info endpoint, which is
   * the ONE validated write path to these columns (http(s)-only URL schema;
   * cleaned + length-bounded free text). A rejected value surfaces the
   * server's own reason inline and rolls the input back to the stored value,
   * so junk is never persisted and the leader is told why.
   *
   * Shared by both editable fields on purpose: a second near-verbatim copy is
   * exactly how one of them later loses its rollback or its error handling.
   */
  const commitInfoField = async (
    field: EditableInfoField,
    raw: string,
    setLocal: (v: string) => void,
    // `reject` is shown when the server rejects the value but sends no reason
    // of its own; `network` when the request never completed. Kept distinct
    // because "fix your input" and "we could not reach the server" are
    // different instructions to the leader.
    fallbackError: { reject: string; network: string },
  ) => {
    const value = raw.trim();
    const current = info?.[field] ?? null;
    if ((value === "" ? null : value) === current) return;
    setInfoErrors((e) => ({ ...e, [field]: undefined }));
    try {
      const res = await fetch(`/api/${orgKind}/creators/${c.id}/info`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: value }),
      });
      if (!res.ok) {
        const body = (await res
          .json()
          .catch(() => ({}))) as { error?: string };
        setInfoErrors((e) => ({
          ...e,
          [field]: body.error ?? fallbackError.reject,
        }));
        setLocal(current ?? "");
        return;
      }
      setInfo((cur) => ({
        portfolioUrl: cur?.portfolioUrl ?? null,
        personalBrand: cur?.personalBrand ?? null,
        email: cur?.email ?? null,
        [field]: value === "" ? null : value,
      }));
    } catch {
      setInfoErrors((e) => ({ ...e, [field]: fallbackError.network }));
      setLocal(current ?? "");
    }
  };

  const commitPortfolio = () =>
    commitInfoField("portfolioUrl", portfolio, setPortfolio, {
      reject: "Enter a valid http(s) link",
      network: "Could not save the portfolio link",
    });

  const commitBrand = () =>
    commitInfoField("personalBrand", brand, setBrand, {
      reject: "Personal brand must be 200 characters or fewer",
      network: "Could not save the personal brand",
    });

  // The collapsed one-liner: the milestone leads (it is the forward-looking
  // field), the bottleneck stands in when there is no milestone, and an empty
  // row invites input rather than apologising for being empty.
  const summary =
    t.milestone || t.notes || (readOnly ? "No notes" : "Add notes");

  return (
    // The info GET runs under read-only "View as" too: impersonation blocks
    // non-GET requests, not reads, and a read-only viewer must still SEE the
    // stored portfolio link and email rather than two permanent dashes.
    <details className="group w-56" onToggle={loadInfo}>
      <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-themed-muted transition hover:text-themed">
        <span className="min-w-0 flex-1 truncate" title={summary}>
          {summary}
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-180" />
      </summary>

      <div className="mt-2 flex flex-col gap-2 rounded-lg border border-themed p-2">
        {/* Next milestone — its own column in the database, unchanged. */}
        <label className="flex flex-col gap-1 text-xs text-themed-dim">
          Next milestone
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
              className="glass-input rounded-lg px-2 py-1 text-xs text-themed"
            />
          )}
        </label>

        {/* Bottleneck notes — its own column in the database, unchanged. */}
        <label className="flex flex-col gap-1 text-xs text-themed-dim">
          Bottleneck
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
              className="glass-input resize-y rounded-lg px-2 py-1 text-xs text-themed"
            />
          )}
        </label>

        {/* Portfolio link — the leader-maintained personal-info column. */}
        <label className="flex flex-col gap-1 text-xs text-themed-dim">
          Portfolio link
          {readOnly ? (
            <span className="truncate text-themed-muted">
              {info?.portfolioUrl || "—"}
            </span>
          ) : (
            <input
              type="url"
              inputMode="url"
              aria-label={`Portfolio link for ${displayName}`}
              value={portfolio}
              placeholder="https://"
              onChange={(e) => {
                setPortfolio(e.target.value);
                setInfoErrors((err) => ({ ...err, portfolioUrl: undefined }));
              }}
              onBlur={commitPortfolio}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              aria-invalid={infoErrors.portfolioUrl !== undefined}
              className="glass-input rounded-lg px-2 py-1 text-xs text-themed"
            />
          )}
          {infoErrors.portfolioUrl && (
            <span role="alert" className="text-[var(--color-danger)]">
              {infoErrors.portfolioUrl}
            </span>
          )}
        </label>

        {/* Personal brand — the leader-maintained free-text column that the
            tracker shipped without (PR #1309) for want of anywhere to store
            it. Bounded client-side by maxLength so the common case never even
            reaches the server; the server still rejects an over-long value
            (a paste past maxLength, or any non-browser client) rather than
            truncating it. */}
        <label className="flex flex-col gap-1 text-xs text-themed-dim">
          Personal brand
          {readOnly ? (
            <span className="truncate text-themed-muted">
              {info?.personalBrand || "—"}
            </span>
          ) : (
            <input
              type="text"
              aria-label={`Personal brand for ${displayName}`}
              value={brand}
              maxLength={200}
              placeholder="How they brand themselves"
              onChange={(e) => {
                setBrand(e.target.value);
                setInfoErrors((err) => ({ ...err, personalBrand: undefined }));
              }}
              onBlur={commitBrand}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
              aria-invalid={infoErrors.personalBrand !== undefined}
              className="glass-input rounded-lg px-2 py-1 text-xs text-themed"
            />
          )}
          {infoErrors.personalBrand && (
            <span role="alert" className="text-[var(--color-danger)]">
              {infoErrors.personalBrand}
            </span>
          )}
        </label>

        {/* Email — the member's ACCOUNT email, read-only on purpose. It is
            authoritative (they sign in with it), so a second editable copy here
            would only ever drift out of date. */}
        <label className="flex flex-col gap-1 text-xs text-themed-dim">
          Email
          <span className="truncate text-themed-muted" title={info?.email ?? c.email ?? ""}>
            {info?.email || c.email || "—"}
          </span>
        </label>

        {/* Status — moved off the roster card, which duplicated this table's
            light. This is now the ONLY place a member's status is set. */}
        <div className="flex flex-col gap-1 text-xs text-themed-dim">
          Status
          <MemberStatusPicker
            status={c.status ?? null}
            options={statusOptions}
            readOnly={readOnly || !onStatusChange}
            settingsHref={settingsHref}
            ariaLabel={`Set status for ${displayName}`}
            onChange={(statusId) => onStatusChange?.(c.id, statusId)}
          />
        </div>
      </div>
    </details>
  );
}
