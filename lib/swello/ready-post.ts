import { authorizeSwelloSchedule, SwelloAuthorizationRefusal } from "./authorization";
import { swelloScheduleDispatchConfig } from "./config";
import { dispatchSwelloSchedule, type SwelloDispatchResult } from "./dispatcher";
import { SwelloJournalRefusal } from "./operation-journal";
import { SwelloScheduleRefusal } from "./schedule-snapshot";

export type SwelloReadyPostResult =
  | { status: "DISABLED" }
  | { status: "BLOCKED"; reason: string }
  | {
      status: "RECEIPT_PENDING" | "PENDING_CONFIRMATION";
      groupId: string;
      operations: Array<{ operationId: string; result: SwelloDispatchResult | { status: "UNCONFIRMED" } }>;
    }
  /** Swello would not accept this time, so a destination was never sent and is
   * now FAILED (lib/swello/dispatcher.ts). `message` names the next slot. */
  | {
      status: "REFUSED";
      reason: string;
      message: string;
      groupId: string;
      operations: Array<{ operationId: string; result: SwelloDispatchResult | { status: "UNCONFIRMED" } }>;
    };

/** Trusted server caller only: authenticate the actor and choose Swello BEFORE
 * any legacy enqueue/charge transaction. This function owns no outer transaction.
 * Authorization atomically debits and persists the complete group BEFORE HTTP.
 * That is pending delivery, NOT credit-on-provider-acceptance or posted success.
 * Never catch a blocked/uncertain result by falling back to Sheets/PFM or refunding.
 * Shared create/enqueue select it for every new Boosted post. Dispatch readiness
 * is checked here; disabled sending never authorizes a Sheet or native fallback.
 */
export async function submitReadySwelloPost(
  input: { userId: string; scheduledPostId: string },
  dependencies: { fetch?: typeof fetch; now?: () => Date } = {},
): Promise<SwelloReadyPostResult> {
  if (!swelloScheduleDispatchConfig()) return { status: "DISABLED" };
  let authorized;
  try {
    // Replacements/edits need their own confirmed protocol. This coordinator
    // cannot rotate revision, idempotency key, reference, or signed media URL.
    authorized = await authorizeSwelloSchedule({ ...input, revision: 1, transport: "SWELLO" });
  } catch (error) {
    if (error instanceof SwelloAuthorizationRefusal || error instanceof SwelloScheduleRefusal || error instanceof SwelloJournalRefusal) {
      return { status: "BLOCKED", reason: error.reason };
    }
    // An unexpected persistence failure is not proof of a refused remote job
    // or permission to refund. Leave diagnosis to the caller, without secrets.
    throw error;
  }
  const operations: Extract<SwelloReadyPostResult, { groupId: string }>["operations"] = [];
  for (const operationId of authorized.operationIds) {
    let result: (typeof operations)[number]["result"];
    try {
      result = await dispatchSwelloSchedule({ operationId, userId: input.userId }, dependencies);
    } catch {
      // The durable attempt may have committed even when receipt persistence
      // failed. Continue independent siblings, never retry this target here.
      result = { status: "UNCONFIRMED" };
    }
    operations.push({ operationId, result });
  }
  const refused = operations.map(op => op.result).find((result): result is Extract<SwelloDispatchResult, { status: "REFUSED" }> => result.status === "REFUSED");
  if (refused) return { status: "REFUSED", reason: refused.reason, message: refused.message, groupId: authorized.groupId, operations };
  return {
    status: operations.length > 0 && operations.every(op => op.result.status === "RECEIPT_PENDING")
      ? "RECEIPT_PENDING" : "PENDING_CONFIRMATION",
    groupId: authorized.groupId,
    operations,
  };
}
