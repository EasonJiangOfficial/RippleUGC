/**
 * lib/editor/withdrawal-notify.ts — TELL THE OWNER. THE SEND HALF.
 *
 * Owner, 2026-08-09: *"dont make it automatically then just have it send a
 * notification to my email"*.
 *
 * ═══ NO NEW MAIL PATH. THIS USES THE ONE THAT EXISTS. ══════════════════════
 * `enqueueEmail` → `EmailOutbox` → the Railway worker drain → the Resend/SES
 * provider chain. NO provider is called from here, and no second transport is
 * introduced (the one-email-path principle that lib/email/admin-alerts.ts and
 * lib/ultra/script-drop.ts already follow). Recipients come from
 * `adminRecipients()`: the admin-managed `SiteSettings.opsAlertEmails`, then
 * `ADMIN_ALERT_EMAILS`, then `adminRole=ADMIN` users — and an EMPTY list when
 * none resolve, never a general inbox. That matters more than usual here,
 * because this is the one email in the lane that carries an editor's real
 * PayPal address.
 *
 * ═══ WHY THE SEND CANNOT FAIL THE REQUEST ══════════════════════════════════
 * The withdrawal ROW is the durable record; the email is how the owner finds
 * out about it. If enqueueing throws (a DB blip, no recipients configured),
 * throwing back to the caller would either (a) 500 an editor whose request was
 * already committed — they would click again, hit the one-open-at-a-time index,
 * and be told they already have a request they were just told had failed — or
 * (b) tempt a future maintainer to roll the request back, which is worse: the
 * money would look available again while a row still existed. So the notify is
 * BEST-EFFORT and reports its own outcome, and the admin queue at
 * `/admin?tab=editors` is the second, pull-based path to the same information.
 *
 * ⚠️ THE OUTCOME IS RETURNED, NOT SWALLOWED. `{ notified: false }` with a
 * reason is a real answer the route surfaces, so "the owner never got the
 * email" is visible rather than silent.
 *
 * ═══ DEDUPE ═══════════════════════════════════════════════════════════════
 * `messageKey` is `editor-withdrawal-request:<requestId>:<recipient>`. Keyed on
 * the REQUEST id, so a retry, a double-submit that lost the unique-index race,
 * or two app replicas racing all enqueue the SAME key and `enqueueEmail`
 * dedupes — the owner is emailed exactly once per request. The per-recipient
 * suffix is what keeps dedupe correct across several admins (one shared key
 * would deliver to only the first).
 *
 * ═══ AND A DISCORD PING, ALONGSIDE THE EMAIL (owner 2026-08-14) ════════════
 * Verbatim: *"when the editor hits the request button it should ping me in the
 * discord, their paypal email, and how much I owe them"*.
 *
 * It is an ADDITION, not a replacement: the email stays exactly as it was, so a
 * deployment with no Discord config loses nothing. Both carry the same three
 * facts, and both read `input.amountCents` — the figure SNAPSHOTTED ON THE ROW
 * by `requestEditorWithdrawal`, never a freshly-derived balance, so the ping,
 * the email and the record cannot disagree about what the editor asked for.
 *
 * ⚠️ THE PING CARRIES THE SAME PLAINTEXT PAYPAL ADDRESS THE EMAIL DOES, so it
 * is subject to the same rule and a stricter destination: an owner-only channel
 * that an operator names explicitly, with NO default and NO fallback. All of
 * that lives in `lib/discord/owner-alert.ts`; this file only decides WHEN.
 *
 * ⚠️ NOTHING IN THIS FILE MOVES MONEY, and it imports no payout rail.
 */
import { enqueueEmail } from "@/lib/email/outbox";
import { pingOwnerAboutWithdrawal } from "@/lib/discord/owner-alert";
import { adminRecipients } from "@/lib/admin-recipients";
import { notifyAdminsInApp } from "@/lib/notify-admins";
import { appUrl } from "@/lib/email/app-url";
import { buildEditorWithdrawalRequestEmail } from "@/lib/email/editor-withdrawal";
import { formatCredits } from "@/lib/credits/cash-value";
import { revealPayPalEmailForOwnerNotification } from "./payout-account";

export interface NotifyOwnerOfWithdrawalInput {
  readonly requestId: string;
  readonly editorUserId: string;
  readonly editorName: string | null;
  readonly editorEmail: string;
  readonly amountCents: number;
  readonly requestedAt: Date;
  /**
   * The AES-256-GCM ciphertext snapshotted onto the request row. Decrypted
   * exactly once, here, because the owner has to type the address into PayPal.
   * ⚠️ The plaintext never leaves this function except inside the email body.
   */
  readonly paypalEmailCiphertext: string;
}

export interface NotifyOwnerOfWithdrawalResult {
  readonly notified: boolean;
  readonly recipientCount: number;
  /** Present when `notified` is false — why the owner was not emailed. */
  readonly reason?: "NO_RECIPIENTS" | "ENQUEUE_FAILED" | "DESTINATION_UNREADABLE";
  /**
   * Whether the Discord ping went out. INDEPENDENT of `notified`: the two
   * channels fail for different reasons and either one arriving is enough for
   * the owner to act, so neither is allowed to suppress the other.
   */
  readonly discordPinged: boolean;
  /** Present when `discordPinged` is false — why not. */
  readonly discordReason?: string;
}

/**
 * Email every configured admin recipient that an editor wants paying, and raise
 * the matching in-app notification.
 *
 * NEVER THROWS — see the header. Returns what actually happened.
 */
export async function notifyOwnerOfWithdrawalRequest(
  input: NotifyOwnerOfWithdrawalInput,
): Promise<NotifyOwnerOfWithdrawalResult> {
  let paypalEmail: string;
  try {
    paypalEmail = revealPayPalEmailForOwnerNotification(
      input.paypalEmailCiphertext,
    );
  } catch {
    // ⚠️ The failure is reported WITHOUT the ciphertext, the key, or anything
    // derived from either. A decrypt failure means ENCRYPTION_KEY rotated or
    // the row is corrupt; both need a human, and neither is helped by putting
    // fragments of a money destination in a log.
    console.error(
      "[editor/withdrawal-notify] could not decrypt the payout destination for " +
        `request ${input.requestId} — the owner was NOT emailed. Check ENCRYPTION_KEY.`,
    );
    return {
      notified: false,
      recipientCount: 0,
      reason: "DESTINATION_UNREADABLE",
      // No address means nothing useful to ping WITH — the owner cannot pay
      // somebody without a destination, and a Discord message saying so would
      // just be a second copy of a log line he cannot act on.
      discordPinged: false,
      discordReason: "DESTINATION_UNREADABLE",
    };
  }

  // Both notification channels start together. The Discord ping never throws
  // (see lib/discord/owner-alert.ts) and never blocks the email: they are
  // independent paths to the same owner, and one being misconfigured must not
  // cost him the other.
  const [recipients, discord] = await Promise.all([
    adminRecipients().catch(() => [] as string[]),
    pingOwnerAboutWithdrawal({
      requestId: input.requestId,
      editorName: input.editorName,
      editorEmail: input.editorEmail,
      paypalEmail,
      // THE COMMITTED FIGURE off the request row — see the header. Not a
      // balance, not a re-derivation.
      amountCents: input.amountCents,
      amountCredits: formatCredits(input.amountCents),
    }),
  ]);
  const discordOutcome = discord.sent
    ? { discordPinged: true as const }
    : { discordPinged: false as const, discordReason: discord.reason };

  // The in-app notification is raised regardless of the email outcome — it is
  // the fallback signal when no recipient address resolves. Best-effort by
  // construction (notifyAdminsInApp never throws), and MASKED-FREE by design:
  // it carries no address at all, because an in-app notification is read on
  // whatever screen happens to be open.
  await notifyAdminsInApp({
    type: "EDITOR_WITHDRAWAL_REQUESTED",
    title: "Editor withdrawal request",
    body:
      `${input.editorName?.trim() || input.editorEmail} asked to withdraw ` +
      `$${formatCredits(input.amountCents)} ` +
      `(${formatCredits(input.amountCents)} credits). Pay by hand, then mark it paid.`,
    linkUrl: "/admin?tab=editors",
    dedupeKey: `editor-withdrawal-request:${input.requestId}`,
  });

  if (recipients.length === 0) {
    // `adminRecipients()` already logs the misconfiguration. Reported rather
    // than thrown: the request row exists and the admin queue still shows it.
    return { notified: false, recipientCount: 0, reason: "NO_RECIPIENTS", ...discordOutcome };
  }

  const { subject, html } = buildEditorWithdrawalRequestEmail({
    requestId: input.requestId,
    editorName: input.editorName,
    editorEmail: input.editorEmail,
    amountCents: input.amountCents,
    paypalEmail,
    requestedAt: input.requestedAt,
    appBaseUrl: appUrl(),
  });

  let enqueued = 0;
  for (const to of recipients) {
    try {
      await enqueueEmail({
        // Keyed on the REQUEST, so a retry can never email the owner twice for
        // the same money. Per-recipient suffix keeps dedupe correct across
        // several admins.
        messageKey: `editor-withdrawal-request:${input.requestId}:${to}`,
        to,
        subject,
        html,
      });
      enqueued += 1;
    } catch (err) {
      // One bad recipient must not stop the others. No address, no subject and
      // no body in the log line — the body contains the PayPal address.
      console.error(
        `[editor/withdrawal-notify] enqueue failed for request ${input.requestId}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  if (enqueued === 0) {
    return {
      notified: false,
      recipientCount: recipients.length,
      reason: "ENQUEUE_FAILED",
      ...discordOutcome,
    };
  }
  return { notified: true, recipientCount: enqueued, ...discordOutcome };
}
