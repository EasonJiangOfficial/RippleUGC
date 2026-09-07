/**
 * Hyper Credit EMERGENCY STOP — the kill switch.
 *
 * ONE question, asked at the point of CHARGE: "may this account spend credits
 * right now?" `debitCredits` asks it on every debit, so flipping the switch
 * stops billable work from being scheduled within one operation.
 *
 * ─── IT FAILS CLOSED. This is the OPPOSITE of lib/escrow/kill-switch.ts. ───
 * Read this before "harmonising" the two, because the asymmetry is deliberate
 * and load-bearing.
 *
 * escrow's brake guards MONEY LEAVING to creators. It fails OPEN (keep paying,
 * alert CRITICAL) because a transient Postgres blip must not freeze all creator
 * payouts platform-wide — every actual correctness gate in that path (duplicate-
 * ledger refusal, atomic claim, reservation headroom, destination digest) fails
 * closed on its own, so the brake does not have to.
 *
 * This switch guards VALUE BEING DELIVERED to a user. The two failure modes are
 * not symmetric:
 *   - refuse when we should not have  -> the schedule is BLOCKED. Loud, visible
 *     to the user, visible in logs, fully retryable, nothing is lost.
 *   - allow when we should not have   -> work is delivered with NO debit. Silent,
 *     unbilled, and unrecoverable after the post has gone out. There is no
 *     compensating action; you cannot un-publish someone's video.
 * So the direction that preserves the invariant "never deliver unpaid work" is
 * to REFUSE on any uncertainty, including a failed read of the switch itself.
 *
 * OPERATOR CONSEQUENCE, STATED PLAINLY: engaging this switch — or Postgres
 * becoming unreadable — BLOCKS SCHEDULING FOR EVERY USER. That is a deliberate
 * platform-wide posting outage, not a soft degrade. It is the correct trade for
 * a billing incident (a double-charge or a mispriced action bleeding credits),
 * and the wrong tool for anything narrower. There is no per-user switch; if you
 * need one, freeze the individual CreditAccount (status = FROZEN) instead.
 *
 * ─── No latch, on purpose ─────────────────────────────────────────────────
 * escrow needs a latch (once a process has SEEN the switch engaged, keep
 * refusing through later read failures) precisely BECAUSE it fails open. A
 * fail-closed switch already refuses on every read failure, so a latch would add
 * state and change nothing. Disengaging therefore needs no deploy and no process
 * restart: the next successful read observing `engaged = false` resumes billing.
 *
 * ─── Why Postgres and not Redis ───────────────────────────────────────────
 * FATE SHARING. The debit path already REQUIRES this exact database for the
 * account read, the idempotency check and the ledger write, so the switch cannot
 * be unreadable while credits are still being spent. Redis would introduce a new
 * failure mode that does not otherwise exist: brake unreadable WHILE debits
 * still flow.
 *
 * ─── Why this file does NOT import lib/alerts ─────────────────────────────
 * lib/escrow/kill-switch.ts imports `@/lib/alerts/record`. This one must not:
 * `lib/credits/` has to be importable by the Railway worker, and the alerts
 * package is one of the known Next.js carriers in this repo
 * (`lib/alerts/wrappers.ts` pulls `NextResponse`). Alerting on a refusal belongs
 * to the CALLER, in whichever runtime it happens to be. Enforced by
 * lib/credits/__tests__/boundary.test.ts.
 */
import { prisma } from "@/lib/prisma";
import type { PrismaTx } from "./tx";

/** The singleton row id. There is only ever one. */
export const CREDIT_KILL_SWITCH_ID = "default";

export interface CreditKillSwitchState {
  engaged: boolean;
  reason: string | null;
  engagedBy: string | null;
  engagedAt: Date | null;
  /** true when the STORE READ FAILED and `engaged` is therefore a fail-closed
   *  assumption rather than an observed value. Callers that alert should treat
   *  this as its own incident: an unreadable brake is not the same as an
   *  engaged one. */
  readFailed: boolean;
}

/**
 * Read the switch FRESH from Postgres. No caching whatsoever — the whole point
 * is that flipping it takes effect within one operation, so a TTL would only
 * add a window in which it silently does not work.
 *
 * A MISSING row reads as DISENGAGED, so a freshly-migrated database bills
 * normally with no seed step.
 *
 * A FAILED read returns `{ engaged: true, readFailed: true }` — fail closed.
 */
export async function readCreditKillSwitch(
  client: PrismaTx | typeof prisma = prisma,
): Promise<CreditKillSwitchState> {
  try {
    const row = await client.creditKillSwitch.findUnique({
      where: { id: CREDIT_KILL_SWITCH_ID },
    });
    if (!row) {
      return { engaged: false, reason: null, engagedBy: null, engagedAt: null, readFailed: false };
    }
    return {
      engaged: row.engaged,
      reason: row.reason,
      engagedBy: row.engagedBy,
      engagedAt: row.engagedAt,
      readFailed: false,
    };
  } catch (err) {
    // FAIL CLOSED. See the file header for why this direction is the opposite of
    // escrow's. Never swallow silently — an unreadable brake is an incident.
    console.error(
      `[credit-kill-switch] READ FAILED — failing CLOSED and refusing all credit spend. ` +
        `Cause: ${err instanceof Error ? err.message : String(err)}`,
    );
    return {
      engaged: true,
      reason: "credit kill-switch state could not be read; refusing to spend (fail closed)",
      engagedBy: null,
      engagedAt: null,
      readFailed: true,
    };
  }
}

export type CreditSpendRefusal =
  | { refused: false }
  | { refused: true; reason: string; readFailed: boolean };

/**
 * The question `debitCredits` asks immediately before charging. Returns a
 * REFUSAL rather than throwing, because a halted debit must reach the UI as a
 * typed result alongside the insufficient-balance case.
 *
 * Deliberately NOT consulted by `refundCredits` or `grantCycleCredits`: those
 * move value BACK to the user, and blocking them during our own incident would
 * only punish the user. See __tests__/kill-switch.test.ts.
 */
export async function creditSpendRefusal(
  client: PrismaTx | typeof prisma = prisma,
): Promise<CreditSpendRefusal> {
  const state = await readCreditKillSwitch(client);
  if (!state.engaged) return { refused: false };
  return {
    refused: true,
    reason:
      `credit spending is HALTED by the Hyper Credit kill switch` +
      (state.reason ? `: ${state.reason}` : ""),
    readFailed: state.readFailed,
  };
}
