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
 * DATES: the date input's value IS the stored value — a native <input
 * type="date"> exchanges "YYYY-MM-DD" wall-clock strings, which is exactly what
 * CreatorReminder.dueOn holds, so the value is never routed through a Date and
 * cannot day-shift. `localCalendarDate()` supplies today from the BROWSER's
 * clock for the min attribute and the relative labels.
 */
import { useCallback, useEffect, useState } from "react";
import { BellRing, Trash2 } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import {
  CREATOR_REMINDER_BODY_MAX,
  dueLabel,
  localCalendarDate,
  reminderAuthorLabel,
  type CreatorReminderPayload,
} from "@/lib/org/creator-reminders";

type ReminderOrgKind = "brand" | "community";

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
  const [dueOn, setDueOn] = useState("");
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Read the browser clock ONCE per mount so every row on this card labels
  // itself against the same "today" (a render straddling midnight would
  // otherwise show two different relative days on one list).
  const [today] = useState(() => localCalendarDate());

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
      setDueOn("");
      toast.success("Reminder set");
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Could not save the reminder",
      );
    } finally {
      setSaving(false);
    }
  }, [text, dueOn, saving, base, toast]);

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

  return (
    <div className="surface-card p-6" data-testid="creator-reminders-card">
      <div className="mb-1 flex items-center gap-2">
        <BellRing className="h-4 w-4 text-[var(--color-primary)]" aria-hidden="true" />
        <h2 className="text-base font-semibold text-themed">Reminders</h2>
      </div>
      <p className="mb-4 text-sm text-themed-muted">
        Notes to check in on this person, on a date you choose. They show up
        on your team&apos;s dashboard right away — due, overdue, or
        upcoming.{" "}
        <span className="font-medium">
          Everyone on your team sees these — the creator never does.
        </span>
      </p>

      {!readOnly && (
        <div className="mb-5 space-y-2 rounded-xl surface-secondary p-3">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={CREATOR_REMINDER_BODY_MAX}
            rows={2}
            placeholder="Remind me to check in about…"
            aria-label="What to remember"
            className="w-full resize-y rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:border-[var(--color-primary)] focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <label
                htmlFor={`reminder-due-${creatorId}`}
                className="text-xs text-themed-muted"
              >
                On
              </label>
              <input
                id={`reminder-due-${creatorId}`}
                type="date"
                value={dueOn}
                min={today}
                onChange={(e) => setDueOn(e.target.value)}
                className="rounded-lg border border-themed bg-transparent px-2 py-1.5 text-sm text-themed focus:border-[var(--color-primary)] focus:outline-none"
              />
              <span className="text-xs text-themed-dim tabular-nums">
                {text.length}/{CREATOR_REMINDER_BODY_MAX}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void create()}
              disabled={!text.trim() || !dueOn || saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-sm font-medium text-[var(--color-primary-foreground)] transition hover:opacity-90 disabled:opacity-40"
            >
              {saving ? "Saving…" : "Set reminder"}
            </button>
          </div>
        </div>
      )}

      {reminders === null ? (
        <p className="text-sm text-themed-muted">Loading…</p>
      ) : reminders.length === 0 ? (
        <p className="text-sm text-themed-muted">
          No reminders yet — set one above and your team will see it right
          away.
        </p>
      ) : (
        <ul className="space-y-2">
          {reminders.map((r) => {
            const done = r.doneAt !== null;
            return (
              <li
                key={r.id}
                className="flex items-start gap-3 rounded-lg surface-secondary px-3 py-2.5"
              >
                {!readOnly && (
                  <input
                    type="checkbox"
                    checked={done}
                    disabled={busyId === r.id}
                    onChange={() => void setDone(r.id, !done)}
                    aria-label={done ? "Mark as not complete" : "Mark as complete"}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-primary)]"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-themed-dim">
                    <span
                      className={
                        done
                          ? "font-medium text-themed-dim"
                          : r.dueOn <= today
                            ? "font-medium text-[var(--color-warning)]"
                            : "font-medium text-themed"
                      }
                    >
                      {done ? "Complete" : dueLabel(r.dueOn, today)}
                    </span>
                    <span aria-hidden>·</span>
                    <span className="tabular-nums">{r.dueOn}</span>
                    <span aria-hidden>·</span>
                    <span>set by {reminderAuthorLabel(r)}</span>
                  </div>
                  <p
                    className={`mt-1 whitespace-pre-wrap text-sm ${
                      done ? "text-themed-dim line-through" : "text-themed"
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
                    className="shrink-0 rounded-md p-1.5 text-themed-dim transition hover:text-[var(--color-danger)] disabled:opacity-40"
                    aria-label="Delete reminder"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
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
