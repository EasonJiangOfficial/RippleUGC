/**
 * Daily CreatorReminder team-email sweep.
 *
 * Runs in the SAME 14:00 UTC cron tick as roadmap / to-do / weekly-goal
 * reminders. On the reminder's `dueOn` calendar day (UTC, matching the other
 * sweeps) emails the org team — never the creator the note is about.
 *
 * Idempotency is the outbox messageKey
 * `creator-reminder:{id}:{dueOn}:{email}`. A snooze rewrites `dueOn`, so the
 * new date is a new key. Done rows are skipped. Overdue rows are NOT emailed
 * (dashboard-only) so a first deploy cannot blast a historical backlog.
 */
import { prisma } from "@/lib/prisma";
import { enqueueEmail } from "@/lib/email/outbox";
import {
  buildCreatorReminderTeamEmail,
  creatorReminderEmailMessageKey,
} from "@/lib/email/creator-reminders";
import {
  excludeSubjectEmail,
  resolveReminderTeam,
} from "@/lib/org/reminder-team";
import { isReminderEmailDue, utcCalendarDate } from "@/lib/org/creator-reminders";

export const CREATOR_REMINDER_EMAILS_PER_RUN_CAP = 500;

export interface CreatorReminderEmailSummary {
  teamEmails: number;
  reminders: number;
}

export async function runCreatorReminderEmails(
  now: Date = new Date(),
): Promise<CreatorReminderEmailSummary> {
  const today = utcCalendarDate(now);
  let teamEmails = 0;

  const rows = await prisma.creatorReminder.findMany({
    where: { doneAt: null, dueOn: today },
    select: {
      id: true,
      dueOn: true,
      body: true,
      doneAt: true,
      membership: {
        select: {
          brandId: true,
          creatorId: true,
          creator: { select: { email: true, name: true } },
        },
      },
    },
  });

  const teamCache = new Map<string, Awaited<ReturnType<typeof resolveReminderTeam>>>();
  let reminders = 0;

  for (const row of rows) {
    if (teamEmails >= CREATOR_REMINDER_EMAILS_PER_RUN_CAP) break;
    if (!isReminderEmailDue(row, today)) continue;

    const brandId = row.membership.brandId;
    const creatorId = row.membership.creatorId;
    let team = teamCache.get(brandId);
    if (!team) {
      team = await resolveReminderTeam(prisma, brandId);
      teamCache.set(brandId, team);
    }
    const recipients = excludeSubjectEmail(team.members, row.membership.creator.email).filter(
      (m) => m.userId !== creatorId,
    );
    if (recipients.length === 0) continue;

    reminders += 1;
    for (const recipient of recipients) {
      if (teamEmails >= CREATOR_REMINDER_EMAILS_PER_RUN_CAP) break;
      const { subject, html } = buildCreatorReminderTeamEmail({
        recipientName: recipient.name,
        creatorName: row.membership.creator.name,
        body: row.body,
        dueOn: row.dueOn,
        orgName: team.orgName,
        orgKind: team.orgKind,
        creatorId,
      });
      const result = await enqueueEmail({
        messageKey: creatorReminderEmailMessageKey(row.id, row.dueOn, recipient.email),
        to: recipient.email,
        subject,
        html,
        costOwnerUserId: brandId,
      });
      if (!result.deduped) teamEmails += 1;
    }
  }

  return { teamEmails, reminders };
}
