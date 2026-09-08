import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { swelloScheduleDispatchConfig } from "./config";
import { dispatchSwelloSchedule, type SwelloDispatchResult } from "./dispatcher";

/** A bounded page of the durable outbox, not another authorization path.
 * Persist nextAfterId between pages so refused old rows cannot starve siblings.
 * Reset it to null after a short page to begin the next sweep. No new media,
 * debit or operation is created; the dispatcher rechecks the whole paid group
 * under locks and CAS-claims only an untouched INTENT before any HTTP.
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
  if (!swelloScheduleDispatchConfig()) return { results, nextAfterId: null };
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
  return { results, nextAfterId: rows.length === limit ? rows.at(-1)!.id : null };
}
