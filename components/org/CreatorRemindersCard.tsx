"use client";

/**
 * CreatorRemindersCard — the TEAM's reminder list for one roster creator,
 * rendered on BOTH creator-detail pages (brand + community) and parameterized
 * exactly like CreatorTracker / ProgressLogTimeline (`orgKind`, `creatorId`,
 * `readOnly` for View-as). ONE component, two mount sites: the two pages are
 * twins and a per-creator reminder is not a side-specific feature (money is
 * brand-only, membership/opportunities is community-only — this is neither).
 *
 * PRIVACY, AND ITS 2026-08-09 REVERSAL: everything here is private to the ORG —
 * the creator never sees this card and nothing on this surface notifies them —
 * but it is NO LONGER private to the individual manager. Owner, 2026-08-09:
 * "whoever set it doesnt matter because it's a team member on the community
 * dashboard or brand dashboard it should just show the reminder to whoever is
 * logged in". Every teammate with org authority sees every row and can tick,
 * edit or delete any of them, so each row NAMES WHO SET IT and the copy says
 * plainly that the team can see it — because a manager typing "chase them about
 * the missed call" needs to know where it is and is not going, and yesterday
 * this card promised them the opposite.
 *
 * Self-contained like the other org cards: it owns its fetches, optimistic
 * updates, rollback and error toasts. Under read-only "View as" it renders the
 * list without any controls (mutations are middleware-blocked under
 * impersonation regardless).
 *
 * DATES: `dueOn` is a plain "YYYY-MM-DD" wall-clock string end to end — the
 * picker below (DateField, the same calendar DateTimePicker uses in date-only
 * mode) speaks that exact format too, so the value is never routed through a
 * Date and cannot day-shift. `localCalendarDate()` supplies today from the
 * BROWSER's clock for the relative labels, and the field defaults to
 * tomorrow (owner: "the default should be the next day").
 *
 * LAYOUT (2026-10-23): this card sits beside ProgressLogTimeline in a
 * `lg:grid-cols-2` row — it fills its grid cell (`h-full flex-col`) and the
 * list scrolls inside `max-h-[24rem]`, so both columns end on one line. Open
 * reminders come first; acknowledged ones fold into a closed "Done (n)"
 * disclosure. Each row carries ONE date (the old row printed the due label AND
 * the raw `dueOn` beside it). The subtitle is gone (owner: no helper
 * sentences); the placeholder names the audience instead — the team, never
 * "me", because every teammate sees every row.
 */
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { BellRing, ChevronRight, Trash2 } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import { useScrollFade } from "@/lib/hooks/useScrollFade";
import { DateField } from "@/components/ui/DateField";
import {
  CREATOR_REMINDER_BODY_MAX,
  addCalendarDays,
  dueLabel,
  localCalendarDate,
  reminderAuthorLabel,
  type CreatorReminderPayload,
} from "@/lib/org/creator-reminders";

type ReminderOrgKind = "brand" | "community";

/** The counter only appears once a reminder is within 200 characters of the cap. */
const COUNTER_FROM = CREATOR_REMINDER_BODY_MAX - 200;

interface Props {
  orgKind: ReminderOrgKind;
  creatorId: string;
  /** Static, control-free rendering for read-only "View as". */
  readOnly?: boolean;
}

export function CreatorRemindersCard({
  orgKind,
  creatorId,
  readOnly = false,
}: Props) {
  const toast = useToast();
  const [reminders, setReminders] = useState<CreatorReminderPayload[] | null>(
    null,
  );
  const [text, setText] = useState("");
  const fade = useScrollFade();
  // Read the browser clock ONCE per mount so every row on this card labels
  // itself against the same "today" (a render straddling midnight would
  // otherwise show two different relative days on one list), and so the
  // default due date below is always tomorrow relative to THIS "today".
  const [today] = useState(() => localCalendarDate());
  const [dueOn, setDueOn] = useState(() => addCalendarDays(today, 1));
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const base = `/api/org/members/${creatorId}/reminders?orgKind=${orgKind}`;

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${base}&includeDone=1`);
      if (!res.ok) throw new Error("load-failed");
      const data: { reminders: CreatorReminderPayload[] } = await res.json();
      setReminders(data.reminders);
    } catch {
      setReminders([]);
      toast.error("Could not load reminders");
    }
  }, [base, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = useCallback(async () => {
    const body = text.trim();
    if (!body || !dueOn || saving) return;
    setSaving(true);
    try {
      const res = await fetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body, dueOn }),
      });
      if (!res.ok) {
        const err = await res
          .json()
          .catch(() => ({ error: "Could not save the reminder" }));
        throw new Error(err.error ?? "Could not save the reminder");
      }
      const data: { reminder: CreatorReminderPayload } = await res.json();
      setReminders((cur) => sortReminders([...(cur ?? []), data.reminder]));
      setText("");
      setDueOn(addCalendarDays(today, 1));
      toast.success("Reminder set");
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Could not save the reminder",
      );
    } finally {
      setSaving(false);
    }
  }, [text, dueOn, saving, base, toast, today]);

  const setDone = useCallback(
    async (id: string, done: boolean) => {
      if (busyId) return;
      setBusyId(id);
      const prev = reminders;
      setReminders((cur) =>
        sortReminders(
          (cur ?? []).map((r) =>
            r.id === id
              ? { ...r, doneAt: done ? new Date().toISOString() : null }
              : r,
          ),
        ),
      );
      try {
        const res = await fetch(
          `/api/org/members/${creatorId}/reminders/${id}?orgKind=${orgKind}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ done }),
          },
        );
        if (!res.ok) throw new Error("Could not update the reminder");
      } catch (err: unknown) {
        setReminders(prev);
        toast.error(
          err instanceof Error ? err.message : "Could not update the reminder",
        );
      } finally {
        setBusyId(null);
      }
    },
    [busyId, reminders, creatorId, orgKind, toast],
  );

  const remove = useCallback(
    async (id: string) => {
      if (busyId) return;
      setBusyId(id);
      const prev = reminders;
      setReminders((cur) => (cur ?? []).filter((r) => r.id !== id));
      try {
        const res = await fetch(
          `/api/org/members/${creatorId}/reminders/${id}?orgKind=${orgKind}`,
          { method: "DELETE" },
        );
        if (!res.ok && res.status !== 404) {
          throw new Error("Could not delete the reminder");
        }
      } catch (err: unknown) {
        setReminders(prev);
        toast.error(
          err instanceof Error ? err.message : "Could not delete the reminder",
        );
      } finally {
        setBusyId(null);
      }
    },
    [busyId, reminders, creatorId, orgKind, toast],
  );

  const open = (reminders ?? []).filter((r) => r.doneAt === null);
  const done = (reminders ?? []).filter((r) => r.doneAt !== null);

  const row = (r: CreatorReminderPayload) => {
    const isDone = r.doneAt !== null;
    const due = !isDone && r.dueOn <= today;
    return (
      <li key={r.id} className="flex items-start gap-3 surface-secondary px-3 py-2">
        {!readOnly && (
          <input
            type="checkbox"
            checked={isDone}
            disabled={busyId === r.id}
            onChange={() => void setDone(r.id, !isDone)}
            aria-label={isDone ? "Mark as not complete" : "Mark as complete"}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-primary)]"
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-themed-dim">
            {/* ONE date per row. Due today or earlier: the relative label
                (Today / Yesterday / n days overdue), the day itself on hover.
                Otherwise: the day. */}
            <span
              className={
                due
                  ? "font-medium text-[var(--color-warning)]"
                  : isDone
                    ? "tabular-nums"
                    : "font-medium tabular-nums text-themed"
              }
              title={due ? fmtDay(r.dueOn, today) : undefined}
            >
              {due ? dueLabel(r.dueOn, today) : fmtDay(r.dueOn, today)}
            </span>
            <span aria-hidden>·</span>
            <span>set by {reminderAuthorLabel(r)}</span>
          </div>
          <p
            className={`mt-0.5 whitespace-pre-wrap text-sm ${
              isDone ? "text-themed-dim line-through" : "text-themed"
            }`}
          >
            {r.body}
          </p>
        </div>
        {!readOnly && (
          <button
            type="button"
            onClick={() => void remove(r.id)}
            disabled={busyId === r.id}
            className="shrink-0 rounded-control p-1.5 text-themed-dim transition hover:text-[var(--color-danger)] disabled:opacity-40"
            aria-label="Delete reminder"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </li>
    );
  };

  return (
    <section
      className="surface-card flex h-full flex-col p-4 sm:p-5"
      data-testid="creator-reminders-card"
    >
      <div className="mb-3 flex shrink-0 items-center gap-2">
        <BellRing className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
        <h2 className="text-body-sm text-themed">Reminders</h2>
      </div>

      {!readOnly && (
        <div className="mb-3 shrink-0">
          <div className="flex flex-wrap items-end gap-2">
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={CREATOR_REMINDER_BODY_MAX}
              rows={1}
              placeholder="Remind your team about…"
              aria-label="What to remember"
              className="glass-input max-h-40 min-w-[12rem] flex-1 resize-none px-3 py-[7px] text-sm leading-5"
              // One line at rest, grows with the text (the house auto-grow —
              // PostCommentThread / EditorNoteField).
              style={{ fieldSizing: "content" } as CSSProperties}
            />
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-xs text-themed-muted">On</span>
              <DateField
                value={dueOn}
                onChange={setDueOn}
                allowPast={false}
                size="sm"
                placeholder="Pick a date"
                ariaLabel="Reminder date"
              />
              <button
                type="button"
                onClick={() => void create()}
                disabled={!text.trim() || !dueOn || saving}
                className="inline-flex h-9 items-center rounded-control bg-[var(--color-primary)] px-3 text-sm font-medium text-[var(--color-primary-foreground)] transition hover:bg-[var(--color-primary-hover)] disabled:opacity-40"
              >
                {saving ? "Saving…" : "Set reminder"}
              </button>
            </div>
          </div>
          {text.length >= COUNTER_FROM && (
            <p className="mt-1 text-right text-xs tabular-nums text-themed-dim">
              {text.length}/{CREATOR_REMINDER_BODY_MAX}
            </p>
          )}
        </div>
      )}

      {/* Same scroll cue as the Progress log beside it: the bottom edge
          fades while more sits below (lib/hooks/useScrollFade.ts). */}
      <div
        ref={fade.ref}
        onScroll={fade.onScroll}
        data-more-below={fade.moreBelow || undefined}
        style={fade.style}
        className="-mr-1 max-h-[24rem] min-h-0 flex-1 overflow-y-auto pr-1"
      >
        {reminders === null ? (
          <p className="text-sm text-themed-muted">Loading…</p>
        ) : reminders.length === 0 ? (
          <p className="text-sm text-themed-muted">No reminders yet.</p>
        ) : (
          <>
            {open.length > 0 && <ul className="space-y-1.5">{open.map(row)}</ul>}
            {done.length > 0 && (
              <details
                className={`group ${open.length > 0 ? "mt-3" : ""}`}
                data-testid="creator-reminders-done"
              >
                <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-themed-muted transition hover:text-themed [&::-webkit-details-marker]:hidden">
                  <ChevronRight
                    className="h-3.5 w-3.5 transition-transform group-open:rotate-90"
                    aria-hidden
                  />
                  {`Done (${done.length})`}
                </summary>
                <ul className="mt-2 space-y-1.5">{done.map(row)}</ul>
              </details>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * "Oct 24" for a plain `YYYY-MM-DD` (with the year when it is not this year).
 * Built from the date's own parts and formatted in UTC, so it can never
 * day-shift through the browser's zone — the same guarantee the rest of this
 * file keeps by never routing `dueOn` through a local Date.
 */
function fmtDay(ymd: string, today: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(ymd.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
    timeZone: "UTC",
  });
}

/**
 * Live reminders first (soonest due), then acknowledged ones. Mirrors the API's
 * own `[doneAt asc, dueOn asc]` ordering so an optimistic local update lands the
 * row where a refetch would have put it. `dueOn` compares as a plain string —
 * ISO-8601 dates sort chronologically.
 */
function sortReminders(
  list: CreatorReminderPayload[],
): CreatorReminderPayload[] {
  return [...list].sort((a, b) => {
    const aDone = a.doneAt !== null;
    const bDone = b.doneAt !== null;
    if (aDone !== bDone) return aDone ? 1 : -1;
    if (a.dueOn !== b.dueOn) return a.dueOn < b.dueOn ? -1 : 1;
    return a.createdAt.localeCompare(b.createdAt);
  });
}
