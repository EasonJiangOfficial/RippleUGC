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
 * Notification row to the creator, emails the creator, or pings Discord at
 * them. The creator is the SUBJECT of the reminder, never its audience.
 *
 * The TEAM does get mail on the reminder date (worker/creator-reminder-emails.ts,
 * same 14:00 UTC sweep as the other reminder crons). That mail is org-authority
 * staff only — never the person the note is about.
 *
 * WHO SEES IT — THE WHOLE ORG. THIS WAS REVERSED ON 2026-08-09, READ BOTH QUOTES
 * ──────────────────────────────────────────────────────────────────────────────
 * A reminder is visible to EVERY team member with org authority on the org whose
 * dashboard is being read. It is NOT private to its author.
 *
 * This is the SECOND ruling on the question and it overrides the first. Both are
 * recorded verbatim so the reversal is legible to whoever reads this next:
 *
 *   owner, 2026-08-09 (FIRST, now SUPERSEDED — shipped as PR #1272):
 *     "remind whoever set the reminder to check in on them"
 *
 *   owner, 2026-08-09 (SECOND, CURRENT — this is the rule in force):
 *     "it should just set the reminder on the creator, whoever set it doesnt
 *      matter because it's a team member on the community dashboard or brand
 *      dashboard it should just show the reminder to whoever is logged in"
 *     "and the reminder should have a complete button"
 *
 * So the AUDIENCE is the ORG, and `createdByUserId` is now ATTRIBUTION ONLY. The
 * column is deliberately KEPT (it is genuinely useful — a dashboard of five
 * reminders from three managers is unreadable without "set by Sam" — and
 * dropping it would need a migration for no gain), but nothing reads it as a
 * filter any more. Because colleagues now see each other's rows, the wire
 * payload CARRIES the author: see {@link toReminderPayload}, which used to omit
 * it on purpose and now must not.
 *
 * SCOPING IS THEREFORE ONE PREDICATE, and it is load-bearing ON ITS OWN:
 *   · membership.brandId === the session-resolved org (WHICH tenant it is in).
 * Do not read this as "the scope got weaker so it barely matters". It is now the
 * ONLY thing standing between two tenants: a manager holding a brand seat AND a
 * community seat must still never see brand reminders on the community
 * dashboard, and a second org sharing the same creator has a DIFFERENT
 * BrandMembership row and must see nothing. See {@link reminderOrgScope}.
 *
 * WHEN THE PEOPLE INVOLVED LEAVE
 * ──────────────────────────────
 *   · The CREATOR leaves the roster → `removeCreatorFromOrg` deletes the
 *     BrandMembership row and the DB cascades the reminders away. Nothing
 *     dangles, and no application code has to remember.
 *   · The MANAGER loses their SEAT (removed from the team, or demoted to a role
 *     without org authority) → NOTHING HAPPENS, AND THAT IS THE POINT. Until
 *     2026-08-09 lib/team/manage.ts deleted that user's reminders for that org
 *     (lib/org/reminder-seat-cleanup.ts, now removed), justified by "the rows
 *     would be invisible to everyone else". That justification died with the
 *     private-to-the-author rule: an org-visible reminder outlives its author's
 *     seat perfectly well, every remaining manager still sees it, and the team
 *     still wants the work done. Deleting "check in on Sam, he seemed upset"
 *     because the person who typed it changed jobs is silent data loss of work
 *     the org owns.
 *   · The MANAGER's account is DELETED → the User FK is still onDelete: Cascade,
 *     so their reminders go with it. That is now a KNOWN, DOCUMENTED wart rather
 *     than a design: under org visibility the row arguably should survive with a
 *     null author. Fixing it means making `createdByUserId` nullable + SetNull,
 *     which is a schema migration on a live table, so it is left for the owner
 *     to decide rather than smuggled into this change. Account deletion is far
 *     rarer than seat departure, which is the case that actually bit.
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
 * THE scope predicate for every reminder read and every reminder mutation, in
 * one place so no call site can express a weaker one.
 *
 *   · `membership.brandId` — the org whose dashboard is being read, and NOTHING
 *     ELSE. Every team member with authority on that org sees every reminder on
 *     it (owner, 2026-08-09: "it should just show the reminder to whoever is
 *     logged in").
 *
 * The author predicate this used to also carry (`createdByUserId === the acting
 * user`) was REMOVED on 2026-08-09 — see the reversal note at the top of this
 * file. It was renamed from `reminderOwnerScope` in the same change ON PURPOSE:
 * a rename is a compile error at every call site, which is the only way to be
 * sure each one was re-read rather than silently re-pointed.
 *
 * Because there is now only one predicate, it is the WHOLE tenant boundary.
 * `orgId` MUST be the session-resolved org (`org.brandId` from
 * `requireOrgSession`) and never a value taken from the request.
 */
export function reminderOrgScope(orgId: string) {
  return {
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
  /**
   * Display name of the manager who set it, or null when the account has
   * neither a personal name nor a brand name. ATTRIBUTION ONLY — nothing
   * filters on the author any more.
   *
   * A NAME, never an email and never a user id: this is rendered on a
   * dashboard, the org-facing surfaces here deliberately never expose member
   * email, and the viewer already gets everything they need from
   * {@link CreatorReminderPayload.createdByYou} without a teammate's id
   * crossing the wire.
   */
  createdByName: string | null;
  /**
   * True when the signed-in viewer wrote it. Resolved SERVER-side (the client
   * has no session user id to compare against) so the card can say "set by you"
   * instead of reading your own name back at you.
   */
  createdByYou: boolean;
}

/** A due reminder as the DASHBOARD block renders it — carries its creator. */
export interface DueCreatorReminderPayload extends CreatorReminderPayload {
  creatorId: string;
  creatorName: string | null;
  creatorImage: string | null;
}

/**
 * The `select` EVERY reminder read must join for the author name. Exported so
 * the three routes cannot drift into selecting different author shapes — and so
 * `createdByName` can never be silently null because one route forgot the join.
 *
 * `brandName` is read as well as `name` because the author may be the ORG
 * ACCOUNT itself (a role=BRAND User), which is what an unlinked Discord
 * `/remind` attributes to — see lib/discord/commands/guild-org.ts. Those rows
 * carry a brandName and often no personal `name`.
 */
export const REMINDER_AUTHOR_SELECT = {
  select: { name: true, brandName: true },
} as const;

/** The stored columns {@link toReminderPayload} projects from. */
export interface CreatorReminderRow {
  id: string;
  dueOn: string;
  body: string;
  doneAt: Date | null;
  createdAt: Date;
  createdByUserId: string;
  /** Joined author. Optional so a caller that legitimately has no join still
   * type-checks — the name simply degrades to null rather than throwing. */
  createdBy?: { name?: string | null; brandName?: string | null } | null;
}

/**
 * Best display label for a reminder's author, or null when the account has
 * neither a personal name nor a brand name.
 */
export function reminderAuthorName(
  createdBy: { name?: string | null; brandName?: string | null } | null | undefined,
): string | null {
  const personal = createdBy?.name?.trim();
  if (personal) return personal;
  const brand = createdBy?.brandName?.trim();
  if (brand) return brand;
  return null;
}

/**
 * Project a stored reminder to the wire payload. ONE mapper shared by the
 * per-creator route and the dashboard route so the two surfaces can never drift.
 *
 * CARRIES THE AUTHOR, and that is a 2026-08-09 REVERSAL. It used to omit the
 * author deliberately, because a reminder only ever reached the person who wrote
 * it, so naming them was noise. Now that every colleague on the org sees every
 * reminder (see the top of this file), a dashboard of five reminders from three
 * managers is unattributable without it — so the author is emitted, always.
 */
export function toReminderPayload(
  row: CreatorReminderRow,
  viewerUserId: string,
): CreatorReminderPayload {
  return {
    id: row.id,
    dueOn: row.dueOn,
    body: row.body,
    doneAt: row.doneAt ? row.doneAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    createdByName: reminderAuthorName(row.createdBy),
    createdByYou: row.createdByUserId === viewerUserId,
  };
}

/**
 * "you" for your own rows, the author's name for a colleague's, and a neutral
 * fallback for a nameless account. Shared by both cards so the two surfaces word
 * attribution identically, and so neither can accidentally render a raw id.
 */
export function reminderAuthorLabel(
  reminder: Pick<CreatorReminderPayload, "createdByName" | "createdByYou">,
): string {
  if (reminder.createdByYou) return "you";
  return reminder.createdByName ?? "a teammate";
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
 * Should the team-email sweep fire for this reminder on `today`?
 *
 * Stricter than {@link isReminderDue}: overdue rows stay on the dashboard but
 * do NOT blast historical mail. Only the calendar day itself emails, so a
 * first deploy cannot fan out every old undone reminder.
 *
 * `today` is the sweep's UTC `YYYY-MM-DD` ({@link utcCalendarDate}) — same
 * UTC-day convention as the other 14:00 reminder crons.
 */
export function isReminderEmailDue(
  reminder: { dueOn: string; doneAt: Date | string | null },
  today: string,
): boolean {
  if (reminder.doneAt !== null) return false;
  return reminder.dueOn === today;
}

/**
 * The UTC calendar day of `now` as "YYYY-MM-DD". Used by the worker sweep so
 * "the reminder date" does not depend on the Railway replica's local zone.
 */
export function utcCalendarDate(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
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
