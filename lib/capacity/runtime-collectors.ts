import { prisma } from "@/lib/prisma";
import { EDIT_REQUEST_CLAIM_WINDOW_MS } from "@/lib/editor/windows";
import { resourceMetric, type RuntimeMetric } from "./runtime-state";

/** Cap external reads; callers retain unknown rather than substituting zero. */
export async function boundedRead<T>(read: Promise<T>, ms = 3000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([read, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("capacity read timed out")), ms); })]); }
  finally { if (timer) clearTimeout(timer); }
}
export function redisMemoryMetric(
  info: string | null,
  configuredLimitBytes = 0,
): RuntimeMetric {
  const field = (name: string) => { const match = info?.match(new RegExp(`^${name}:(\\d+)\\r?$`, "m")); return match ? Number(match[1]) : null; };
  const serverLimit = field("maxmemory");
  const limit = serverLimit && serverLimit > 0
    ? serverLimit
    : configuredLimitBytes > 0
      ? configuredLimitBytes
      : serverLimit;
  return resourceMetric("redis-memory", "Redis memory (server/configured limit)", field("used_memory"), limit, "bytes");
}
export async function collectPostgresConnections(): Promise<RuntimeMetric> {
  try {
    const rows = await prisma.$transaction(async tx => {
      await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '2000ms'");
      return tx.$queryRaw<Array<{ used: bigint; maximum: number }>>`
        SELECT (SELECT COUNT(*) FROM pg_stat_activity WHERE backend_type = 'client backend') AS used,
               current_setting('max_connections')::integer AS maximum`;
    }, { maxWait: 2000, timeout: 3000 });
    return resourceMetric("postgres-connections", "PostgreSQL server connections (not pooler quota)", rows[0] ? Number(rows[0].used) : null, rows[0]?.maximum ?? null);
  } catch { return resourceMetric("postgres-connections", "PostgreSQL server connections (not pooler quota)", null, null); }
}
export function ageMetric(id: string, label: string, ageMinutes: number | null, warnMinutes: number, critMinutes: number, estimated = false): RuntimeMetric {
  return { id, label, used: ageMinutes, limit: critMinutes, unit: "minutes", warnPct: warnMinutes / critMinutes, critPct: 1, recoverPct: warnMinutes / critMinutes / 2, estimated };
}
export async function collectEditingBacklog(now: number): Promise<RuntimeMetric> {
  const label = "Unclaimed editing requests (current pool wait)";
  try {
    const row = await boundedRead(prisma.editRequest.findFirst({
      where: { status: "AVAILABLE", editorUserId: null, creatorUserId: { not: null } },
      orderBy: { claimDeadlineAt: "asc" }, select: { claimDeadlineAt: true },
    }));
    // Re-pooling resets the claim deadline. Original createdAt would falsely
    // report days of waiting for a request which just became available again.
    const age = row ? Math.max(0, now - (row.claimDeadlineAt.getTime() - EDIT_REQUEST_CLAIM_WINDOW_MS)) / 60_000 : 0;
    return ageMetric("editing-requests", label, age, 120, 240);
  } catch { return ageMetric("editing-requests", label, null, 120, 240); }
}
