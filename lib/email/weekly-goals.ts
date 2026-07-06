import { emailShell, emailButton } from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";
import { appUrl } from "@/lib/email/app-url";

function firstName(name: string | null): string {
  return name?.trim().split(/\s+/)[0] || "there";
}

function fmtDate(d: Date): string {
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

export interface WeeklyGoalEmail {
  memberName: string | null;
  title: string;
  dueDate: Date;
}

export function buildWeeklyGoalDueReminder(p: WeeklyGoalEmail): { subject: string; html: string } {
  const inner = [
    `<p>Hi ${escapeHtml(firstName(p.memberName))},</p>`,
    `<p>One of your weekly goals is due today:</p>`,
    `<p style="font-size:18px;font-weight:600;margin:12px 0 4px;">${escapeHtml(p.title)}</p>`,
    `<p style="color:#6b7280;margin:0 0 16px;">Due ${escapeHtml(fmtDate(p.dueDate))}</p>`,
    emailButton(`${appUrl()}/dashboard`, "Open your weekly goals"),
  ].join("");
  return { subject: `Weekly goal due today: ${p.title}`, html: emailShell(inner) };
}

export function buildWeeklyGoalOverdue(p: WeeklyGoalEmail): { subject: string; html: string } {
  const inner = [
    `<p>Hi ${escapeHtml(firstName(p.memberName))},</p>`,
    `<p>You have an overdue weekly goal:</p>`,
    `<p style="font-size:18px;font-weight:600;margin:12px 0 4px;">${escapeHtml(p.title)}</p>`,
    `<p style="color:#b91c1c;margin:0 0 16px;">Was due ${escapeHtml(fmtDate(p.dueDate))}</p>`,
    emailButton(`${appUrl()}/dashboard`, "Catch up now"),
  ].join("");
  return { subject: `Weekly goal overdue: ${p.title}`, html: emailShell(inner) };
}
