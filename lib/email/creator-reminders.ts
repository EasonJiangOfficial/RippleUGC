/**
 * Team email for a per-creator manager reminder that is due today.
 * Pure builder — the worker enqueues through the durable outbox.
 */
import { emailShell, emailButton } from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";
import { appUrl } from "@/lib/email/app-url";
import { normaliseEmail } from "@/lib/email/outbox";
import type { ReminderOrgKind } from "@/lib/org/reminder-team";

function firstName(name: string | null): string {
  return name?.trim().split(/\s+/)[0] || "there";
}

export function creatorReminderEmailMessageKey(
  reminderId: string,
  dueOn: string,
  email: string,
): string {
  return `creator-reminder:${reminderId}:${dueOn}:${normaliseEmail(email)}`;
}

export interface CreatorReminderTeamEmail {
  recipientName: string | null;
  creatorName: string | null;
  body: string;
  dueOn: string;
  orgName: string;
  orgKind: ReminderOrgKind;
  creatorId: string;
}

export function creatorReminderHref(orgKind: ReminderOrgKind, creatorId: string): string {
  const base = orgKind === "COMMUNITY" ? "/community/creators" : "/brand/creators";
  return `${appUrl()}${base}/${encodeURIComponent(creatorId)}`;
}

export function buildCreatorReminderTeamEmail(p: CreatorReminderTeamEmail): {
  subject: string;
  html: string;
} {
  const who = firstName(p.creatorName) || "a creator";
  const href = creatorReminderHref(p.orgKind, p.creatorId);
  const inner = [
    `<p>Hi ${escapeHtml(firstName(p.recipientName))},</p>`,
    `<p>A reminder on <strong>${escapeHtml(p.orgName)}</strong> is due today for <strong>${escapeHtml(who)}</strong>:</p>`,
    `<p style="font-size:18px;font-weight:600;margin:12px 0 4px;white-space:pre-wrap;">${escapeHtml(p.body)}</p>`,
    `<p style="color:#6b7280;margin:0 0 16px;">Due ${escapeHtml(p.dueOn)}</p>`,
    emailButton(href, "Open reminder"),
  ].join("");
  return {
    subject: `Reminder today: ${who}`,
    html: emailShell(inner),
  };
}
