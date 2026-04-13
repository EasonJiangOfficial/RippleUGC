import { prisma } from "@/lib/prisma";
import { Resend } from "resend";

let _resend: Resend | null = null;
function getResend(): Resend {
  if (!_resend) {
    if (!process.env.RESEND_API_KEY) {
      throw new Error("RESEND_API_KEY environment variable is not set");
    }
    _resend = new Resend(process.env.RESEND_API_KEY);
  }
  return _resend;
}

const fromAddress =
  process.env.RESEND_FROM ?? "RippleUGC <noreply@rippleugc.com>";

interface CreateNotificationParams {
  userId: string;
  type: string;
  title: string;
  body: string;
  linkUrl?: string;
}

/**
 * Result of attempting to create a notification. Notifications are
 * best-effort by design — callers should NOT fail their own flow on
 * `ok === false`. The return value exists so callers (and monitoring)
 * can see when delivery silently failed instead of everything appearing
 * to succeed.
 *
 * `ok === true`  → DB row was created (email may or may not have sent;
 *                  check `emailError`).
 * `ok === false` → DB write itself failed; the notification was NOT
 *                  persisted. `error` has the reason.
 */
export interface NotificationResult {
  ok: boolean;
  notificationId?: string;
  error?: string;
  emailError?: string;
}

export async function createNotification(
  params: CreateNotificationParams,
): Promise<NotificationResult> {
  const { userId, type, title, body, linkUrl } = params;

  let notificationId: string | undefined;
  try {
    const created = await prisma.notification.create({
      data: { userId, type, title, body, linkUrl },
      select: { id: true },
    });
    notificationId = created.id;
  } catch (err) {
    // Visible failure — log type + userId but NEVER the body (may contain PII).
    const message = err instanceof Error ? err.message : "unknown error";
    console.error(
      `[notification-service] DB write failed type=${type} userId=${userId} err=${message}`,
    );
    return { ok: false, error: message };
  }

  // Send email notification (best-effort, never crash the caller).
  let emailError: string | undefined;
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (user?.email) {
      await sendNotificationEmail(user.email, title, body, linkUrl);
    }
  } catch (emailErr) {
    emailError =
      emailErr instanceof Error ? emailErr.message : "unknown error";
    console.error(
      `[notification-service] Email send failed type=${type} userId=${userId} err=${emailError}`,
    );
  }

  return {
    ok: true,
    notificationId,
    ...(emailError ? { emailError } : {}),
  };
}

interface PayoutNotifyParams {
  userId: string;
  amount: number;
  currency?: string;
  brandName?: string;
  creatorName?: string;
  reason?: string;
  linkUrl?: string;
}

function formatAmount(amount: number, currency: string): string {
  // Use USD-style formatting for USD; otherwise append the currency code.
  if (currency === "USD") return `$${amount.toFixed(2)}`;
  return `${amount.toFixed(2)} ${currency}`;
}

export async function notifyPayoutSent(
  params: PayoutNotifyParams,
): Promise<NotificationResult> {
  const brand = params.brandName ?? "the brand";
  return createNotification({
    userId: params.userId,
    type: "PAYOUT_SENT",
    title: "Payout on the way",
    body: `Your payout of ${formatAmount(params.amount, params.currency ?? "USD")} from ${brand} is on the way!`,
    linkUrl: params.linkUrl ?? "/creator/earnings",
  });
}

export async function notifyPayoutConfirmed(
  params: PayoutNotifyParams,
): Promise<NotificationResult> {
  const brand = params.brandName ?? "the brand";
  return createNotification({
    userId: params.userId,
    type: "PAYOUT_CONFIRMED",
    title: "Payout delivered",
    body: `Your payout of ${formatAmount(params.amount, params.currency ?? "USD")} from ${brand} has been delivered.`,
    linkUrl: params.linkUrl ?? "/creator/earnings",
  });
}

export async function notifyPayoutFailed(
  params: PayoutNotifyParams,
): Promise<NotificationResult> {
  const creator = params.creatorName ?? "the creator";
  const reason = params.reason ?? "Unknown error";
  return createNotification({
    userId: params.userId,
    type: "PAYOUT_FAILED",
    title: "Payout failed",
    body: `Payout to ${creator} failed: ${reason}`,
    linkUrl: params.linkUrl ?? "/brand/payments",
  });
}

async function sendNotificationEmail(
  to: string,
  subject: string,
  body: string,
  linkUrl?: string
): Promise<void> {
  const ctaHtml = linkUrl
    ? `<a href="${process.env.NEXTAUTH_URL}${linkUrl}" style="display:inline-block;margin-top:16px;padding:12px 24px;background:#7c3aed;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">View Details</a>`
    : "";

  await getResend().emails.send({
    from: fromAddress,
    to,
    subject,
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px;background:#09090b;color:#fff;border-radius:16px;">
        <h2 style="margin:0 0 8px;font-size:20px;">${subject}</h2>
        <p style="color:#a1a1aa;margin:0 0 16px;line-height:1.6;">${body}</p>
        ${ctaHtml}
        <p style="color:#52525b;font-size:13px;margin-top:24px;">You're receiving this because of activity on your RippleUGC account.</p>
      </div>
    `,
  });
}
