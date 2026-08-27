"use client";

/**
 * CreatorRemindersDueCard — "Check in on…", the dashboard block showing THE
 * ORG'S live reminders — due, overdue, AND upcoming (widened 2026-08-10; see
 * app/api/org/reminders/due/route.ts for why a reminder set for tomorrow used
 * to be invisible here until tomorrow). Mounted on BOTH dashboards (brand +
 * community), directly under AlertNotificationStrip, with the same `variant`
 * convention.
 *
 * Every row is one person to check in on, named, with the reminder's own words
 * and WHO SET IT beside them — so a dashboard with five due reminders reads as
 * five actions, not five anonymous notes.
 *
 * ORG-VISIBLE SINCE 2026-08-09 — a reversal. Owner: "it should just set the
 * reminder on the creator, whoever set it doesnt matter because it's a team
 * member on the community dashboard or brand dashboard it should just show the
 * reminder to whoever is logged in". The API used to return only the signed-in
 * manager's own rows; it now returns every reminder on this org, each carrying
 * its author, and any team member can Complete or Snooze any of them. The
 * attribution ("set by Sam" / "set by you") is not decoration: without it a
 * dashboard of five reminders from three managers is unactionable.
 *
 * WHY THIS IS NOT PART OF AlertNotificationStrip
 * ──────────────────────────────────────────────
 * A second attention surface on one dashboard is a real cost, so this was
 * checked against the existing one before being built. The strip is the wrong
 * home for three concrete reasons, not stylistic ones:
 *
 *   1. It renders `OrgTrendAlertDTO` — a four-way union of MACHINE-GENERATED
 *      trend/anomaly alerts (creator/editor/va/campaign) living in four tables,
 *      each row carrying `severity`, `group`, `code` and `lastTriggeredAt`, with
 *      read/dismiss/snooze state per row. A hand-typed manager to-do has none of
 *      those; putting it there means inventing a fifth `subjectKind` and faking
 *      a severity and a trigger time for a sentence somebody typed.
 *   2. The strip is gated by the org's `showDashboardAlerts` preference AND the
 *      `alertsEnabled` master toggle (useDashboardAlertsVisible). An org that
 *      turns Alerts off would then silently lose its own managers' reminders.
 *      Losing a reminder you set for yourself because of an unrelated analytics
 *      preference is a bug, not a preference — so this block is deliberately
 *      NOT behind those flags.
 *   3. The strip shows only the top 3 of the 20 newest unread, WARN-first. A
 *      reminder must not be crowded out by trend noise, and it must not age out
 *      of a 20-row window while still unacknowledged.
 *
 * The usual objection to a second surface — "now two things compete for
 * attention every day" — does not apply here: this block renders NOTHING unless
 * a manager at this org has an unacknowledged reminder at all (due, overdue, or
 * upcoming). It is empty by default and it is the manager's own list, not a feed.
 *
 * It is also deliberately not the Notification inbox (createNotification): that
 * writes a per-USER row. This reminder belongs to the ORG (every manager sees
 * it). Team email on the due date is a separate worker sweep
 * (worker/creator-reminder-emails.ts), keyed per reminder+date+recipient.
 *
 * TIMEZONE: the browser's own local `YYYY-MM-DD` is sent as `?today=`, and the
 * server compares it as a string against `dueOn`. See lib/org/creator-reminders.ts.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BellRing } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { useToast } from "@/lib/toast-context";
import {
  addCalendarDays,
  dueLabel,
  localCalendarDate,
  reminderAuthorLabel,
  type DueCreatorReminderPayload,
} from "@/lib/org/creator-reminders";

export type ReminderVariant = "brand" | "community";

export function CreatorRemindersDueCard({
  variant,
}: {
  variant: ReminderVariant;
}) {
  const toast = useToast();
  const [reminders, setReminders] = useState<DueCreatorReminderPayload[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  // One reading of the browser clock per mount: every row labels itself against
  // the SAME "today", and the same value is what "snooze to tomorrow" adds to.
  const [today] = useState(() => localCalendarDate());

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/org/reminders/due?orgKind=${variant}&today=${today}`,
      );
      if (!res.ok) return; // fail silently — the dashboard comes first
      const data: unknown = await res.json();
      // SHAPE-CHECK before touching state. This block is mounted at the top of
      // both dashboards, so an unexpected body (a proxy error page, a rolled-back
      // API, a redirect that still 200s) must leave the dashboard standing rather
      // than take it down with `undefined.length`. Anything that is not an array
      // of reminders is treated as "nothing due".
      const list =
        data && typeof data === "object" && "reminders" in data
          ? (data as { reminders: unknown }).reminders
          : null;
      if (!Array.isArray(list)) return;
      setReminders(list as DueCreatorReminderPayload[]);
    } catch {
      // Silent: a reminder block that toasts on every dashboard load would be
      // worse than one that is briefly absent.
    }
  }, [variant, today]);

  useEffect(() => {
    void load();
  }, [load]);

  /** PATCH one reminder through its own creator-scoped route, then drop it. */
  const act = useCallback(
    async (
      r: DueCreatorReminderPayload,
      patch: { done: true } | { dueOn: string },
      failure: string,
    ) => {
      if (busyId) return;
      setBusyId(r.id);
      const prev = reminders;
      // `done` removes the row from THIS block permanently — Complete is a
      // real acknowledgement. `dueOn` (Snooze) does NOT remove it: since the
      // 2026-08-10 widening this list has no upper date bound (see
      // app/api/org/reminders/due/route.ts), so a snoozed reminder is still
      // exactly as visible here as before — only its date moved. Removing it
      // used to be correct back when this block only showed rows due TODAY;
      // now it would make Snooze silently drop an upcoming reminder from the
      // list it still belongs on. Re-sort so it settles into its new place
      // in the soonest-first order the server itself returns.
      if ("done" in patch) {
        setReminders((cur) => cur.filter((x) => x.id !== r.id));
      } else {
        setReminders((cur) =>
          cur
            .map((x) => (x.id === r.id ? { ...x, dueOn: patch.dueOn } : x))
            // ⛳ CODEX FINDING: must match the server's ORDER BY EXACTLY
            // (`app/api/org/reminders/due/route.ts`: `[{ dueOn: "asc" },
            // { createdAt: "asc" }]`). Sorting on `dueOn` alone left ties
            // resolved by Array.prototype.sort's STABILITY — i.e. by
            // whatever position the row already happened to hold — so two
            // rows that land on the same date after a snooze can render in
            // the opposite order from what the server intends, and the
            // creator ends up snoozing what LOOKS like the wrong row.
            .sort(
              (a, b) =>
                a.dueOn.localeCompare(b.dueOn) ||
                a.createdAt.localeCompare(b.createdAt),
            ),
        );
      }
      try {
        const res = await fetch(
          `/api/org/members/${r.creatorId}/reminders/${r.id}?orgKind=${variant}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch),
          },
        );
        if (!res.ok) throw new Error(failure);
      } catch (err: unknown) {
        setReminders(prev);
        toast.error(err instanceof Error ? err.message : failure);
      } finally {
        setBusyId(null);
      }
    },
    [busyId, reminders, variant, toast],
  );

  if (reminders.length === 0) return null;

  const creatorHref = (id: string) =>
    variant === "brand" ? `/brand/creators/${id}` : `/community/creators/${id}`;

  return (
    <Card className="p-4" data-testid="creator-reminders-due">
      <div className="flex items-center gap-2.5">
        <BellRing className="h-4 w-4 text-[var(--color-primary)]" aria-hidden="true" />
        <span className="text-body-sm font-semibold text-themed">Check in on</span>
        <span
          aria-label={`${reminders.length} reminders`}
          className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--color-primary)] px-1 font-mono text-micro tabular-nums font-bold text-[var(--color-primary-foreground)]"
        >
          {reminders.length > 99 ? "99+" : reminders.length}
        </span>
      </div>
      <ul className="mt-3 space-y-1.5">
        {reminders.map((r) => (
          <li
            key={r.id}
            className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-body-sm text-themed-muted"
          >
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 shrink-0 self-center rounded-full bg-[var(--color-primary)]"
            />
            <Link
              href={creatorHref(r.creatorId)}
              className="font-medium text-themed hover:underline"
            >
              {r.creatorName ?? "Unknown creator"}
            </Link>
            <span aria-hidden>·</span>
            <span className="min-w-0 flex-1 break-words">{r.body}</span>
            <span className="shrink-0 text-caption text-themed-muted">
              set by {reminderAuthorLabel(r)}
            </span>
            <span aria-hidden>·</span>
            <span className="shrink-0 text-caption text-themed-muted">
              {dueLabel(r.dueOn, today)}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {/* "Complete", the owner's own word (2026-08-09: "and the
                  reminder should have a complete button"). The behaviour is
                  unchanged and was already correct — PATCH { done: true },
                  which stamps doneAt and takes the row off the dashboard for
                  good. Only the label moved. */}
              <button
                type="button"
                disabled={busyId === r.id}
                onClick={() =>
                  void act(r, { done: true }, "Could not complete that")
                }
                className="rounded-lg border border-themed px-2 py-0.5 text-control font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed disabled:opacity-40"
              >
                Complete
              </button>
              <button
                type="button"
                disabled={busyId === r.id}
                onClick={() =>
                  void act(
                    r,
                    { dueOn: addCalendarDays(today, 1) },
                    "Could not snooze that",
                  )
                }
                title="Show this again tomorrow"
                className="rounded-lg border border-themed px-2 py-0.5 text-control font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed disabled:opacity-40"
              >
                Snooze
              </button>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
