/**
 * Hot-path direct email sender — for emails sent while the user is WAITING
 * (verification / password-reset / 2FA sign-in codes, brand invites). These
 * can't ride the outbox worker (up to a 60s drain delay), but the old
 * implementations called the Resend SDK directly and ignored its result — and
 * the Resend SDK does NOT throw on API errors (it returns `{ data, error }`),
 * so a rate-limited or rejected send LOOKED successful: the route returned
 * 200 and the user sat waiting for a code that was never sent. That was the
 * "verification codes failing sometimes" bug.
 *
 * This module routes hot-path sends through the SAME provider chain as the
 * outbox (lib/email/providers.ts — Resend primary, SES fallback, outcomes
 * classified sent / retryable / definite-failure / ambiguous) with a small
 * bounded retry, and THROWS when the chain is exhausted so callers can tell
 * the user the truth instead of lying about a send that never happened.
 *
 * ONE deliberate divergence from the outbox: the outbox NEVER falls back
 * after an `ambiguous` outcome (double-send risk on arbitrary mail). Hot-path
 * payloads are idempotent short-lived codes/links — receiving one twice is
 * harmless, receiving none strands the user — so `ambiguous` falls through
 * to the next provider here.
 */
import {
  getProviderChain,
  type EmailProvider,
  type EmailProviderSendArgs,
  type EmailProviderSendResult,
} from "@/lib/email/providers";

export interface DirectSendOptions {
  /** Override the provider chain (tests). */
  providers?: readonly EmailProvider[];
  /** Delay before the single same-provider retry on `retryable` (ms). */
  retryDelayMs?: number;
}

/** Every provider attempt failed; `attempts` lists each outcome in order. */
export class DirectEmailSendError extends Error {
  readonly attempts: readonly string[];

  constructor(attempts: readonly string[]) {
    super(
      `direct email send failed after ${attempts.length} attempt(s): ${attempts.join("; ")}`,
    );
    this.name = "DirectEmailSendError";
    this.attempts = attempts;
  }
}

/** Default pause before the one same-provider retry — long enough for a
 *  burst rate-limit to clear, short enough for a user staring at the screen. */
const RETRY_DELAY_MS = 400;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Send NOW through the provider chain. Resolves on the first `sent`.
 * Per provider: a `retryable` outcome (rate limit) gets ONE delayed retry
 * (bounded hot-path latency); everything else falls to the next provider.
 * Throws {@link DirectEmailSendError} when the chain is exhausted — callers
 * on auth routes surface "couldn't send your code, try again".
 */
export async function sendEmailNow(
  args: EmailProviderSendArgs,
  opts: DirectSendOptions = {},
): Promise<void> {
  const providers = opts.providers ?? getProviderChain();
  const retryDelayMs = opts.retryDelayMs ?? RETRY_DELAY_MS;
  const attempts: string[] = [];

  for (const provider of providers) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      let result: EmailProviderSendResult;
      try {
        result = await provider.send(args);
      } catch (err: unknown) {
        // Providers classify errors internally and shouldn't throw; treat a
        // throw like an ambiguous outcome — record it, try the next provider
        // (idempotent payload, see module docstring).
        const msg = err instanceof Error ? err.message : String(err);
        attempts.push(`${provider.name}#${attempt}: threw — ${msg}`);
        break;
      }
      if (result.status === "sent") return;
      attempts.push(
        `${provider.name}#${attempt}: ${result.status}${
          result.error ? ` — ${result.error}` : ""
        }`,
      );
      if (result.status === "retryable" && attempt === 1) {
        await sleep(retryDelayMs);
        continue;
      }
      break; // definite-failure / ambiguous / retryable-after-retry → next provider
    }
  }

  throw new DirectEmailSendError(attempts);
}
