/**
 * Email provider abstraction for the outbox (post-mortem #12).
 *
 * The codex revision of #12 was clear: a naive "try Resend, then SES" loop
 * silently double-sends whenever the first provider's call times out after
 * the message was already accepted. The provider interface therefore
 * surfaces THREE outcomes — `sent`, `definite-failure`, and `ambiguous`
 * — and the outbox worker only falls back on `definite-failure`. An
 * `ambiguous` result lands as `UNKNOWN` and needs manual reconciliation.
 *
 * Adding a new provider:
 *   1. Implement `EmailProvider` with `name` and `send`.
 *   2. The send method MUST classify every error path into one of the
 *      three statuses. When in doubt, return `ambiguous` — over-classifying
 *      as definite-failure WILL double-send.
 *   3. Wire the new provider into `lib/email/outbox.ts::drainOutbox`.
 */
import { Resend } from "resend";
import {
  SESClient,
  SendEmailCommand,
  SendRawEmailCommand,
  type SendEmailCommandOutput,
} from "@aws-sdk/client-ses";

export interface EmailProviderSendArgs {
  to: string;
  subject: string;
  html: string;
  /** Idempotency key — passed through to providers that support it. */
  messageKey: string;
  /**
   * Extra message headers (today only List-Unsubscribe / List-Unsubscribe-Post
   * on the daily target emails). Absent for every other email, whose send is
   * byte-for-byte what it was.
   */
  headers?: Record<string, string>;
}

export interface EmailProviderSendResult {
  /**
   * - `sent` — provider returned 2xx with a message id; message is in
   *   the provider's hands.
   * - `definite-failure` — provider returned a 4xx (validation, blocked
   *   recipient) or a pre-acceptance 5xx (provider explicitly rejected
   *   the payload). Safe to fall back to another provider.
   * - `ambiguous` — request timed out, network reset, or 5xx after the
   *   provider may have accepted. NEVER fall back from this state.
   */
  status: "sent" | "definite-failure" | "ambiguous" | "retryable";
  providerMessageId?: string;
  error?: string;
  /**
   * Only meaningful on `definite-failure`. Distinguishes WHY the provider
   * rejected, so the outbox can fire the right alert (post-mortem #14):
   *
   * - `systemic` — the failure affects EVERY send through this provider, not
   *   just this recipient: the provider is unconfigured (missing creds) or
   *   returned an auth/config 4xx (401, 403, or a Resend "domain not verified"
   *   / "invalid from" / test-mode 4xx). When the WHOLE chain is systemic,
   *   email is effectively down → the loud EMAIL_PROVIDER_DOWN.
   * - `recipient` — the provider rejected THIS recipient specifically: invalid
   *   address (422 validation) or a suppressed / hard-bounced address (403/422
   *   on the recipient). Email is NOT down; one address is bad → the quiet,
   *   per-recipient EMAIL_RECIPIENT_REJECTED.
   *
   * Defaults to `recipient` when a provider returns a generic 4xx with no
   * clearer signal (a bare 400/422 is usually a payload/recipient issue). A
   * provider that is literally not configured MUST set `systemic`.
   */
  failureKind?: "systemic" | "recipient";
}

export interface EmailProvider {
  readonly name: "resend" | "ses";
  send(args: EmailProviderSendArgs): Promise<EmailProviderSendResult>;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

const FROM_DEFAULT = "RippleUGC <noreply@rippleugc.com>";

/** Provider subjects are a single header line. Keep readable Unicode intact. */
function safeSubject(subject: string): string {
  return subject.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/ {2,}/g, " ").trim();
}

/**
 * Resolve the Resend `from` address, guarding against the #1 email-outage
 * footgun: a leftover `RESEND_FROM` pointing at Resend's SHARED SANDBOX sender
 * `onboarding@resend.dev` (or any `@resend.dev`). That sandbox sender only
 * delivers to the Resend account owner's OWN address and 403s every other
 * recipient ("You can only send testing emails to your own email address") —
 * silently breaking ALL outbound email even though rippleugc.com is a verified
 * domain. We ignore such a value and fall back to the verified default so a
 * stale env var can't take email down again.
 *
 * We ALSO reject an obviously-malformed `RESEND_FROM` (no parseable
 * `local@domain.tld`): Resend answers that with an "Invalid `from` field" 4xx,
 * which the outbox classifies as SYSTEMIC and then silently falls back to SES
 * on EVERY send (task #182 — Resend→SES for ~97% of mail). Catching the typo
 * here keeps a correctly-intentioned deploy from quietly routing all mail
 * through the fallback. Full RFC-5322 validation is Resend's job; we only
 * require that a domain-shaped address is present so both
 * `Name <local@domain.tld>` and bare `local@domain.tld` pass.
 */
export function resolveFromAddress(): string {
  const env = process.env.RESEND_FROM?.trim();
  if (!env) return FROM_DEFAULT;
  if (/@resend\.dev\b/i.test(env)) {
    console.warn(
      `[email] RESEND_FROM is the Resend sandbox sender (${env}) — it only delivers to the account owner. Ignoring it and using ${FROM_DEFAULT}. Set RESEND_FROM to an address on your verified domain.`,
    );
    return FROM_DEFAULT;
  }
  if (!/[^\s@]+@[^\s@]+\.[^\s@]+/.test(env)) {
    console.warn(
      `[email] RESEND_FROM (${env}) has no valid email address — Resend would reject it on every send ("Invalid \`from\` field") and silently fall back to SES. Ignoring it and using ${FROM_DEFAULT}. Set RESEND_FROM to an address on your verified domain.`,
    );
    return FROM_DEFAULT;
  }
  return env;
}

const FROM_ADDRESS = resolveFromAddress();

const SES_FROM_ADDRESS =
  process.env.AWS_SES_FROM_EMAIL ?? FROM_ADDRESS;

/** A header value on one line: CR/LF would inject headers. */
const headerValue = (v: string) => v.replace(/[\r\n]+/g, " ").trim();

/** A single-part HTML MIME message for SES SendRawEmail (used only when `headers` is set). */
export function rawMime(from: string, args: EmailProviderSendArgs): string {
  const subject = `=?UTF-8?B?${Buffer.from(safeSubject(args.subject), "utf8").toString("base64")}?=`;
  const body = Buffer.from(args.html, "utf8").toString("base64").replace(/.{1,76}/g, "$&\r\n");
  const lines = [
    `From: ${headerValue(from)}`,
    `To: ${headerValue(args.to)}`,
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString().replace(/GMT$/, "+0000")}`, // SES sets Message-ID itself
    "MIME-Version: 1.0",
    ...Object.entries(args.headers ?? {}).map(([k, v]) => `${headerValue(k).replace(/[^A-Za-z0-9-]/g, "")}: ${headerValue(v)}`),
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    body,
  ];
  return lines.join("\r\n");
}

/**
 * Classify a thrown error into ambiguous vs definite-failure. The
 * default is `ambiguous` — a missed classification must never produce
 * a double-send, so unknown errors are pushed to the safer side.
 */
function classifyThrownError(
  err: unknown,
): {
  status: "definite-failure" | "ambiguous" | "retryable";
  message: string;
  failureKind?: "systemic" | "recipient";
} {
  const message = err instanceof Error ? err.message : String(err);

  // Rate limiting / throttling — the request was REJECTED before send (so it's
  // definitely NOT delivered) and capacity returns shortly, so it's safe to
  // retry. This must NOT be terminal: with the SES fallback unavailable, a
  // terminal 429 silently drops the email instead of retrying. Resend returns
  // 429 / "rate_limit_exceeded" / "Too many requests".
  if (/\b429\b|rate.?limit|too many requests|throttl/i.test(message)) {
    return { status: "retryable", message };
  }

  // HTTP status code first — Resend / SES SDK errors expose it on `statusCode`
  // or in the message text. Resolve 408/425 BEFORE the network-timeout regex
  // below: the canonical 408 reason phrase ("Request Timeout") contains the
  // word "Timeout" and would otherwise trip that regex and be mis-classified as
  // ambiguous instead of the intended retryable.
  const httpMatch = message.match(/\b(\d{3})\b/);
  const code = httpMatch ? Number(httpMatch[1]) : null;

  // 408 Request Timeout / 425 Too Early → request not processed; safe retry.
  if (code === 408 || code === 425) {
    return { status: "retryable", message };
  }

  // Network resets / DNS / timeout signals — could have been accepted upstream.
  if (
    /ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|socket hang up|timeout|aborted/i.test(
      message,
    )
  ) {
    return { status: "ambiguous", message };
  }

  if (code !== null) {
    if (code >= 400 && code < 500) {
      return {
        status: "definite-failure",
        message,
        failureKind: classifyFailureKind(code, message),
      };
    }
    if (code >= 500) {
      // Could have been accepted before the 5xx; safer to mark ambiguous.
      return { status: "ambiguous", message };
    }
  }

  // A 4xx with no parseable status code but obvious config/auth text still
  // needs systemic classification (e.g. Resend "domain is not verified" can
  // arrive without a bare 3-digit code in the message).
  if (/\b4\d\d\b/.test(message) === false && SYSTEMIC_4XX_TEXT.test(message)) {
    return { status: "definite-failure", message, failureKind: "systemic" };
  }

  return { status: "ambiguous", message };
}

/**
 * Patterns in a provider's 4xx error text that mean the failure is SYSTEMIC
 * (affects every send: auth, unverified/invalid sender domain, test-mode key),
 * NOT specific to one recipient. Anything else 4xx defaults to `recipient`.
 *
 * Resend surfaces these as messages like:
 *   - "The <domain> domain is not verified."  (production domain unverified)
 *   - "You can only send testing emails to your own email address."  (test key)
 *   - "Invalid `from` field."                  (sender misconfigured)
 *   - 401 / 403 "API key is invalid"           (auth)
 * SES surfaces "Email address is not verified" / "AccessDenied" / "not
 * authorized to perform: ses:SendEmail" — all systemic (config/IAM).
 */
const SYSTEMIC_4XX_TEXT =
  /not verified|domain.*verif|verif.*domain|invalid.*from|`from`|testing emails|own email address|api[_ ]?key|unauthor|access ?denied|forbidden|not configured|signature|invalid_access|sandbox/i;

/**
 * Decide whether a 4xx definite-failure is systemic (config/auth, affects all
 * sends) or recipient-specific. 401/403 are auth/permission → systemic by
 * default UNLESS the text clearly names the recipient. A 422/400 is usually a
 * validation/recipient problem → recipient by default UNLESS the text matches
 * a systemic pattern (unverified sender domain, test-mode, invalid `from`).
 */
function classifyFailureKind(
  code: number,
  message: string,
): "systemic" | "recipient" {
  if (SYSTEMIC_4XX_TEXT.test(message)) return "systemic";
  // 401 Unauthorized / 403 Forbidden are credential/permission failures that
  // hit every send, so absent recipient-specific text they're systemic.
  if (code === 401 || code === 403) return "systemic";
  return "recipient";
}

// ─── Resend provider ─────────────────────────────────────────────────────────

let _resend: Resend | null = null;
function getResend(): Resend | null {
  if (!process.env.RESEND_API_KEY) return null;
  if (!_resend) {
    _resend = new Resend(process.env.RESEND_API_KEY);
  }
  return _resend;
}

export class ResendProvider implements EmailProvider {
  readonly name = "resend" as const;

  async send(args: EmailProviderSendArgs): Promise<EmailProviderSendResult> {
    const resend = getResend();
    if (!resend) {
      return {
        status: "definite-failure",
        // Not configured is SYSTEMIC — it fails identically for every
        // recipient, so the chain-level alert must read as an outage/misconfig.
        failureKind: "systemic",
        error: "Resend not configured (RESEND_API_KEY missing)",
      };
    }

    try {
      const res = await resend.emails.send({
        from: FROM_ADDRESS,
        to: args.to,
        subject: safeSubject(args.subject),
        html: args.html,
        ...(args.headers ? { headers: args.headers } : {}),
      }, { idempotencyKey: args.messageKey });

      // The Resend SDK v6 returns a discriminated union — `error` set means
      // the request was REJECTED before send (data: null). On success
      // `error` is null and `data.id` is the provider message id.
      const resendError: unknown = res.error;
      if (resendError) {
        const errMessage =
          typeof resendError === "object"
            ? JSON.stringify(resendError)
            : String(resendError);
        const cls = classifyThrownError(errMessage);
        return {
          status: cls.status,
          error: cls.message,
          ...(cls.failureKind ? { failureKind: cls.failureKind } : {}),
        };
      }

      if (!res.data?.id) {
        // Provider returned no error but also no id — treat as ambiguous
        // because we cannot prove acceptance.
        return {
          status: "ambiguous",
          error: "Resend returned no error and no message id",
        };
      }

      return {
        status: "sent",
        providerMessageId: res.data.id,
      };
    } catch (err) {
      const cls = classifyThrownError(err);
      return {
        status: cls.status,
        error: cls.message,
        ...(cls.failureKind ? { failureKind: cls.failureKind } : {}),
      };
    }
  }
}

// ─── SES provider ────────────────────────────────────────────────────────────

let _ses: SESClient | null = null;
function getSES(): SESClient | null {
  const region = process.env.AWS_SES_REGION ?? process.env.AWS_REGION;
  const accessKey = process.env.AWS_ACCESS_KEY_ID;
  const secretKey = process.env.AWS_SECRET_ACCESS_KEY;
  // SES requires AWS credentials and a region. The Source address is resolved
  // by SES_FROM_ADDRESS above, preferring AWS_SES_FROM_EMAIL but falling back
  // to the already-required app email sender.
  if (!region || !accessKey || !secretKey) {
    return null;
  }
  if (!_ses) {
    _ses = new SESClient({
      region,
      credentials: {
        accessKeyId: accessKey,
        secretAccessKey: secretKey,
      },
    });
  }
  return _ses;
}

export class SESProvider implements EmailProvider {
  readonly name = "ses" as const;

  async send(args: EmailProviderSendArgs): Promise<EmailProviderSendResult> {
    const ses = getSES();
    if (!ses) {
      return {
        status: "definite-failure",
        // SES missing creds/region is SYSTEMIC — it's the fallback being
        // unavailable, not a bad recipient. Surfacing this lets the outbox
        // make "the fallback is unconfigured" explicit in the chain alert.
        failureKind: "systemic",
        error: "SES not configured (missing AWS_SES_REGION/AWS_REGION + AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY)",
      };
    }

    try {
      // SES's simple SendEmail takes no custom headers; a message that
      // carries some goes out as raw MIME instead.
      const res: Pick<SendEmailCommandOutput, "MessageId"> = args.headers
        ? await ses.send(new SendRawEmailCommand({
            Source: SES_FROM_ADDRESS,
            Destinations: [args.to],
            RawMessage: { Data: Buffer.from(rawMime(SES_FROM_ADDRESS, args), "utf8") },
          }))
        : await ses.send(new SendEmailCommand({
            Source: SES_FROM_ADDRESS,
            Destination: { ToAddresses: [args.to] },
            Message: {
              Subject: { Data: safeSubject(args.subject), Charset: "UTF-8" },
              Body: {
                Html: { Data: args.html, Charset: "UTF-8" },
              },
            },
          }));

      if (!res.MessageId) {
        return {
          status: "ambiguous",
          error: "SES returned no MessageId",
        };
      }

      return { status: "sent", providerMessageId: res.MessageId };
    } catch (err) {
      // The SES SDK attaches `$metadata.httpStatusCode` to errors. Use that
      // when present, otherwise fall through to text classification.
      type SESError = Error & {
        $metadata?: { httpStatusCode?: number };
        name?: string;
      };
      const sesErr = err as SESError;
      const status = sesErr?.$metadata?.httpStatusCode;
      if (typeof status === "number") {
        if (status >= 400 && status < 500) {
          const msg = sesErr.message ?? "SES 4xx";
          return {
            status: "definite-failure",
            failureKind: classifyFailureKind(status, msg),
            error: msg,
          };
        }
        if (status >= 500) {
          return {
            status: "ambiguous",
            error: sesErr.message ?? "SES 5xx",
          };
        }
      }
      const cls = classifyThrownError(err);
      return {
        status: cls.status,
        error: cls.message,
        ...(cls.failureKind ? { failureKind: cls.failureKind } : {}),
      };
    }
  }
}

// ─── Default provider chain ─────────────────────────────────────────────────

/**
 * Provider order for `drainOutbox`. Resend is the primary. SES is the
 * fallback. ALWAYS resolves to the same array — for tests that swap a
 * provider out, pass the `providers` option to `drainOutbox`.
 */
export function getProviderChain(): readonly EmailProvider[] {
  return [new ResendProvider(), new SESProvider()];
}

/**
 * Whether THIS process may drain the email outbox.
 *
 * Gated on the PRIMARY provider (Resend) being configured — not "any
 * provider" — because SES is fallback-only and, in practice, a replica that
 * has AWS creds but lacks RESEND_API_KEY will authenticate to SES yet fail
 * `ses:SendEmail` (IAM), marking the row FAILED (terminal) and silently
 * dropping the email.
 *
 * Real incident: the Railway `Portfolio-builder` replica ran worker/index.ts
 * (which drains the outbox) without RESEND_API_KEY; whichever post-success
 * email it happened to claim died on the SES fallback. A replica without the
 * primary provider must leave PENDING rows for a properly-configured replica's
 * next tick rather than claim + terminally fail them.
 */
export function canDrainEmailOutbox(): boolean {
  // Trim so a whitespace-only value doesn't pass the gate and then fail
  // Resend auth terminally (Codex review HIGH). A syntactically-wrong key
  // is out of scope here — it fails the same way on every replica.
  return (process.env.RESEND_API_KEY ?? "").trim().length > 0;
}
