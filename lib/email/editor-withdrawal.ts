/**
 * lib/email/editor-withdrawal.ts — THE EMAIL THE OWNER ASKED FOR.
 *
 * Owner, 2026-08-09, verbatim: *"dont make it automatically then just have it
 * send a notification to my email"*.
 *
 * This email IS the feature. Nothing else tells the owner an editor is waiting
 * to be paid, so anything missing from it is something he has to go and look
 * up before he can act — and a payout he has to research is a payout that
 * waits.
 *
 * ═══ PURE BUILDER. NO PRISMA, NO OUTBOX, NO PROVIDER. ══════════════════════
 * `(params) => { subject, html }` and nothing else, matching
 * lib/email/editor-marketplace.ts, lib/email/creator-todos.ts and friends.
 * Sending lives in lib/editor/withdrawal-notify.ts. The SEND is what has
 * failure modes, so keeping the COPY separable means this wording is testable
 * without mocking a transport.
 *
 * ═══ ⚠️ CREDITS AND DOLLARS ARE BOTH SHOWN, ALWAYS, AND LABELLED ═══════════
 * 1 credit = $1.00 (lib/credits/cash-value.ts), so "10.50" is ten dollars fifty
 * — but an editor earns 3.5 CREDITS per edit and the owner pays DOLLARS into
 * PayPal, and a bare "10.50" in an email is exactly the kind of figure a person
 * reads in whichever unit they were already thinking in. At a 1:1 rate a
 * misread costs nothing; the moment the owner re-values a credit it costs the
 * difference, in real money, silently. So every amount below appears as
 * `$10.50 (10.50 credits)` with both units spelled out.
 *
 * ═══ ⚠️ THE PAYPAL ADDRESS IS SHOWN IN FULL, AND ONLY HERE ═════════════════
 * Every other surface in this lane shows `ed****@example.com`. The owner has to
 * TYPE the address into PayPal, so his email carries the real one. That makes
 * this the single plaintext exit in the feature, which is why the recipient
 * list is `adminRecipients()` (DB setting → ADMIN_ALERT_EMAILS → adminRole=ADMIN
 * users, and an EMPTY list when none resolve — never a general inbox).
 *
 * ⚠️ EVERY CALLER-SUPPLIED STRING IS ESCAPED HERE, AT THE POINT OF
 * INTERPOLATION. `emailShell`/`emailParagraph`/`emailButton` take RAW HTML by
 * contract (lib/email/brand.ts: "callers must escape any user-controlled
 * content"), and an editor's display name AND their PayPal address are both
 * user-controlled — an address like `a"><script>@x.com` is refused by
 * `parsePayPalEmail`, but the escaping is what makes that a defence in depth
 * rather than the only line.
 */
import {
  emailShell,
  emailHeading,
  emailEyebrow,
  emailParagraph,
  emailButton,
  emailFootnote,
  EMAIL_BRAND,
} from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";
import { formatCredits } from "@/lib/credits/cash-value";

/** What every builder here returns — the tuple `enqueueEmail` takes. */
export interface EditorWithdrawalEmail {
  readonly subject: string;
  readonly html: string;
}

export interface EditorWithdrawalRequestEmailParams {
  /** The withdrawal request id — quoted so the owner can find the row. */
  readonly requestId: string;
  /** WHO. Display name may be absent; the account email never is. */
  readonly editorName: string | null;
  readonly editorEmail: string;
  /** HOW MUCH, in the only unit that is stored: whole cents. */
  readonly amountCents: number;
  /**
   * WHERE. The editor's REAL PayPal address — the owner has to type it in.
   * Never the masked form: a mask is unusable for actually sending money.
   */
  readonly payoutMethod?: "PAYPAL" | "WISE";
  readonly paypalEmail: string;
  readonly requestedAt: Date;
  /** Absolute base URL — always `appUrl()`, never a relative link. */
  readonly appBaseUrl: string;
}

/**
 * Render an amount in BOTH units, always in this order and always labelled.
 * `$10.50 (10.50 credits)`.
 *
 * Dollars FIRST because the action the owner is about to take is denominated in
 * dollars — he is typing a number into PayPal — and credits second because that
 * is the unit the editor earned it in and the unit the threshold ("minimum
 * threshold is 10 credits") is expressed in.
 */
export function formatMoneyBothUnits(cents: number): string {
  const figure = formatCredits(cents);
  return `$${figure} (${figure} credits)`;
}

/** `Sat, Aug 9, 14:00 UTC` — absolute and unambiguous, pinned to UTC. */
function formatInstantUtc(d: Date): string {
  if (Number.isNaN(d.getTime())) return "an unknown time";
  return (
    d.toLocaleString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "UTC",
    }) + " UTC"
  );
}

/** One label/value row of the detail table. `value` is escaped by the caller. */
function detailRow(label: string, valueHtml: string): string {
  return `
    <tr>
      <td style="padding:6px 12px 6px 0;vertical-align:top;font-size:13px;color:${EMAIL_BRAND.faint};white-space:nowrap;">${escapeHtml(label)}</td>
      <td style="padding:6px 0;vertical-align:top;font-size:14px;color:${EMAIL_BRAND.ink};font-weight:600;">${valueHtml}</td>
    </tr>`;
}

/**
 * THE owner notification: an editor has asked to be paid.
 *
 * Carries, because the owner cannot act without all four: WHO, HOW MUCH (both
 * units), WHERE (the real PayPal address), and a LINK to the admin queue where
 * he marks it paid afterwards.
 */
export function buildEditorWithdrawalRequestEmail(
  params: EditorWithdrawalRequestEmailParams,
): EditorWithdrawalEmail {
  const who = params.editorName?.trim() || params.editorEmail;
  const amount = formatMoneyBothUnits(params.amountCents);
  const actionUrl = `${params.appBaseUrl.replace(/\/+$/, "")}/admin?tab=editors`;

  const subject = `Editor withdrawal request: ${amount.split(" ")[0]} for ${who}`;

  const inner = [
    emailEyebrow("Editor payouts"),
    emailHeading("An editor asked to be paid"),
    emailParagraph(
      `<strong>${escapeHtml(who)}</strong> requested a withdrawal. Nothing has ` +
        `been sent: Ripple does not pay editors automatically. Pay this from ` +
        `${params.payoutMethod === "WISE" ? "Wise" : "PayPal"} by hand, then mark the request as paid so the amount stops ` +
        `counting against their balance.`,
    ),
    `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin:20px 0;padding:16px;background:${EMAIL_BRAND.surface};border:1px solid ${EMAIL_BRAND.border};border-radius:12px;">`,
    detailRow("Editor", `${escapeHtml(who)}`),
    detailRow("Account", `${escapeHtml(params.editorEmail)}`),
    detailRow("Amount", `${escapeHtml(amount)}`),
    // ⚠️ The one place the real address appears. Escaped, and rendered as plain
    // text rather than a `mailto:` — a clickable link here invites a reply to
    // the editor's PayPal inbox instead of a payment.
    detailRow(
      `Send to (${params.payoutMethod === "WISE" ? "Wise" : "PayPal"})`,
      `<span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHtml(params.paypalEmail)}</span>`,
    ),
    detailRow("Requested", `${escapeHtml(formatInstantUtc(params.requestedAt))}`),
    detailRow("Request id", `<span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:400;">${escapeHtml(params.requestId)}</span>`),
    `</table>`,
    emailButton(actionUrl, "Open the withdrawal queue"),
    emailFootnote(
      `1 credit = $1.00. This is a contractor payment out of Ripple's own ` +
        `revenue: it is not escrow and not a brand payout. Marking it paid ` +
        `records that YOU sent it; it does not send money.`,
    ),
  ].join("");

  return { subject, html: emailShell(inner) };
}
