import { PrismaClient } from "@prisma/client";
import { enqueuePortfolioJob } from "@/lib/portfolio/queue";
const PORTFOLIO_ID = "cmphfarkb0000la04uv22f5xm";
(async () => {
  const prisma = new PrismaClient();
  const stuck = await prisma.portfolioJob.findMany({ where: { portfolioId: PORTFOLIO_ID, status: { in: ["QUEUED", "RUNNING"] } } });
  for (const j of stuck) {
    await prisma.portfolioJob.update({ where: { id: j.id }, data: { status: "FAILED", finishedAt: new Date(), errorMessage: "Reset before scratch regen" } });
  }
  await prisma.portfolio.update({ where: { id: PORTFOLIO_ID }, data: { status: "GENERATION_FAILED", generationError: "Reset" } });
  const { jobId } = await prisma.$transaction(async (tx) => {
    await tx.portfolio.update({ where: { id: PORTFOLIO_ID }, data: { briefVersion: { increment: 1 }, regenerationCount: { increment: 1 }, status: "GENERATING", generationError: null } });
    const job = await tx.portfolioJob.create({ data: { portfolioId: PORTFOLIO_ID, type: "REGENERATION", status: "QUEUED", feedback: null } });
    return { jobId: job.id };
  });
  const bullJobId = await enqueuePortfolioJob({ portfolioId: PORTFOLIO_ID, jobId, type: "REGENERATION", forceFreshGenerate: true });
  await prisma.portfolioJob.update({ where: { id: jobId }, data: { bullJobId } });
  console.log(`Scratch regen jobId=${jobId} (forceFreshGenerate=true)`);
  await prisma.$disconnect(); process.exit(0);
})().catch(e => { console.error("ERR:", e.message); process.exit(1); });
