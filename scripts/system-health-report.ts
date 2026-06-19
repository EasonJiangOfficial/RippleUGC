/**
 * #100 system-health diagnostic — READ-ONLY.
 *
 * Dumps every open SystemAlert (resolvedAt = null) grouped by source/code, with
 * the WORKER_STALLED contexts broken out (service + how stale), so we can see
 * exactly what the "23 open alerts / workers stalling / not scraping" picture
 * is without touching prod by hand. Optionally reads live worker heartbeats
 * from Redis when REDIS_URL is set (skips gracefully otherwise).
 *
 * Run with prod creds, e.g. from the repo root with a populated .env.local:
 *   dotenv -e .env.local -- npx tsx scripts/system-health-report.ts
 */
import { prisma } from "@/lib/prisma";

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

async function main(): Promise<void> {
  const open = await prisma.systemAlert.findMany({
    where: { resolvedAt: null },
    orderBy: [{ severity: "asc" }, { lastSeenAt: "desc" }],
    select: {
      severity: true,
      source: true,
      code: true,
      message: true,
      context: true,
      occurrenceCount: true,
      reopenCount: true,
      firstSeenAt: true,
      lastSeenAt: true,
    },
  });

  console.log(`\n================ OPEN SYSTEM ALERTS: ${open.length} ================\n`);

  // --- Group by source/code, ranked by total occurrences ---
  const byCode = new Map<
    string,
    { rows: number; occ: number; severity: string; lastSeen: Date }
  >();
  for (const a of open) {
    const key = `${a.severity.padEnd(8)} ${a.source}/${a.code}`;
    const prev = byCode.get(key);
    byCode.set(key, {
      rows: (prev?.rows ?? 0) + 1,
      occ: (prev?.occ ?? 0) + a.occurrenceCount,
      severity: a.severity,
      lastSeen:
        !prev || a.lastSeenAt > prev.lastSeen ? a.lastSeenAt : prev.lastSeen,
    });
  }
  console.log("--- by source/code (rows × total occurrences, newest) ---");
  for (const [key, v] of [...byCode.entries()].sort((a, b) => b[1].occ - a[1].occ)) {
    console.log(
      `  ${key}  →  ${v.rows} row(s), ${v.occ} occ, last ${v.lastSeen.toISOString()}`,
    );
  }

  // --- Worker-stall / scrape detail (the heartbeat alerts carry the why) ---
  console.log("\n--- worker-stall / scrape-relevant alerts (with context) ---");
  const relevant = open.filter(
    (a) =>
      /STALL|HEARTBEAT|SCRAPE|WORKER|QUEUE|REDIS|CRON/i.test(a.code) ||
      /STALL|HEARTBEAT|SCRAPE|WORKER/i.test(a.source),
  );
  if (relevant.length === 0) {
    console.log("  (none matched worker/scrape patterns)");
  }
  for (const a of relevant) {
    const ctx = asRecord(a.context);
    console.log(`  [${a.severity}] ${a.code} ×${a.occurrenceCount} — ${a.message}`);
    if (ctx.service || ctx.ageMinutes || ctx.lastRunAt) {
      console.log(
        `      service=${String(ctx.service ?? "?")} ageMin=${String(
          ctx.ageMinutes ?? "?",
        )} lastRunAt=${String(ctx.lastRunAt ?? "?")} lastStatus=${String(
          ctx.lastStatus ?? "?",
        )}`,
      );
    }
  }

  // --- Full compact list ---
  console.log("\n--- all open alerts (compact) ---");
  for (const a of open) {
    console.log(
      `  [${a.severity}] ${a.source}/${a.code} ×${a.occurrenceCount} (reopen ${a.reopenCount}) — ${a.message.slice(0, 130)}`,
    );
  }

  // --- Optional: live worker heartbeats from Redis ---
  if (process.env.REDIS_URL) {
    try {
      const { readAllHeartbeats } = await import("@/lib/worker-heartbeat");
      const hb = await readAllHeartbeats();
      console.log("\n--- live worker heartbeats (Redis) ---");
      for (const [name, s] of Object.entries(hb.services)) {
        const svc = s as { lastRunAt: string; stale: boolean; status?: string };
        console.log(
          `  ${name.padEnd(24)} stale=${svc.stale} lastRunAt=${svc.lastRunAt} status=${svc.status ?? "?"}`,
        );
      }
    } catch (err) {
      console.log(`\n(heartbeat read skipped: ${(err as Error).message})`);
    }
  } else {
    console.log("\n(REDIS_URL not set — skipping live heartbeat read; alert contexts above still show stalls)");
  }

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
