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

// ─── Daily manager sweep (time-based: overdue + inactive) ───────────────────
// (The legacy leader digest of routine completions was replaced by the instant
//  per-step manager completion emails below — the sweep now only surfaces the
//  time-based states a click can't trigger.)

export interface ManagerOverdueEmail {
  /** The manager being emailed (owner OR an opted-in team member). */
  recipientName: string | null;
  memberName: string | null;
  stepTitle: string;
  communityName: string;
  dueDate: Date;
}

/** Manager: a member has fallen behind on a roadmap step (one per step, no grace). */
export function buildManagerOverdue(p: ManagerOverdueEmail): {
  subject: string;
  html: string;
} {
  const inner = [
    `<p>Hi ${escapeHtml(firstName(p.recipientName))},</p>`,
    `<p><strong>${escapeHtml(firstName(p.memberName))}</strong> has fallen behind on the <strong>${escapeHtml(p.communityName)}</strong> roadmap:</p>`,
    `<p style="font-size:18px;font-weight:600;margin:12px 0 4px;">${escapeHtml(p.stepTitle)}</p>`,
    `<p style="color:#b91c1c;margin:0 0 16px;">Was due ${escapeHtml(fmtDate(p.dueDate))}</p>`,
    emailButton(`${appUrl()}/community/dashboard`, "View progress"),
  ].join("");
  return {
    subject: `${firstName(p.memberName)} is behind on “${p.stepTitle}”`,
    html: emailShell(inner),
  };
}

export interface ManagerInactiveEmail {
  /** The manager being emailed (owner OR an opted-in team member). */
  recipientName: string | null;
  memberName: string | null;
  communityName: string;
  daysInactive: number;
}

/** Manager: a member has made no roadmap progress in a while (still has steps left). */
export function buildManagerInactive(p: ManagerInactiveEmail): {
  subject: string;
  html: string;
} {
  const inner = [
    `<p>Hi ${escapeHtml(firstName(p.recipientName))},</p>`,
    `<p><strong>${escapeHtml(firstName(p.memberName))}</strong> hasn't made any progress on the <strong>${escapeHtml(p.communityName)}</strong> roadmap in <strong>${p.daysInactive} days</strong>, and still has steps left to complete.</p>`,
    `<p style="color:#6b7280;margin:0 0 16px;">A quick nudge might help them get back on track.</p>`,
    emailButton(`${appUrl()}/community/dashboard`, "View progress"),
  ].join("");
  return {
    subject: `${firstName(p.memberName)} has gone quiet on the roadmap`,
    html: emailShell(inner),
  };
}

// ─── Instant completion emails ──────────────────────────────────────────────

export interface StepCompletionEmail {
  memberName: string | null;
  stepTitle: string;
  communityName: string;
  /**
   * Who actually completed it. null (the default) = the member did it
   * themselves — the ORIGINAL self-congratulation copy. Non-null = a
   * leader/coach marked it done on the member's behalf (added with leader
   * check-off, 2026-08-15) — this must NEVER read as if the member acted;
   * see the Codex finding it fixes: the notification used to fire as though
   * the member had completed it regardless of who actually did.
   */
  completedByName?: string | null;
}

/** Client: encouragement when THEY complete a step — or, if a leader marked
 *  it done for them, a DIFFERENT message that names the leader rather than
 *  congratulating the member for something they didn't do. Never suppressed
 *  outright: a coach's action is still worth telling the member about. */
export function buildStepCompletedClient(p: StepCompletionEmail): {
  subject: string;
  html: string;
} {
  if (p.completedByName) {
    const inner = [
      `<p>Hi ${escapeHtml(firstName(p.memberName))},</p>`,
      `<p><strong>${escapeHtml(firstName(p.completedByName))}</strong> marked a step complete for you on your <strong>${escapeHtml(p.communityName)}</strong> roadmap:</p>`,
      `<p style="font-size:18px;font-weight:600;margin:12px 0 16px;">✓ ${escapeHtml(p.stepTitle)}</p>`,
      `<p style="color:#6b7280;margin:0 0 16px;">Keep the momentum going.</p>`,
      emailButton(`${appUrl()}/dashboard`, "See what's next"),
    ].join("");
    return { subject: `Marked complete: ${p.stepTitle}`, html: emailShell(inner) };
  }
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

/** Manager: a member completed a step — or, if a leader marked it done for
 *  the member, says so explicitly rather than crediting the member with
 *  progress they didn't make. */
export function buildStepCompletedManager(p: ManagerCompletionEmail): {
  subject: string;
  html: string;
} {
  if (p.completedByName) {
    const inner = [
      `<p>Hi ${escapeHtml(firstName(p.recipientName))},</p>`,
      `<p><strong>${escapeHtml(firstName(p.completedByName))}</strong> marked a roadmap step complete for <strong>${escapeHtml(firstName(p.memberName))}</strong> in <strong>${escapeHtml(p.communityName)}</strong>:</p>`,
      `<p style="font-size:18px;font-weight:600;margin:12px 0 16px;">✓ ${escapeHtml(p.stepTitle)}</p>`,
      emailButton(`${appUrl()}/community/dashboard`, "View progress"),
    ].join("");
    return {
      subject: `${firstName(p.completedByName)} marked “${p.stepTitle}” complete for ${firstName(p.memberName)}`,
      html: emailShell(inner),
    };
  }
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
  /** See {@link StepCompletionEmail.completedByName} — same rule, same reason. */
  completedByName?: string | null;
}

/** Client: finished the ENTIRE roadmap — celebrate. Or, if a leader's action
 *  completed the final step, credit the leader rather than implying the
 *  member drove the finish themselves. */
export function buildRoadmapCompletedClient(p: RoadmapDoneClient): {
  subject: string;
  html: string;
} {
  if (p.completedByName) {
    const inner = [
      `<p style="font-size:20px;font-weight:700;margin:0 0 8px;">🎉 Roadmap complete, ${escapeHtml(firstName(p.memberName))}!</p>`,
      `<p><strong>${escapeHtml(firstName(p.completedByName))}</strong> just marked your final step complete — every step of your <strong>${escapeHtml(p.communityName)}</strong> roadmap is now done. That's the whole journey, congratulations.</p>`,
      `<div style="margin-top:16px;">${emailButton(`${appUrl()}/dashboard`, "Open your dashboard")}</div>`,
    ].join("");
    return { subject: `🎉 Your ${p.communityName} roadmap is complete!`, html: emailShell(inner) };
  }
  const inner = [
    `<p style="font-size:20px;font-weight:700;margin:0 0 8px;">🎉 You did it, ${escapeHtml(firstName(p.memberName))}!</p>`,
    `<p>You've completed <strong>every step</strong> of your <strong>${escapeHtml(p.communityName)}</strong> roadmap. That's the whole journey, congratulations.</p>`,
    `<div style="margin-top:16px;">${emailButton(`${appUrl()}/dashboard`, "Open your dashboard")}</div>`,
  ].join("");
  return { subject: `🎉 You finished the ${p.communityName} roadmap!`, html: emailShell(inner) };
}

export interface RoadmapDoneManager extends RoadmapDoneClient {
  /** The manager being emailed (owner OR an opted-in team member) — greet THEM. */
  recipientName: string | null;
}

/** Manager: a member finished the entire roadmap — or a leader's own
 *  completion of the final step did, credited accordingly. */
export function buildRoadmapCompletedManager(p: RoadmapDoneManager): {
  subject: string;
  html: string;
} {
  if (p.completedByName) {
    const inner = [
      `<p>Hi ${escapeHtml(firstName(p.recipientName))},</p>`,
      `<p style="font-size:18px;font-weight:600;margin:12px 0 8px;">🎉 ${escapeHtml(firstName(p.completedByName))} marked ${escapeHtml(firstName(p.memberName))}'s final step complete — the whole roadmap is done!</p>`,
      `<p>Every step on the <strong>${escapeHtml(p.communityName)}</strong> roadmap is complete.</p>`,
      `<div style="margin-top:16px;">${emailButton(`${appUrl()}/community/dashboard`, "View progress")}</div>`,
    ].join("");
    return {
      subject: `🎉 ${firstName(p.memberName)}'s roadmap is complete`,
      html: emailShell(inner),
    };
  }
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
