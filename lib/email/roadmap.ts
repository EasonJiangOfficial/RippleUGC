/**
 * Community roadmap email templates: member due-day reminder + overdue nudge,
 * and the leader's once-daily digest (completions + overdue). Pure builders
 * returning { subject, html } via the shared emailShell — the worker enqueues
 * them through the durable outbox. See worker/roadmap-reminder-emails.ts.
 */
import { emailShell, emailButton } from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";
// Always-absolute base URL — these emails are enqueued by the worker AND the
// app, on replicas that may lack NEXT_PUBLIC_APP_URL (see [[email-links-must-be-absolute]]).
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
    emailButton(`${appUrl()}/dashboard`, "Open your roadmap"),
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
    emailButton(`${appUrl()}/dashboard`, "Catch up now"),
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
    `<div style="margin-top:16px;">${emailButton(`${appUrl()}/community/dashboard`, "View community progress")}</div>`,
  );

  return {
    subject: `${p.communityName} roadmap — daily update`,
    html: emailShell(parts.join("")),
  };
}

// ─── Instant completion emails ──────────────────────────────────────────────

export interface StepCompletionEmail {
  memberName: string | null;
  stepTitle: string;
  communityName: string;
}

/** Client: encouragement when THEY complete a step. */
export function buildStepCompletedClient(p: StepCompletionEmail): {
  subject: string;
  html: string;
} {
  const inner = [
    `<p>Nice work, ${escapeHtml(firstName(p.memberName))} 🎯</p>`,
    `<p>You just completed a step on your <strong>${escapeHtml(p.communityName)}</strong> roadmap:</p>`,
    `<p style="font-size:18px;font-weight:600;margin:12px 0 16px;">✓ ${escapeHtml(p.stepTitle)}</p>`,
    `<p style="color:#6b7280;margin:0 0 16px;">Keep the momentum going.</p>`,
    emailButton(`${appUrl()}/dashboard`, "See what's next"),
  ].join("");
  return { subject: `Done: ${p.stepTitle}`, html: emailShell(inner) };
}

export interface ManagerCompletionEmail extends StepCompletionEmail {
  /** The manager being emailed (owner OR an opted-in team member) — greet
   * THEM, not the community leader, since team members receive this too. */
  recipientName: string | null;
}

/** Manager: a member completed a step. */
export function buildStepCompletedManager(p: ManagerCompletionEmail): {
  subject: string;
  html: string;
} {
  const inner = [
    `<p>Hi ${escapeHtml(firstName(p.recipientName))},</p>`,
    `<p><strong>${escapeHtml(firstName(p.memberName))}</strong> just completed a roadmap step in <strong>${escapeHtml(p.communityName)}</strong>:</p>`,
    `<p style="font-size:18px;font-weight:600;margin:12px 0 16px;">✓ ${escapeHtml(p.stepTitle)}</p>`,
    emailButton(`${appUrl()}/community/dashboard`, "View progress"),
  ].join("");
  return {
    subject: `${firstName(p.memberName)} completed “${p.stepTitle}”`,
    html: emailShell(inner),
  };
}

export interface RoadmapDoneClient {
  memberName: string | null;
  communityName: string;
}

/** Client: finished the ENTIRE roadmap — celebrate. */
export function buildRoadmapCompletedClient(p: RoadmapDoneClient): {
  subject: string;
  html: string;
} {
  const inner = [
    `<p style="font-size:20px;font-weight:700;margin:0 0 8px;">🎉 You did it, ${escapeHtml(firstName(p.memberName))}!</p>`,
    `<p>You've completed <strong>every step</strong> of your <strong>${escapeHtml(p.communityName)}</strong> roadmap. That's the whole journey — congratulations.</p>`,
    `<div style="margin-top:16px;">${emailButton(`${appUrl()}/dashboard`, "Open your dashboard")}</div>`,
  ].join("");
  return { subject: `🎉 You finished the ${p.communityName} roadmap!`, html: emailShell(inner) };
}

export interface RoadmapDoneManager extends RoadmapDoneClient {
  /** The manager being emailed (owner OR an opted-in team member) — greet THEM. */
  recipientName: string | null;
}

/** Manager: a member finished the entire roadmap. */
export function buildRoadmapCompletedManager(p: RoadmapDoneManager): {
  subject: string;
  html: string;
} {
  const inner = [
    `<p>Hi ${escapeHtml(firstName(p.recipientName))},</p>`,
    `<p style="font-size:18px;font-weight:600;margin:12px 0 8px;">🎉 ${escapeHtml(firstName(p.memberName))} finished the whole roadmap!</p>`,
    `<p>Every step on the <strong>${escapeHtml(p.communityName)}</strong> roadmap is complete.</p>`,
    `<div style="margin-top:16px;">${emailButton(`${appUrl()}/community/dashboard`, "View progress")}</div>`,
  ].join("");
  return {
    subject: `🎉 ${firstName(p.memberName)} completed the roadmap`,
    html: emailShell(inner),
  };
}
