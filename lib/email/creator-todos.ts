/**
 * Personal per-creator to-do email templates: member due-day reminder + overdue
 * nudge, and a manager overdue alert. Pure builders returning { subject, html }
 * via the shared emailShell — enqueued through the durable outbox by the daily
 * sweep (worker/creator-todo-reminders.ts). Links are always absolute (appUrl).
 */
import { emailShell, emailButton } from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";
import { appUrl } from "@/lib/email/app-url";

function firstName(name: string | null): string {
  return name?.trim().split(/\s+/)[0] || "there";
}

function fmtDate(d: Date): string {
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export interface TodoEmail {
  memberName: string | null;
  title: string;
  communityName: string;
  dueDate: Date;
}

/** Member: a personal to-do is due TODAY. */
export function buildTodoDueReminder(p: TodoEmail): { subject: string; html: string } {
  const inner = [
    `<p>Hi ${escapeHtml(firstName(p.memberName))},</p>`,
    `<p>A to-do from your <strong>${escapeHtml(p.communityName)}</strong> coach is due today:</p>`,
    `<p style="font-size:18px;font-weight:600;margin:12px 0 4px;">${escapeHtml(p.title)}</p>`,
    `<p style="color:#6b7280;margin:0 0 16px;">Due ${escapeHtml(fmtDate(p.dueDate))}</p>`,
    emailButton(`${appUrl()}/dashboard`, "Open your to-dos"),
  ].join("");
  return { subject: `Due today: ${p.title}`, html: emailShell(inner) };
}

/** Member: a personal to-do is now OVERDUE. */
export function buildTodoOverdue(p: TodoEmail): { subject: string; html: string } {
  const inner = [
    `<p>Hi ${escapeHtml(firstName(p.memberName))},</p>`,
    `<p>You have an overdue to-do from your <strong>${escapeHtml(p.communityName)}</strong> coach:</p>`,
    `<p style="font-size:18px;font-weight:600;margin:12px 0 4px;">${escapeHtml(p.title)}</p>`,
    `<p style="color:#b91c1c;margin:0 0 16px;">Was due ${escapeHtml(fmtDate(p.dueDate))}</p>`,
    emailButton(`${appUrl()}/dashboard`, "Catch up now"),
  ].join("");
  return { subject: `Overdue: ${p.title}`, html: emailShell(inner) };
}

export interface TodoManagerEmail extends TodoEmail {
  /** The manager being emailed (owner OR an opted-in team member). */
  recipientName: string | null;
}

/** Manager: a member has fallen behind on a personal to-do. */
export function buildTodoManagerOverdue(p: TodoManagerEmail): {
  subject: string;
  html: string;
} {
  const inner = [
    `<p>Hi ${escapeHtml(firstName(p.recipientName))},</p>`,
    `<p><strong>${escapeHtml(firstName(p.memberName))}</strong> is behind on a to-do you assigned in <strong>${escapeHtml(p.communityName)}</strong>:</p>`,
    `<p style="font-size:18px;font-weight:600;margin:12px 0 4px;">${escapeHtml(p.title)}</p>`,
    `<p style="color:#b91c1c;margin:0 0 16px;">Was due ${escapeHtml(fmtDate(p.dueDate))}</p>`,
    emailButton(`${appUrl()}/community/dashboard`, "View progress"),
  ].join("");
  return {
    subject: `${firstName(p.memberName)} is behind on “${p.title}”`,
    html: emailShell(inner),
  };
}
