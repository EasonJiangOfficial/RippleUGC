/**
 * Referral program email alerts — referrer earnings and admin fraud review.
 */
import { prisma } from "@/lib/prisma";
import { enqueueEmail, normaliseEmail } from "@/lib/email/outbox";
import {
  EMAIL_BRAND,
  emailShell,
  emailEyebrow,
  emailHeading,
  emailButton,
} from "@/lib/email/brand";
import { adminRecipients } from "@/lib/admin-recipients";
import { appUrl } from "@/lib/email/app-url";

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatUsd(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

async function shouldSendEarningsEmail(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, emailOnEarnings: true, emailDeliveryStatus: true },
  });
  if (!user?.email) return null;
  if (!user.emailOnEarnings) return null;
  if (user.emailDeliveryStatus && user.emailDeliveryStatus !== "ok") {
    return null;
  }
  return normaliseEmail(user.email);
}

/** Notify referrer that a referred creator converted and commission was earned. */
export async function sendReferrerConversionEmail(
  referrerId: string,
  amountCents: number,
  referredMaskedEmail: string,
): Promise<void> {
  const to = await shouldSendEarningsEmail(referrerId);
  if (!to) return;

  const referralsUrl = `${appUrl()}/referrals`;
  const amount = formatUsd(amountCents);
  const subject = `You earned ${amount} from a referral`;
  const html = emailShell(
    `${emailEyebrow("Referrals")}
     ${emailHeading("New referral conversion")}
     <p style="color:${EMAIL_BRAND.body};margin:0 0 16px;line-height:1.55;font-size:15px;">
       A creator you referred (<strong>${esc(referredMaskedEmail)}</strong>) subscribed.
       <strong style="color:${EMAIL_BRAND.ink};">${esc(amount)}</strong> was added to your referral balance.
     </p>
     ${emailButton(esc(referralsUrl), "View referrals")}
     <p style="color:${EMAIL_BRAND.faint};font-size:12px;margin-top:24px;line-height:1.5;">
       You're receiving this because earnings emails are enabled.
       <a href="${esc(`${appUrl()}/settings`)}" style="color:${EMAIL_BRAND.body};text-decoration:underline;">Manage email preferences</a>.
     </p>`,
    560,
  );

  await enqueueEmail({
    messageKey: `referral-conversion:${referrerId}:${referredMaskedEmail}:${amountCents}`,
    to,
    subject,
    html,
  });
}

/** Alert admins about a suspicious referral conversion pending manual review. */
export async function sendReferralSuspiciousAlertEmail(
  attributionId: string,
  flags: string[],
  summary: string,
): Promise<void> {
  const recipients = await adminRecipients();
  if (!recipients.length) return;

  const adminUrl = `${appUrl()}/admin?tab=referrals`;
  const subject = `[Referral review] Suspicious conversion — ${attributionId.slice(0, 8)}`;
  const flagsHtml = flags.length
    ? `<ul style="margin:12px 0;padding-left:20px;color:${EMAIL_BRAND.body};">${flags.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>`
    : "";

  const body = `
    <p style="color:${EMAIL_BRAND.body};margin:0 0 12px;line-height:1.55;font-size:15px;">${esc(summary)}</p>
    <p style="color:${EMAIL_BRAND.faint};margin:0 0 8px;font-size:13px;">Attribution: <code>${esc(attributionId)}</code></p>
    ${flagsHtml}
    ${emailButton(esc(adminUrl), "Review in admin")}
  `;

  await Promise.all(
    recipients.map((to) =>
      enqueueEmail({
        messageKey: `referral-suspicious:${attributionId}:${to}`,
        to,
        subject,
        html: emailShell(`${emailEyebrow("Ops")}${emailHeading("Referral needs review")}${body}`, 640),
      }),
    ),
  );
}

/** Notify creator that a referral withdrawal was paid via Stripe Connect. */
export async function sendReferralWithdrawalPaidEmail(
  userId: string,
  amountCents: number,
): Promise<void> {
  const to = await shouldSendEarningsEmail(userId);
  if (!to) return;

  const referralsUrl = `${appUrl()}/referrals`;
  const amount = formatUsd(amountCents);
  const subject = `Referral payout sent — ${amount}`;
  const html = emailShell(
    `${emailEyebrow("Referrals")}
     ${emailHeading("Withdrawal sent")}
     <p style="color:${EMAIL_BRAND.body};margin:0 0 16px;line-height:1.55;font-size:15px;">
       Your referral withdrawal of <strong style="color:${EMAIL_BRAND.ink};">${esc(amount)}</strong>
       was sent to your connected payout account.
     </p>
     ${emailButton(esc(referralsUrl), "View referrals")}
     <p style="color:${EMAIL_BRAND.faint};font-size:12px;margin-top:24px;line-height:1.5;">
       You're receiving this because earnings emails are enabled.
       <a href="${esc(`${appUrl()}/settings`)}" style="color:${EMAIL_BRAND.body};text-decoration:underline;">Manage email preferences</a>.
     </p>`,
    560,
  );

  await enqueueEmail({
    messageKey: `referral-withdrawal-paid:${userId}:${amountCents}`,
    to,
    subject,
    html,
  });
}
