/**
 * Shared validation + payload helpers for per-creator MANAGER REMINDERS
 * (CreatorReminder) — a manager's private, org-scoped to-do about ONE roster
 * creator, on a specific calendar day (owner, 2026-08-09: "allow me to set
 * reminders that will notify me on my dashboard to do a certain thing with a
 * student on a specific date, allow me to input whatever thing I need to remind
 * them about").
 *
 * WHAT THIS IS NOT
 * ────────────────
 * It is NOT a notification to the creator. Nothing in this feature writes a
 * Notification row, enqueues an email, or pings Discord. The creator is the
 * SUBJECT of the reminder, never its audience.
 *
 * WHO SEES IT — PRIVATE TO THE AUTHOR, DELIBERATELY
 * ─────────────────────────────────────────────────
 * A reminder is visible to EXACTLY ONE person: the manager who created it. The
 * owner asked to "remind whoever set the reminder to check in on them", and an
 * org can hold many OWNER/MANAGER seats (BrandTeamMember). Scoping by org alone
 * would put one manager's private note about a named student — "chase them about
 * the missed call", "they seemed upset, check in" — on every colleague's
 * dashboard. That is a privacy decision, so it is made explicitly here rather
 * than falling out of a `brandId` filter:
 *
 *   NOT org-visible. `createdByUserId` is the audience, and it is a REQUIRED
 *   column precisely because it is load-bearing rather than attribution.
 *
 * Two people needing the same nudge is not a real loss — they each set one, and
 * each can word it for themselves. The alternative leaks by default and cannot
 * be undone after the fact. If org-wide visibility is ever wanted it should
 * arrive as an explicit per-reminder "share with the team" flag, not by widening
 * this predicate.
 *
 * SCOPING IS THEREFORE TWO PREDICATES, NOT ONE, on every single read and write:
 *   · createdByUserId === the acting signed-in user  (WHO it belongs to), and
 *   · membership.brandId === the session-resolved org (WHICH tenant it is in).
 * The second is not redundant: a manager holding a brand seat AND a community
 * seat must see their brand reminders on the brand dashboard only. See
 * {@link reminderOwnerScope}.
 *
 * WHEN THE PEOPLE INVOLVED LEAVE
 * ──────────────────────────────
 *   · The CREATOR leaves the roster → `removeCreatorFromOrg` deletes the
 *     BrandMembership row and the DB cascades the reminders away. Nothing
 *     dangles, and no application code has to remember.
 *   · The MANAGER's account is deleted → the User cascade takes their reminders.
 *   · The MANAGER loses their SEAT (removed from the team, or their role changed
 *     to one without org authority) → a BrandTeamMember row is not an FK parent
 *     here, so this is handled in application code: lib/team/manage.ts deletes
 *     that user's reminders FOR THAT ORG inside the same transaction as the seat
 *     change. This mirrors detachEditorFromOrg in the same function, which exists
 *     for the identical failure mode — rows left "invisible to the pool, nudged
 *     at a user who has left". Without it a departed manager's private notes
 *     would linger forever, visible to nobody and deletable by nobody.
 *
 * WHERE IT LIVES
 * ──────────────
 * Beside the tracker, not in a parallel system: BrandMembership already carries
 * the private, org-scoped, per-creator manager tracker (trackerLight /
 * trackerMilestone / trackerNotes / trackerPhase — see lib/org/tracker.ts), and
 * a reminder is the same KIND of thing at the same grain. It is a child table
 * rather than more columns purely because a manager may set unlimited reminders
 * per creator, and it is keyed on BrandMembership.id rather than a denormalised
 * (brandId, creatorId) pair so a roster removal cascades it away in the database
 * (lib/remove-creator.ts DELETEs the membership row).
 *
 * TIMEZONES — READ THIS BEFORE CHANGING `dueOn`
 * ─────────────────────────────────────────────
 * `dueOn` is a WALL-CLOCK CALENDAR DATE, "YYYY-MM-DD", stored as a String. It is
 * not a DateTime and it has no timezone, because "the 14th" is not an instant.
 *
 * The repo's tzOffsetMinutes convention (lib/posts/ensure-daily-rows.ts) exists
 * to map a stored UTC INSTANT onto a viewer's local calendar day. Here there is
 * no instant to map: the client sends its OWN local `YYYY-MM-DD` (the `today`
 * half of that same convention, exactly as POST /api/posts/ensure-daily does)
 * and "due" is the pure comparison `dueOn <= today`. ISO-8601 dates sort
 * lexicographically exactly as they sort chronologically, so this is a correct
 * total order in JS and in Postgres alike.
 *
 * The payoff: a reminder for the 14th becomes due at 00:00 on the 14th in
 * whatever timezone the manager reading the dashboard is in, with no offset
 * arithmetic anywhere that could fire it eight hours early, and no stored offset
 * to go stale when that manager crosses a DST boundary or moves. This follows
 * BrandMembership.meetingTime's own precedent, whose schema comment records the
 * UTC day-shift bug this repo already hit once on dated to-dos.
 *
 * LIFECYCLE (explicit — a fired reminder must neither re-fire forever nor vanish
 * before it is acknowledged)
 * ──────────────────────────────────────────────────────────────────────────────
 *   PENDING  doneAt === null && dueOn > today   → not on the dashboard.
 *   DUE      doneAt === null && dueOn <= today  → on the dashboard, on EVERY
 *            load, indefinitely. It never ages out and is never auto-dismissed;
 *            only a manager clears it.
 *   DONE     doneAt !== null                    → off the dashboard PERMANENTLY
 *            (this is what stops it re-firing). The row is kept: it stays listed
 *            on the creator's own card, struck through, so the action is
 *            auditable and a mis-click is reversible via un-done.
 *   SNOOZE   is NOT a fourth state. Snoozing rewrites `dueOn` forward, so a
 *            snoozed reminder is simply PENDING again and re-fires on the new
 *            date. That deliberately adds no column and no state machine: the
 *            PATCH route already has to accept `dueOn` for "I picked the wrong
 *            day", and snooze is that same write with a client-computed date.
 *
 * Deliberately mirrors lib/org/tracker.ts and lib/org/progress-log.ts: the
 * REQUIRED `?orgKind=brand|community` parser is REUSED — never duplicated — from
 * lib/org/member-statuses.ts, so every org-scoped feature fails closed on tenant
 * selection the exact same way.
 */
// Reuse — do NOT duplicate — the shared orgKind parser.
import { parseOrgKindParam } from "@/lib/org/member-statuses";

export { parseOrgKindParam };

/**
 * Free-text bound (trimmed). Matches TRACKER_NOTES_MAX / PROGRESS_LOG_BODY_MAX —
 * the two other manager-private free-text fields at this grain — rather than
 * inventing a third number.
 */
export const CREATOR_REMINDER_BODY_MAX = 2000;

/**
 * Hard cap on LIVE (not-done) reminders per creator per org. "Optional,
 * unlimited per creator" in the sense that a manager is never forced into one
 * slot — but an uncapped child table reachable from a POST is an unbounded write
 * amplifier, and a dashboard that renders 10 000 rows for one creator is broken
 * anyway. Only UNDONE reminders count, so the cap can always be cleared by doing
 * the work.
 */
export const MAX_LIVE_REMINDERS_PER_CREATOR = 100;

/** Default page size for the per-creator card read. */
export const CREATOR_REMINDER_PAGE_SIZE = 100;

/** Cap on how many due reminders the dashboard block fetches in one go. */
export const DASHBOARD_REMINDER_LIMIT = 50;

/** `YYYY-MM-DD` — the ONLY accepted shape for a calendar date on this feature. */
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * THE scope predicate for every reminder read and every reminder mutation —
 * BOTH halves, always, in one place so no call site can express only half of it.
 *
 *   · `createdByUserId` — a reminder belongs to the manager who wrote it and is
 *     shown to nobody else, not even a colleague on the same org (see the
 *     privacy note at the top of this file).
 *   · `membership.brandId` — and only within the org whose dashboard is being
 *     read, so a manager holding both a brand seat and a community seat never
 *     sees one workspace's reminders on the other's.
 *
 * `actingUserId` MUST be the session-resolved user (`org.userId`) and `orgId`
 * the session-resolved org (`org.brandId`) — never a value taken from the
 * request. Both come back from `requireOrgSession`.
 */
export function reminderOwnerScope(actingUserId: string, orgId: string) {
  return {
    createdByUserId: actingUserId,
    membership: { brandId: orgId },
  } as const;
}

/**
 * Validate a wall-clock `YYYY-MM-DD` calendar date and return it UNCHANGED (a
 * normalized string, never a Date — converting to a Date is exactly the bug this
 * feature is built to avoid).
 *
 * Rejects malformed strings AND real-looking-but-nonexistent days: `Date.UTC`
 * silently rolls "2026-02-30" into March, so the components are read back and
 * compared. The year is bounded to 1970..9999 so the lexicographic ordering the
 * "is it due" predicate relies on can never be broken by a 5-digit or negative
 * year sneaking in.
 */
export function parseCalendarDate(
  value: unknown,
  field = "dueOn",
): { date: string; error: null } | { date: null; error: string } {
  if (typeof value !== "string") {
    return { date: null, error: `${field} must be a YYYY-MM-DD date string` };
  }
  const raw = value.trim();
  const m = DATE_RE.exec(raw);
  if (!m) {
    return { date: null, error: `${field} must be a YYYY-MM-DD date string` };
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1970) {
    return { date: null, error: `${field} must be a valid date` };
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return { date: null, error: `${field} must be a valid date` };
  }
  return { date: raw, error: null };
}

/**
 * Validate + normalize a reminder's free text. Trims;
 * 1..CREATOR_REMINDER_BODY_MAX. Whitespace-only collapses to the same "can't be
 * empty" error as an empty string.
 *
 * UNTRUSTED INPUT: this is stored verbatim as text and rendered through React's
 * default escaping — never through dangerouslySetInnerHTML — so the only
 * server-side obligation is the length cap. Sanitising or stripping here would
 * silently mangle a legitimate reminder like "ask about <brand> deal".
 */
export function parseReminderBody(
  value: unknown,
): { body: string; error: null } | { body: null; error: string } {
  if (typeof value !== "string") {
    return { body: null, error: "Reminder can't be empty" };
  }
  const body = value.trim();
  if (body.length === 0) {
    return { body: null, error: "Reminder can't be empty" };
  }
  if (body.length > CREATOR_REMINDER_BODY_MAX) {
    return {
      body: null,
      error: `Reminder must be at most ${CREATOR_REMINDER_BODY_MAX} characters`,
    };
  }
  return { body, error: null };
}

/** The wire shape of one reminder on the per-creator card. */
export interface CreatorReminderPayload {
  id: string;
  /** Wall-clock "YYYY-MM-DD" — passed through verbatim, never re-parsed. */
  dueOn: string;
  body: string;
  /** ISO instant the reminder was marked done, or null while it is still live. */
  doneAt: string | null;
  createdAt: string;
}

/** A due reminder as the DASHBOARD block renders it — carries its creator. */
export interface DueCreatorReminderPayload extends CreatorReminderPayload {
  creatorId: string;
  creatorName: string | null;
  creatorImage: string | null;
}

/** The stored columns {@link toReminderPayload} projects from. */
export interface CreatorReminderRow {
  id: string;
  dueOn: string;
  body: string;
  doneAt: Date | null;
  createdAt: Date;
}

/**
 * Project a stored reminder to the wire payload. ONE mapper shared by the
 * per-creator route and the dashboard route so the two surfaces can never drift.
 *
 * Deliberately carries NO author field: a reminder is only ever returned to the
 * person who wrote it, so "set by <you>" would be noise on every row — and
 * emitting an author name here would make it look as though these are shared,
 * inviting a future reader to widen the query.
 */
export function toReminderPayload(
  row: CreatorReminderRow,
): CreatorReminderPayload {
  return {
    id: row.id,
    dueOn: row.dueOn,
    body: row.body,
    doneAt: row.doneAt ? row.doneAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Is this reminder currently DUE for a viewer whose local calendar day is
 * `today`? Live (never acknowledged) AND scheduled on or before today.
 *
 * Pure string comparison on purpose — see the timezone note at the top of this
 * file. Both arguments are "YYYY-MM-DD".
 */
export function isReminderDue(
  reminder: { dueOn: string; doneAt: Date | string | null },
  today: string,
): boolean {
  if (reminder.doneAt !== null) return false;
  return reminder.dueOn <= today;
}

/**
 * The client's own local calendar day as "YYYY-MM-DD".
 *
 * Uses the LOCAL getters (never toISOString(), which is UTC and would hand a
 * manager in UTC+13 tomorrow's date, or a manager in UTC-5 yesterday's after
 * 19:00). This is the single place the browser's clock enters the feature.
 */
export function localCalendarDate(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * `days` after the wall-clock date `from`, as "YYYY-MM-DD" — the snooze
 * arithmetic. Done in UTC internally ONLY as calendar math on a date that
 * carries no time, so no local-midnight/DST edge can shift the result: the
 * input has no instant and neither does the output.
 */
export function addCalendarDays(from: string, days: number): string {
  const m = DATE_RE.exec(from);
  if (!m) return from;
  const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const next = new Date(ts + days * 86_400_000);
  const y = next.getUTCFullYear();
  const mo = String(next.getUTCMonth() + 1).padStart(2, "0");
  const d = String(next.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${d}`;
}

/**
 * Human label for a due reminder's date, relative to the viewer's `today`.
 * Pure string/calendar math (no Date rendering) so it cannot day-shift.
 */
export function dueLabel(dueOn: string, today: string): string {
  if (dueOn === today) return "Today";
  if (dueOn > today) return `Due ${dueOn}`;
  const a = DATE_RE.exec(dueOn);
  const b = DATE_RE.exec(today);
  if (!a || !b) return `Due ${dueOn}`;
  const days = Math.round(
    (Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3])) -
      Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]))) /
      86_400_000,
  );
  if (days === 1) return "Yesterday";
  return `${days} days overdue`;
}
