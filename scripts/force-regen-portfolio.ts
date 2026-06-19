/**
 * One-off: force-reset a portfolio stuck in GENERATING (e.g. the worker was
 * redeployed mid-build and left the status stranded) and re-enqueue a fresh
 * regeneration. Usage:
 *   npx dotenv -e <env> -- npx tsx scripts/force-regen-portfolio.ts <portfolioId>
 */
import { prisma } from "@/lib/prisma";
import { enqueuePortfolioJob } from "@/lib/portfolio/queue";

async function main(): Promise<void> {
  const id = process.argv[2];
  if (!id) throw new Error("pass a portfolioId");
  const portfolio = await prisma.portfolio.findUnique({ where: { id } });
  if (!portfolio || portfolio.status === "DELETED") throw new Error("not found");

  // Unstick: clear the stranded GENERATING so the transaction below can claim it.
  // The value is transient (the transaction immediately re-sets GENERATING); the
  // deployed banner is driven by paidAt, not this status.
  await prisma.portfolio.update({
    where: { id },
    data: { status: "PAID", generationError: null },
  });

  const { jobId } = await prisma.$transaction(async (tx) => {
    await tx.portfolio.update({
      where: { id },
      data: {
        briefVersion: { increment: 1 },
        regenerationCount: { increment: 1 },
        status: "GENERATING",
        generationError: null,
      },
    });
    const job = await tx.portfolioJob.create({
      data: { portfolioId: id, type: "REGENERATION", status: "QUEUED", feedback: null },
    });
    return { jobId: job.id };
  });
  const bullJobId = await enqueuePortfolioJob({
    portfolioId: id,
    jobId,
    type: "REGENERATION",
    forceFreshGenerate: true,
  });
  await prisma.portfolioJob.update({ where: { id: jobId }, data: { bullJobId } });
  console.log(`force-regen queued: ${portfolio.slug} (was ${portfolio.status}) jobId=${jobId} bull=${bullJobId}`);
}

void main().then(() => process.exit(0)).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
