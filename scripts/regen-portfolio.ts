/**
 * One-off: enqueue an admin (unlimited) portfolio regeneration, mirroring
 * POST /api/admin/portfolio-builder/portfolios/[id]/regenerate.
 * Usage: tsx scripts/regen-portfolio.ts <portfolioId>  (needs DATABASE_URL + REDIS_URL)
 */
import { prisma } from "@/lib/prisma";
import { enqueuePortfolioJob } from "@/lib/portfolio/queue";

async function main(): Promise<void> {
  const id = process.argv[2];
  if (!id) throw new Error("pass a portfolioId");
  const portfolio = await prisma.portfolio.findUnique({ where: { id } });
  if (!portfolio || portfolio.status === "DELETED") throw new Error("not found");
  if (portfolio.status === "PENDING" || portfolio.status === "GENERATING") {
    throw new Error(`busy: ${portfolio.status}`);
  }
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
  console.log(`queued regen: ${portfolio.slug} (${portfolio.subdomain}) jobId=${jobId} bull=${bullJobId}`);
}

void main().then(() => process.exit(0)).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
