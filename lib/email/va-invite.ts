/**
 * Ultra VA invite email — magic link for a creator-invited virtual assistant.
 */
import {
  emailShell,
  emailEyebrow,
  emailHeading,
  emailParagraph,
  emailButton,
  emailFootnote,
} from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";
import { appUrl } from "@/lib/email/app-url";

export interface VaInviteEmailInput {
  creatorName: string | null;
  acceptUrl: string;
  expiresAt: Date;
}

export function buildVaInviteEmail(input: VaInviteEmailInput): {
  subject: string;
  html: string;
} {
  const creatorLabel = escapeHtml(input.creatorName?.trim() || "a Ripple Ultra creator");
  const expiresLabel = input.expiresAt.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  const inner = [
    emailEyebrow("Ripple Ultra"),
    emailHeading("You're invited as a Virtual Assistant"),
    emailParagraph(
      `${creatorLabel} invited you to manage their posting and warmup schedule on RippleUGC as their dedicated VA.`,
    ),
    emailParagraph(
      "Accept the invite with the email address this message was sent to. You'll manage up to three creators' schedules from the VA workspace.",
    ),
    emailButton(input.acceptUrl, "Accept invite"),
    emailFootnote(`This invite expires on ${expiresLabel}. If you weren't expecting this, you can ignore this email.`),
  ].join("");
  return {
    subject: `${creatorLabel} invited you to be their VA on RippleUGC`,
    html: emailShell(inner),
  };
}

export function vaInviteMessageKey(inviteId: string): string {
  return `va-invite:${inviteId}`;
}

export function vaInviteAcceptUrl(token: string): string {
  // Top-level accept page (NOT under /va/* — the confined VA workspace would
  // bounce the not-yet-VA recipient before they could accept; Inc 9).
  return `${appUrl()}/va-invite/${encodeURIComponent(token)}`;
}
