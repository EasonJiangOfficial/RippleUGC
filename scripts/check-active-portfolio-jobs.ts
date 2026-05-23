/**
 * Pre-merge safety check: refuse to land any change that could touch the
 * portfolio worker pipeline while a regen is mid-flight.
 *
 * Usage: `npx tsx scripts/check-active-portfolio-jobs.ts`
 *
 * Exits 0 when the queue is clean (no RUNNING or QUEUED jobs).
 * Exits 1 (with a printed table) when there's an active job — the caller
 * should hold the merge until it finishes.
 */
import { config } from "dotenv";
import { resolve } from "path";

config({ path: resolve(process.cwd(), ".env.local") });

import { prisma } from "../lib/prisma";

async function main(): Promise<void> {
  const active = await prisma.portfolioJob.findMany({
    where: { status: { in: ["RUNNING", "QUEUED"] } },
    select: {
      id: true,
      status: true,
      type: true,
      portfolioId: true,
      createdAt: true,
      startedAt: true,
    },
    orderBy: { createdAt: "desc" },
    take: 10,
  });

  if (active.length === 0) {
    console.log("OK — no active portfolio jobs (RUNNING or QUEUED).");
    process.exit(0);
  }

  console.error(`HOLD — ${active.length} active portfolio job(s):`);
  console.table(active);
  process.exit(1);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error("Check failed:", message);
  process.exit(2);
});
