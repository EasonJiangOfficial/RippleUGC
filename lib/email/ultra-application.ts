/**
 * Ultra in-app application emails — received confirmation + admin decisions.
 */
import { enqueueEmail } from "@/lib/email/outbox";
import {
  EMAIL_BRAND,
  emailShell,
  emailEyebrow,
  emailHeading,
  emailParagraph,
  emailButton,
  emailFootnote,
} from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";
import { appUrl } from "@/lib/email/app-url";

function firstName(name: string | null): string {
  return name?.trim().split(/\s+/)[0] || "there";
}

export function buildUltraApplicationReceivedEmail(input: {
  creatorName: string | null;
}): { subject: string; html: string } {
  const inner = [
    emailEyebrow("Ripple Ultra"),
    emailHeading("Application received"),
    emailParagraph(
      `Hi ${escapeHtml(firstName(input.creatorName))}, thanks for applying to Ripple Ultra. Our team is reviewing your application and will email you when there's an update.`,
    ),
    emailParagraph(
      "Ultra is our managed tier — dedicated VA support, daily scripts, and hands-on posting coordination.",
    ),
    emailButton(`${appUrl()}/dashboard/ultra`, "View application status"),
    emailFootnote(
      "Questions? Reply to this email or contact support@rippleugc.com.",
    ),
  ].join("");
  return {
    subject: "We received your Ultra application",
    html: emailShell(inner),
  };
}

export function ultraApplicationReceivedMessageKey(userId: string): string {
  return `ultra-application-received:${userId}`;
}

export type UltraApplicationDecision = "APPROVED" | "REJECTED" | "WAITLISTED";

export interface UltraApplicationEmailContent {
  creatorName: string | null;
  decision: UltraApplicationDecision;
}

export function ultraApplicationDayKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10).replace(/-/g, "");
}

export function ultraApplicationMessageKey(
  userId: string,
  decision: UltraApplicationDecision,
  dayKey: string,
): string {
  return `ultra-application:${decision.toLowerCase()}:${userId}:${dayKey}`;
}

export function buildUltraApplicationEmail(
  content: UltraApplicationEmailContent,
): { subject: string; html: string } {
  const hi = escapeHtml(firstName(content.creatorName));
  const dashboardUrl = `${appUrl()}/dashboard`;

  if (content.decision === "APPROVED") {
    return {
      subject: "Welcome to Ripple Ultra",
      html: emailShell(
        `${emailEyebrow("Ripple Ultra", EMAIL_BRAND.success)}
         ${emailHeading("You're approved for Ultra")}
         ${emailParagraph(`Hi ${hi}, your Ultra managed application was approved. Your account is now on the Ultra tier — we'll pair you with a VA and brand roster shortly.`)}
         ${emailButton(dashboardUrl, "Open your dashboard")}
         ${emailFootnote("You're receiving this because you applied for Ripple Ultra managed service.")}`,
        560,
      ),
    };
  }

  if (content.decision === "WAITLISTED") {
    return {
      subject: "Ultra application — waitlisted",
      html: emailShell(
        `${emailEyebrow("Ripple Ultra", EMAIL_BRAND.warning)}
         ${emailHeading("You're on the Ultra waitlist")}
         ${emailParagraph(`Hi ${hi}, we're at capacity for new Ultra creators right now. You're on the waitlist and we'll reach out when a VA slot opens.`)}
         ${emailButton(dashboardUrl, "View your dashboard")}
         ${emailFootnote("You're receiving this because you applied for Ripple Ultra managed service.")}`,
        560,
      ),
    };
  }

  return {
    subject: "Ultra application update",
    html: emailShell(
      `${emailEyebrow("Ripple Ultra", EMAIL_BRAND.danger)}
       ${emailHeading("Ultra application not accepted")}
       ${emailParagraph(`Hi ${hi}, we weren't able to accept your Ultra application at this time. You can keep using Ripple on your current plan — reply to this email if you have questions.`)}
       ${emailButton(`${appUrl()}/pricing`, "View plans")}
       ${emailFootnote("You're receiving this because you applied for Ripple Ultra managed service.")}`,
      560,
    ),
  };
}

export interface SendUltraApplicationEmailParams {
  userId: string;
  to: string;
  creatorName: string | null;
  decision: UltraApplicationDecision;
  reviewedAt: Date;
}

export async function sendUltraApplicationEmail(
  params: SendUltraApplicationEmailParams,
): Promise<void> {
  const dayKey = ultraApplicationDayKey(params.reviewedAt);
  const { subject, html } = buildUltraApplicationEmail({
    creatorName: params.creatorName,
    decision: params.decision,
  });

  await enqueueEmail({
    messageKey: ultraApplicationMessageKey(params.userId, params.decision, dayKey),
    to: params.to,
    subject,
    html,
  });
}
