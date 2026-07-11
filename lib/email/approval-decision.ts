/**
 * Approval-decision emails to the CREATOR (Auto Feedback).
 *
 * When a brand approves or rejects a held post (Discord button, Slack button/
 * modal, or the on-site queue), the dispatcher (`handleApprovalDecision` in
 * lib/messaging/index.ts) calls `sendApprovalDecisionEmail` INSIDE the winner
 * branch of its atomic PENDING_APPROVAL → decided claim — so the email fires
 * exactly once per decision transition, never on a double click or a replayed
 * webhook (losers never reach the send).
 *
 * Delivery goes through the email OUTBOX (lib/email/outbox.ts): `enqueueEmail`
 * only inserts a row; the email-outbox worker drains it with the provider
 * chain, retries, and per-recipient suppression. A Resend outage therefore
 * never fails (or slows) the approval decision itself, and suppression of
 * bounced recipients is enforced at drain time — no pre-check needed here.
 *
 * Rendering follows the lib/email/brand.ts token system (same shell, eyebrow,
 * heading, button as every other transactional email). All user-controlled
 * strings (caption, campaign name, reject reason, decider name) are HTML-
 * escaped before hitting the body.
 */
import { prisma } from "@/lib/prisma";
import { enqueueEmail } from "@/lib/email/outbox";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";
import {
  EMAIL_BRAND,
  emailShell,
  emailEyebrow,
  emailHeading,
  emailButton,
  emailFootnote,
} from "@/lib/email/brand";

/** HTML-escape user-controlled strings (same convention as lib/notifications). */
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** First line of the caption, trimmed + capped for the email body. */
function captionFirstLine(description: string | null): string {
  const first = (description ?? "").split("\n")[0]?.trim() ?? "";
  return first.length > 140 ? `${first.slice(0, 139)}…` : first;
}

/** Title-case a platform enum value (TIKTOK → TikTok handled explicitly). */
function platformLabel(p: string): string {
  switch (p.toUpperCase()) {
    case "TIKTOK":
      return "TikTok";
    case "INSTAGRAM":
      return "Instagram";
    case "YOUTUBE":
      return "YouTube";
    default:
      return p;
  }
}

export interface ApprovalDecisionEmailContent {
  readonly postId: string;
  readonly decision: "APPROVED" | "REJECTED";
  readonly campaignName: string | null;
  /** Raw post caption — first line is rendered. */
  readonly caption: string | null;
  /** Distinct target platform enum values (may be empty for drafts). */
  readonly platforms: readonly string[];
  /** Brand's reject feedback (REJECTED only). Null ⇒ "No reason provided". */
  readonly reason: string | null;
  /** Display name of the decider (omitted from copy when automatic). */
  readonly decidedByName: string | null;
  /** True for the approval-timeout auto-decision (AUTO_APPROVE/AUTO_REJECT). */
  readonly automatic: boolean;
  /**
   * True only when the post is genuinely brand-sponsored. Drives the reviewer
   * footnote: a brand-sponsored post was reviewed by "a brand"; an ULTRA
   * creator's own / community post was reviewed by "your Ripple team" (the VA).
   */
  readonly hasBrand: boolean;
}

/** Who reviewed the post, for the closing footnote copy. */
function reviewerFootnote(hasBrand: boolean): string {
  const reviewer = hasBrand ? "a brand" : "your Ripple team";
  return `You're receiving this because ${reviewer} reviewed a post you scheduled through RippleUGC.`;
}

/** Small muted "details" line: campaign · caption · platforms. */
function detailsBlock(content: ApprovalDecisionEmailContent): string {
  const rows: string[] = [];
  if (content.campaignName) {
    rows.push(
      `<tr><td style="padding:4px 0;color:${EMAIL_BRAND.faint};font-size:13px;width:90px;">Campaign</td><td style="padding:4px 0;color:${EMAIL_BRAND.ink};font-size:13px;font-weight:500;">${esc(content.campaignName)}</td></tr>`,
    );
  }
  const caption = captionFirstLine(content.caption);
  if (caption) {
    rows.push(
      `<tr><td style="padding:4px 0;color:${EMAIL_BRAND.faint};font-size:13px;width:90px;">Post</td><td style="padding:4px 0;color:${EMAIL_BRAND.ink};font-size:13px;">${esc(caption)}</td></tr>`,
    );
  }
  if (content.platforms.length > 0) {
    rows.push(
      `<tr><td style="padding:4px 0;color:${EMAIL_BRAND.faint};font-size:13px;width:90px;">Platforms</td><td style="padding:4px 0;color:${EMAIL_BRAND.ink};font-size:13px;">${esc(content.platforms.map(platformLabel).join(", "))}</td></tr>`,
    );
  }
  if (rows.length === 0) return "";
  return `<table style="width:100%;border-collapse:collapse;background:${EMAIL_BRAND.surface};border:1px solid ${EMAIL_BRAND.border};border-radius:8px;margin:0 0 16px;padding:0;"><tbody><tr><td style="padding:12px 16px;"><table style="width:100%;border-collapse:collapse;"><tbody>${rows.join("")}</tbody></table></td></tr></tbody></table>`;
}

/**
 * The reviewer's reason, in a quoted block — or the explicit "No reason
 * provided". The heading matches WHO reviewed: a brand-sponsored post shows
 * "Brand feedback"; an ULTRA creator's own / community post shows "Ripple team
 * feedback" (the VA reviewed it, not a brand) — kept in lockstep with the
 * reviewer footnote.
 */
function reasonBlock(reason: string | null, hasBrand: boolean): string {
  const heading = hasBrand ? "Brand feedback" : "Ripple team feedback";
  const inner = reason
    ? `<p style="margin:0;color:${EMAIL_BRAND.ink};font-size:14px;line-height:1.55;white-space:pre-wrap;">${esc(reason)}</p>`
    : `<p style="margin:0;color:${EMAIL_BRAND.faint};font-size:14px;line-height:1.55;font-style:italic;">No reason provided</p>`;
  return `<div style="border-left:3px solid ${EMAIL_BRAND.danger};background:${EMAIL_BRAND.surface};padding:12px 16px;border-radius:0 8px 8px 0;margin:0 0 16px;"><p style="margin:0 0 6px;color:${EMAIL_BRAND.faint};font-size:12px;font-weight:600;letter-spacing:0.5px;text-transform:uppercase;">${heading}</p>${inner}</div>`;
}

/**
 * Build the subject + HTML for a decision email. Pure — unit-testable without
 * a database. `${NEXTAUTH_URL}/posts/{id}` is the creator-facing deep link.
 */
export function buildApprovalDecisionEmail(
  content: ApprovalDecisionEmailContent,
): { subject: string; html: string } {
  const baseUrl = process.env.NEXTAUTH_URL ?? "";
  const postUrl = `${baseUrl}/posts/${content.postId}`;
  const inCampaign = content.campaignName
    ? ` in "${esc(content.campaignName)}"`
    : "";
  const byName = content.decidedByName ? ` by ${esc(content.decidedByName)}` : "";

  if (content.decision === "APPROVED") {
    const lead = content.automatic
      ? `Your post${inCampaign} was automatically approved after the review window. It will publish as scheduled.`
      : `Your post${inCampaign} was approved${byName}. It will publish as scheduled.`;
    return {
      subject: "Your post was approved ✅",
      html: emailShell(
        `${emailEyebrow()}
         ${emailHeading("Your post was approved")}
         <p style="color:${EMAIL_BRAND.body};margin:0 0 16px;line-height:1.55;font-size:15px;">${lead}</p>
         ${detailsBlock(content)}
         ${emailButton(esc(postUrl), "View post in RippleUGC")}
         ${emailFootnote(reviewerFootnote(content.hasBrand))}`,
        560,
      ),
    };
  }

  const lead = content.automatic
    ? `Your post${inCampaign} was automatically rejected after the review window. It will not be published.`
    : `Your post${inCampaign} was rejected${byName}. It will not be published. Review the feedback below, update your video or caption, and re-queue it.`;
  return {
    subject: "Your post needs changes",
    html: emailShell(
      `${emailEyebrow("RippleUGC", EMAIL_BRAND.danger)}
       ${emailHeading("Your post needs changes")}
       <p style="color:${EMAIL_BRAND.body};margin:0 0 16px;line-height:1.55;font-size:15px;">${lead}</p>
       ${reasonBlock(content.reason, content.hasBrand)}
       ${detailsBlock(content)}
       ${emailButton(esc(postUrl), "View feedback in RippleUGC")}
       ${emailFootnote(reviewerFootnote(content.hasBrand))}`,
      560,
    ),
  };
}

export interface SendApprovalDecisionEmailParams {
  readonly postId: string;
  readonly decision: "APPROVED" | "REJECTED";
  readonly reason?: string | null;
  readonly decidedByName?: string | null;
  readonly automatic?: boolean;
  /**
   * The decision timestamp minted by the atomic-claim winner. Keys the outbox
   * row (`approval-decision:{postId}:{decision}:{ms}`) so the SAME transition
   * can never enqueue twice, while a later re-queue → re-decide cycle of the
   * same post still gets its own email.
   */
  readonly decidedAt: Date;
}

/**
 * Load the post's creator/campaign/targets and enqueue the decision email.
 * Resolves on outbox enqueue, NOT delivery. Throws only on enqueue failure —
 * the dispatcher catches and logs so an email problem never fails the
 * decision. Skips silently when the post or its creator email is missing.
 */
export async function sendApprovalDecisionEmail(
  params: SendApprovalDecisionEmailParams,
): Promise<void> {
  const post = await prisma.scheduledPost.findUnique({
    where: { id: params.postId },
    select: {
      id: true,
      description: true,
      user: { select: { email: true } },
      // brandId + brand.orgType feed isBrandSponsoredCampaign so the reviewer
      // footnote says "a brand" only for a genuine brand-sponsored post.
      campaign: {
        select: {
          name: true,
          brandId: true,
          brand: { select: { orgType: true } },
        },
      },
      targets: {
        select: { connectedAccount: { select: { platform: true } } },
      },
    },
  });
  const to = post?.user?.email;
  if (!post || !to) {
    console.warn(
      `[email/approval-decision] no recipient for post ${params.postId} — skipping decision email`,
    );
    return;
  }

  const platforms = [
    ...new Set(
      post.targets
        .map((t) => String(t.connectedAccount?.platform ?? ""))
        .filter((p) => p.length > 0),
    ),
  ];

  const { subject, html } = buildApprovalDecisionEmail({
    postId: post.id,
    decision: params.decision,
    campaignName: post.campaign?.name ?? null,
    caption: post.description,
    platforms,
    reason: params.decision === "REJECTED" ? (params.reason ?? null) : null,
    decidedByName: params.decidedByName ?? null,
    automatic: params.automatic ?? false,
    hasBrand: isBrandSponsoredCampaign(post.campaign),
  });

  await enqueueEmail({
    messageKey: `approval-decision:${post.id}:${params.decision}:${params.decidedAt.getTime()}`,
    to,
    subject,
    html,
  });
}
