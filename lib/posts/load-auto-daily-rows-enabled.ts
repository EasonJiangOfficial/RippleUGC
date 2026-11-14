/** Server read of Settings -> My planner's template-row switch (owner 2026-11-14). */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Workers can run before the column is migrated. P2022 keeps the default ON;
 * every other error propagates. Never pass a transaction: catching a missing
 * column would still leave it aborted.
 */
export async function loadAutoDailyRowsEnabled(
  userId: string,
  db: Pick<Prisma.TransactionClient, "user"> = prisma,
): Promise<boolean> {
  try {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { autoDailyRowsEnabled: true },
    });
    return user?.autoDailyRowsEnabled !== false;
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code !== "P2022") throw err;
    console.warn("[auto-daily-rows] User.autoDailyRowsEnabled not migrated yet; using the default");
    return true;
  }
}
