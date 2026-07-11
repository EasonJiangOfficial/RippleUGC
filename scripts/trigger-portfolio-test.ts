import { PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";
import { enqueuePortfolioJob } from "@/lib/portfolio/queue";
const PORTFOLIO_ID = "cmphfarkb0000la04uv22f5xm";
(async () => {
  const p = new PrismaClient(boundedDatasourcesFromEnv());
  const stuck = await p.portfolioJob.findMany({ where: { portfolioId: PORTFOLIO_ID, status: { in: ["QUEUED", "RUNNING"] } } });
  for (const j of stuck) await p.portfolioJob.update({ where: { id: j.id }, data: { status: "FAILED", finishedAt: new Date(), errorMessage: "Reset" } });
  await p.portfolio.update({ where: { id: PORTFOLIO_ID }, data: { status: "GENERATION_FAILED", generationError: "Reset" } });
  const { jobId } = await p.$transaction(async (tx) => {
    await tx.portfolio.update({ where: { id: PORTFOLIO_ID }, data: { briefVersion: { increment: 1 }, regenerationCount: { increment: 1 }, status: "GENERATING", generationError: null } });
    const job = await tx.portfolioJob.create({ data: { portfolioId: PORTFOLIO_ID, type: "REGENERATION", status: "QUEUED", feedback: null } });
    return { jobId: job.id };
  });
  const bullJobId = await enqueuePortfolioJob({ portfolioId: PORTFOLIO_ID, jobId, type: "REGENERATION", forceFreshGenerate: true });
  await p.portfolioJob.update({ where: { id: jobId }, data: { bullJobId } });
  console.log(`Final verify regen jobId=${jobId}`);
  await p.$disconnect(); process.exit(0);
})().catch(e => { console.error("ERR:", e.message); process.exit(1); });
