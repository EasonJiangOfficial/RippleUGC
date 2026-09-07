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
 * ═══ AND A SECOND, NON-PII PING IN THE EDITOR'S OWN CHANNEL (2026-08-27) ═══
 * Owner: *"when the editor hits request _____ it should ping me in their
 * discord chanel and show their paypal email to pay them out"*.
 *
 * ⛔ THE SPLIT, AND WHY IT IS A SPLIT. The PayPal address stays in the
 * owner-only channel, exactly where it is. What goes into the EDITOR'S OWN
 * channel is the fact and the amount and nothing else — because the owner does
 * not need the address in that room to act: `/paid`
 * (lib/discord/commands/paid.ts) already settles the request from inside that
 * very channel, and it resolves the editor FROM the channel. The alternative —
 * relaxing `memberVisibleReason` in lib/discord/owner-alert.ts so the PII ping
 * could target a member channel — puts a real payout address one wrong
 * userId→channelId resolution away from a stranger's room, for information the
 * owner does not need there. Not worth it. That guard is untouched.
 *
 * ⚠️ A BRAND-NEW EDITOR HAS NO CHANNEL YET (`provisionedAt` is null until the
 * next 10-minute sweep). Then this ping is SKIPPED, reported, and nothing else
 * changes: the owner-channel ping and the email have already fired.
 *
 * ⚠️ NOTHING IN THIS FILE MOVES MONEY, and it imports no payout rail.
 */
import { enqueueEmail } from "@/lib/email/outbox";
import { pingOwnerAboutWithdrawal } from "@/lib/discord/owner-alert";
import { postToUserChannel } from "@/lib/discord/user-channel";
import { adminRecipients } from "@/lib/admin-recipients";
import { notifyAdminsInApp } from "@/lib/notify-admins";
import { createNotification } from "@/lib/notification-service";
import { appUrl } from "@/lib/email/app-url";
import { buildEditorWithdrawalRequestEmail } from "@/lib/email/editor-withdrawal";
import {
  buildEditorWithdrawalSettledEmail,
  buildEditorWithdrawalCancelledEmail,
} from "@/lib/email/editor-marketplace";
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
  readonly payoutMethod?: "PAYPAL" | "WISE";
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
  /**
   * Whether the NON-PII nudge landed in the editor's OWN channel. A third
   * independent path, reported for the same reason the other two are.
   */
  readonly editorChannelPinged: boolean;
  /** Present when `editorChannelPinged` is false — why not. */
  readonly editorChannelReason?: string;
}

/**
 * The editor-channel message. PURE and exported so a test can assert what is in
 * it — and, more to the point, assert what is NOT.
 *
 * ⛔ NO PAYPAL ADDRESS, NO EMAIL. This room is readable by the editor. The
 * amount and the request id are facts the editor already knows (they typed the
 * first and own the second), and the owner needs both to run `/paid` here.
 */
export function buildEditorChannelWithdrawalNudge(input: {
  amountCredits: string;
  requestId: string;
}): string {
  // ⛔ NO `/paid`, AND NOT BECAUSE IT IS UNTIDY. Owner, 2026-08-28: *"dont
  // incoude the instruction to use the slash paid command"*. `/paid` is
  // owner-only (lib/discord/commands/paid.ts refuses anybody else), so telling
  // the EDITOR to run it instructs them to do something they will be refused —
  // in the one room where they are waiting to be paid. The editor's half of
  // this exchange says what happened and what happens next; the owner's half
  // (lib/discord/owner-alert.ts) carries the payout details and lands in the
  // owner's own room.
  return (
    `**Withdrawal request**: $${input.amountCredits}.\n` +
    "It is with the Ripple team. You will get a message here once it has been sent.\n" +
    `Request: \`${input.requestId.replace(/[^A-Za-z0-9_-]/g, "")}\``
  );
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
  // ⛔ A DECRYPT FAILURE SILENCES ONLY THE CHANNELS THAT CARRY THE ADDRESS.
  //
  // `null` here means ENCRYPTION_KEY rotated (or the row is corrupt), which
  // puts EVERY open request into this branch at once. It used to return
  // immediately, so a committed money request reached NOBODY: no admin inbox
  // row, no admin e-mail, no owner ping, no nudge in the editor's own room —
  // one `console.error` was the whole trace.
  //
  // The two channels that carry the PayPal address (the admin e-mail and the
  // owner Discord ping) still cannot be sent — there is nothing to pay TO — but
  // the two that do NOT carry it are unaffected by the failure and are the
  // reason the in-app row exists at all ("the fallback signal when no recipient
  // address resolves", below). Both are raised.
  //
  // ⚠️ The failure is reported WITHOUT the ciphertext, the key, or anything
  // derived from either. Both need a human, and neither is helped by putting
  // fragments of a money destination in a log.
  let paypalEmail: string | null = null;
  try {
    paypalEmail = revealPayPalEmailForOwnerNotification(
      input.paypalEmailCiphertext,
    );
  } catch {
    console.error(
      "[editor/withdrawal-notify] could not decrypt the payout destination for " +
        `request ${input.requestId} — the owner was NOT emailed. Check ENCRYPTION_KEY.`,
    );
  }

  // Both notification channels start together. The Discord ping never throws
  // (see lib/discord/owner-alert.ts) and never blocks the email: they are
  // independent paths to the same owner, and one being misconfigured must not
  // cost him the other.
  // ⚠️ THE EDITOR'S POST GOES FIRST, and it is not a priority ordering — the
  // owner's ping needs its `channelId` to render the jump link that keeps
  // `/paid` reachable (see OwnerWithdrawalAlert.editorChannelId). It NEVER
  // throws and its outcome NEVER gates the owner ping below: a missing editor
  // channel yields a link-less ping, not a silent withdrawal.
  const editorChannel = await postToUserChannel(
    input.editorUserId,
    // ⛔ NO PII. See the header's split.
    buildEditorChannelWithdrawalNudge({
      amountCredits: formatCredits(input.amountCents),
      requestId: input.requestId,
    }),
    // Same idempotency nonce as the owner ping: a re-send of the same request
    // is rejected by Discord itself, not merely unlikely.
    input.requestId,
  );

  // Both address-carrying paths are skipped together when there is no address:
  // the owner cannot pay somebody without a destination, and a Discord message
  // saying so would just be a second copy of a log line he cannot act on. The
  // in-app row below is what tells him instead.
  const [recipients, discord] = paypalEmail === null
    ? ([[], { sent: false, reason: "DESTINATION_UNREADABLE" }] as const)
    : await Promise.all([
        adminRecipients().catch(() => [] as string[]),
        pingOwnerAboutWithdrawal({
          requestId: input.requestId,
          // The room where `/paid` works — a LINK, never this ping's destination.
          editorChannelId: editorChannel.sent ? editorChannel.channelId : null,
          // ⚠️ NO `editorUserId` — and that absence is the fix, not an omission.
          // Under the 2026-08-26 ruling this ping resolved its destination FROM
          // THE EDITOR and landed in the EDITOR'S room, so an editor read "you owe
          // $10.00" about their own money request, next to their own PayPal
          // address and instructions for settling it. Owner, 2026-08-28, on a
          // screenshot of exactly that. The destination is now the OWNER'S room
          // (or DISCORD_OWNER_ALERT_CHANNEL_ID) and is resolved inside
          // `pingOwnerAboutWithdrawal`, so this caller cannot aim it at anybody
          // else — see that file's header for the full supersession.
          //
          // The editor's half is `buildEditorChannelWithdrawalNudge` below, which
          // carries NO PayPal address and no settle instructions.
          editorName: input.editorName,
          editorEmail: input.editorEmail,
          payoutMethod: input.payoutMethod,
          paypalEmail,
          // THE COMMITTED FIGURE off the request row — see the header. Not a
          // balance, not a re-derivation.
          amountCents: input.amountCents,
          amountCredits: formatCredits(input.amountCents),
        }),
      ]);
  const discordOutcome = {
    ...(discord.sent
      ? { discordPinged: true as const }
      : { discordPinged: false as const, discordReason: discord.reason }),
    ...(editorChannel.sent
      ? { editorChannelPinged: true as const }
      : {
          editorChannelPinged: false as const,
          editorChannelReason: editorChannel.reason,
        }),
  };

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

  if (paypalEmail === null) {
    // The address-free channels above HAVE run — that is the whole point of
    // the branch. Only the two that need a destination are missing, and the
    // caller is told exactly that.
    return {
      notified: false,
      recipientCount: 0,
      reason: "DESTINATION_UNREADABLE",
      ...discordOutcome,
    };
  }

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
    payoutMethod: input.payoutMethod,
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

/** Where the editor's own withdrawal history card lives. */
const EDITOR_EARNINGS_PATH = "/editor/earnings";

export type EditorWithdrawalOutcome = "SETTLED" | "CANCELLED";

export interface NotifyEditorWithdrawalOutcomeInput {
  readonly requestId: string;
  readonly editorUserId: string;
  readonly editorName: string | null;
  readonly editorEmail: string;
  readonly amountCents: number;
  readonly outcome: EditorWithdrawalOutcome;
  /** Only meaningful when `outcome === "CANCELLED"`. */
  readonly cancelReason: string | null;
}

export interface NotifyEditorWithdrawalOutcomeResult {
  readonly notified: boolean;
  /** Present when `notified` is false — why the editor was not emailed. */
  readonly reason?: "NO_EMAIL" | "ENQUEUE_FAILED";
}

/**
 * lib/editor/withdrawal-notify.ts — TELL THE EDITOR. THE OTHER HALF.
 *
 * An editor whose withdrawal was marked settled or cancelled by the owner
 * previously heard NOTHING — they had to keep refreshing `/editor/earnings`
 * (the history card, `getEditorWithdrawalSummary`'s `history`, closes that
 * gap on the pull side; this closes it on the push side).
 *
 * ═══ THE SAME CONTRACT AS `notifyOwnerOfWithdrawalRequest` ═════════════════
 * Called from the ADMIN ROUTE (`app/api/admin/editor-withdrawals/route.ts`)
 * AFTER a successful settle/cancel — never from `lib/editor/withdrawal.ts`
 * itself, matching the file's own precedent (`notifyOwnerOfWithdrawalRequest`
 * is called from a route too). NEVER THROWS: the admin's settle/cancel has
 * already committed, and failing the response here would tell an admin their
 * click failed when the money state already changed.
 *
 * ═══ EXACTLY ONCE ═══════════════════════════════════════════════════════════
 * Both channels are keyed on `(requestId, outcome)` — the in-app row via
 * `dedupeKey`, the email via `messageKey` — the same shape as the owner's
 * `editor-withdrawal-request:<requestId>:<recipient>` precedent above. A
 * retried admin click (the settle/cancel transition is itself a CAS, so a
 * retry is a no-op there too) can never notify the editor twice.
 *
 * ═══ NOT GATED ON `emailOnNewJobs` ═════════════════════════════════════════
 * That preference silences the new-job DIGEST. This is about money the editor
 * asked for; same reasoning as `sendEditorClaimConfirmedEmail`
 * (lib/editor/request-emails.ts:223-267) — not opt-out-able.
 *
 * ═══ ⛔ NOTHING IN THIS FUNCTION MOVES MONEY ════════════════════════════════
 * It reports a settle/cancel the caller already performed; it imports no
 * payout rail. See `lib/editor/withdrawal-moves-no-money.test.ts`.
 */
export async function notifyEditorWithdrawalOutcome(
  input: NotifyEditorWithdrawalOutcomeInput,
): Promise<NotifyEditorWithdrawalOutcomeResult> {
  const settled = input.outcome === "SETTLED";
  const amountCredits = formatCredits(input.amountCents);
  const dedupeKey = `editor-withdrawal-${input.outcome.toLowerCase()}:${input.requestId}`;

  // The in-app row, best-effort — `createNotification` never throws.
  await createNotification({
    userId: input.editorUserId,
    type: settled ? "EDITOR_WITHDRAWAL_SETTLED" : "EDITOR_WITHDRAWAL_CANCELLED",
    title: settled ? "Your withdrawal was paid" : "Your withdrawal was cancelled",
    body: settled
      ? `Ripple paid your $${amountCredits} withdrawal by hand.`
      : `Your $${amountCredits} withdrawal request was cancelled.` +
        (input.cancelReason?.trim() ? ` Reason: ${input.cancelReason.trim()}` : ""),
    linkUrl: EDITOR_EARNINGS_PATH,
    dedupeKey,
    // The EMAIL half has its own dedicated template below — this row is the
    // durable inbox half only, same split as every other notification in this
    // lane (`notifyOwnerOfWithdrawalRequest`'s in-app row above).
    skipEmail: true,
  }).catch(() => {
    // Best-effort. See the header — a failure here must never reach the caller.
  });

  if (!input.editorEmail) {
    return { notified: false, reason: "NO_EMAIL" };
  }

  const { subject, html } = settled
    ? buildEditorWithdrawalSettledEmail({
        editorName: input.editorName,
        amountCents: input.amountCents,
        earningsPath: EDITOR_EARNINGS_PATH,
      })
    : buildEditorWithdrawalCancelledEmail({
        editorName: input.editorName,
        amountCents: input.amountCents,
        cancelReason: input.cancelReason,
        earningsPath: EDITOR_EARNINGS_PATH,
      });

  try {
    await enqueueEmail({
      messageKey: `${dedupeKey}:${input.editorEmail}`,
      to: input.editorEmail,
      subject,
      html,
    });
    return { notified: true };
  } catch (err) {
    console.error(
      `[editor/withdrawal-notify] outcome enqueue failed for request ${input.requestId}:`,
      err instanceof Error ? err.message : String(err),
    );
    return { notified: false, reason: "ENQUEUE_FAILED" };
  }
}
