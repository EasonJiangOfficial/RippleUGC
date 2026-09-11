import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { swelloScheduleDispatchConfig } from "./config";
import { dispatchSwelloSchedule, type SwelloDispatchResult } from "./dispatcher";

/** A bounded page of the durable outbox, not another authorization path.
 * Persist nextAfterId between pages so refused old rows cannot starve siblings.
 * Reset it to null after a short page to begin the next sweep. No new media,
 * debit or operation is created; the dispatcher rechecks the whole paid group
 * under locks and CAS-claims only an untouched INTENT before any HTTP.
 *
 * ⛳ A PAGE THAT DID NOTHING MUST NOT READ LIKE A PAGE THAT DID EVERYTHING.
 * THIS IS THE MONEY OUTBOX. Every per-row dispatch failure is caught here so a
 * dead sibling cannot strand the rest of the page — that part is deliberate and
 * unchanged. What was NOT deliberate is that the caller could not tell the two
 * cases apart: five thrown dispatches and five accepted schedules both returned
 * five results and a cursor that had moved past all of them, and the worker's
 * heartbeat reported `ADVANCED` either way (worker/swello-intent-recovery.ts:42
 * counts `results.length`). A page where nothing moved is now stated as a fact
 * in the return value — `failed`, `sent`, `skipped` and one `status` verdict —
 * so the caller can page an operator instead of reporting progress it did not
 * make.
 *
 * ⚠️ THE CURSOR STILL ADVANCES PAST A FAILED ROW, ON PURPOSE. Re-serving the
 * same failing row every tick is the starvation this cursor exists to prevent,
 * and a short page resets it to null so a later sweep returns to that row
 * anyway. Honesty here is the REPORT, not a stuck cursor.
 */
export async function recoverSwelloIntents(
  input: { limit?: number; afterId?: string; userId?: string } = {},
  dependencies: Parameters<typeof dispatchSwelloSchedule>[1] = {},
) {
  const limit = input.limit ?? 25;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || input.userId === "" || input.afterId === "") {
    throw new Error("Invalid Swello recovery bounds");
  }
  const results: Array<{ operationId: string; result: SwelloDispatchResult | { status: "ERROR" } }> = [];
  const summary = (nextAfterId: string | null) => {
    const failed = results.filter(row => row.result.status === "ERROR").length;
    const skipped = results.filter(row => row.result.status === "SKIPPED").length;
    return {
      results, nextAfterId, examined: results.length, sent: results.length - failed - skipped, skipped, failed,
      // IDLE: nothing to do. PAGE_FAILED: a non-empty page where EVERY row threw
      // — indistinguishable from success before this, and never "ok".
      status: !results.length ? "IDLE" as const : failed === results.length ? "PAGE_FAILED" as const : failed ? "PARTIAL" as const : "OK" as const,
    };
  };
  if (!(await swelloScheduleDispatchConfig())) return summary(null);
  const rows = await prisma.swelloOperation.findMany({
    where: {
      action: "SCHEDULE", state: "INTENT", authorizationSnapshot: { not: Prisma.AnyNull },
      firstAttemptAt: null, attemptToken: null, leaseExpiresAt: null,
      ...(input.afterId ? { id: { gt: input.afterId } } : {}),
      scheduledPost: { publishTransport: "SWELLO", ...(input.userId ? { userId: input.userId } : {}) },
    },
    select: { id: true, scheduledPost: { select: { userId: true } } },
    orderBy: { id: "asc" }, take: limit,
  });
  for (const row of rows) {
    try {
      results.push({ operationId: row.id, result: await dispatchSwelloSchedule({ operationId: row.id, userId: row.scheduledPost.userId }, dependencies) });
    } catch {
      // One database/provider persistence failure must not strand untouched
      // siblings. The journal alone decides whether a later run may send.
      // Never include provider envelopes, media URLs or secrets in the report.
      results.push({ operationId: row.id, result: { status: "ERROR" } });
    }
  }
  return summary(rows.length === limit ? rows.at(-1)!.id : null);
}
