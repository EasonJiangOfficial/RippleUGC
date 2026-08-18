/**
 * READ-ONLY: complete enumeration of every unresolved SystemAlert.
 * Deliberately NOT truncated — completeness is the answer to a health question.
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/zz-alert-sweep.ts
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const now = new Date();

  const unresolved = await prisma.systemAlert.findMany({
    where: { resolvedAt: null },
    orderBy: [{ severity: "asc" }, { lastSeenAt: "desc" }],
    select: {
      id: true, code: true, source: true, severity: true, message: true,
      occurrenceCount: true, firstSeenAt: true, lastSeenAt: true,
    },
  });

  console.log(`\n=== ${unresolved.length} UNRESOLVED SystemAlert rows ===\n`);

  // Group by source/code so 22 identical rows read as one problem.
  const groups = new Map<
    string,
    {
      severity: string; count: number; occurrences: number;
      first: Date; last: Date; sample: string;
    }
  >();
  for (const a of unresolved) {
    const key = `${a.source}/${a.code}`;
    const g = groups.get(key);
    if (!g) {
      groups.set(key, {
        severity: a.severity, count: 1, occurrences: a.occurrenceCount,
        first: a.firstSeenAt, last: a.lastSeenAt,
        sample: (a.message || "").slice(0, 260).replace(/\s+/g, " "),
      });
    } else {
      g.count += 1;
      g.occurrences += a.occurrenceCount;
      if (a.firstSeenAt < g.first) g.first = a.firstSeenAt;
      if (a.lastSeenAt > g.last) g.last = a.lastSeenAt;
    }
  }

  const sorted = [...groups.entries()].sort((a, b) => b[1].last.getTime() - a[1].last.getTime());
  for (const [key, g] of sorted) {
    const ageMin = Math.round((now.getTime() - g.last.getTime()) / 60000);
    const ageStr =
      ageMin < 60 ? `${ageMin}m ago` : ageMin < 1440 ? `${(ageMin / 60).toFixed(1)}h ago` : `${(ageMin / 1440).toFixed(1)}d ago`;
    console.log(`[${g.severity}] ${key}`);
    console.log(`    rows=${g.count} occurrences=${g.occurrences} last=${g.last.toISOString()} (${ageStr})`);
    console.log(`    first=${g.first.toISOString()}`);
    console.log(`    msg: ${g.sample}`);
    console.log();
  }

  // Staleness split: which groups are still actively firing vs long quiet?
  console.log(`=== Still firing (last seen < 60 min) vs stale ===`);
  const live = sorted.filter(([, g]) => now.getTime() - g.last.getTime() < 3600e3);
  const stale = sorted.filter(([, g]) => now.getTime() - g.last.getTime() >= 3600e3);
  console.log(`  ACTIVE (${live.length} group(s)): ${live.map(([k]) => k).join(", ") || "none"}`);
  console.log(`  STALE  (${stale.length} group(s)): ${stale.map(([k]) => k).join(", ") || "none"}`);
  console.log();
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
