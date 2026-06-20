/**
 * Community roadmap email templates: member due-day reminder + overdue nudge,
 * and the leader's once-daily digest (completions + overdue). Pure builders
 * returning { subject, html } via the shared emailShell — the worker enqueues
 * them through the durable outbox. See worker/roadmap-reminder-emails.ts.
 */
import { emailShell, emailButton } from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://rippleugc.com";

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

export interface MemberStepEmail {
  memberName: string | null;
  stepTitle: string;
  communityName: string;
  dueDate: Date;
}

/** Member: a roadmap step is due TODAY. */
export function buildMemberDueReminder(p: MemberStepEmail): {
  subject: string;
  html: string;
} {
  const inner = [
    `<p>Hi ${escapeHtml(firstName(p.memberName))},</p>`,
    `<p>A step on your <strong>${escapeHtml(p.communityName)}</strong> roadmap is due today:</p>`,
    `<p style="font-size:18px;font-weight:600;margin:12px 0 4px;">${escapeHtml(p.stepTitle)}</p>`,
    `<p style="color:#6b7280;margin:0 0 16px;">Due ${escapeHtml(fmtDate(p.dueDate))}</p>`,
    emailButton(`${APP_URL}/dashboard`, "Open your roadmap"),
  ].join("");
  return { subject: `Due today: ${p.stepTitle}`, html: emailShell(inner) };
}

/** Member: a roadmap step is now OVERDUE. */
export function buildMemberOverdue(p: MemberStepEmail): {
  subject: string;
  html: string;
} {
  const inner = [
    `<p>Hi ${escapeHtml(firstName(p.memberName))},</p>`,
    `<p>You have an overdue step on your <strong>${escapeHtml(p.communityName)}</strong> roadmap:</p>`,
    `<p style="font-size:18px;font-weight:600;margin:12px 0 4px;">${escapeHtml(p.stepTitle)}</p>`,
    `<p style="color:#b91c1c;margin:0 0 16px;">Was due ${escapeHtml(fmtDate(p.dueDate))}</p>`,
    emailButton(`${APP_URL}/dashboard`, "Catch up now"),
  ].join("");
  return { subject: `Overdue: ${p.stepTitle}`, html: emailShell(inner) };
}

export interface LeaderDigest {
  leaderName: string | null;
  communityName: string;
  completions: { memberName: string | null; stepTitle: string }[];
  overdue: { memberName: string | null; stepTitle: string; dueDate: Date }[];
}

function row(label: string): string {
  return `<li style="margin:4px 0;">${escapeHtml(label)}</li>`;
}

/** Leader: once-daily digest of member completions + who's overdue. */
export function buildLeaderDigest(p: LeaderDigest): { subject: string; html: string } {
  const parts: string[] = [`<p>Hi ${escapeHtml(firstName(p.leaderName))},</p>`];

  if (p.completions.length) {
    parts.push(`<p style="font-weight:600;margin:16px 0 4px;">✅ Completed</p>`);
    parts.push(
      `<ul style="padding-left:18px;margin:0;">${p.completions
        .map((c) => row(`${firstName(c.memberName)} finished “${c.stepTitle}”`))
        .join("")}</ul>`,
    );
  }
  if (p.overdue.length) {
    parts.push(`<p style="font-weight:600;color:#b91c1c;margin:16px 0 4px;">⏰ Overdue</p>`);
    parts.push(
      `<ul style="padding-left:18px;margin:0;">${p.overdue
        .map((o) =>
          row(`${firstName(o.memberName)} — “${o.stepTitle}” (due ${fmtDate(o.dueDate)})`),
        )
        .join("")}</ul>`,
    );
  }
  parts.push(
    `<div style="margin-top:16px;">${emailButton(`${APP_URL}/community/dashboard`, "View community progress")}</div>`,
  );

  return {
    subject: `${p.communityName} roadmap — daily update`,
    html: emailShell(parts.join("")),
  };
}
