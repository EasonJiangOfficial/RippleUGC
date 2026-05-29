/**
 * Worker dispatch entrypoint.
 *
 * Railway runs this ONE repo across several services (Scheduler-Poster,
 * Inspiration-Scraper, prepost-warmup, Portfolio-builder). They all share the
 * repo's `railway.toml` start command, so historically every service ran
 * `worker/index.ts` — which meant Portfolio-builder also drained the shared
 * publish/cron/email/warmup queues, racing the dedicated services (this caused
 * the post-success email loss: a replica without RESEND_API_KEY claimed an
 * email and failed it on the broken SES fallback).
 *
 * This entrypoint selects the worker by `WORKER_ROLE`:
 *   - unset / anything but "portfolio"  → worker/index.ts  (UNCHANGED default —
 *     preserves prior behavior for every service that doesn't set the var)
 *   - "portfolio"                        → worker/portfolio.ts (portfolio
 *     generation only; Portfolio-builder sets WORKER_ROLE=portfolio)
 *
 * Importing a worker module runs its setup side-effects (queue/worker
 * registration), so the dynamic import IS the start.
 */
async function main(): Promise<void> {
  const role = (process.env.WORKER_ROLE ?? "main").trim().toLowerCase();
  if (role === "portfolio") {
    console.log("[worker-start] WORKER_ROLE=portfolio → worker/portfolio.ts");
    await import("./portfolio");
  } else {
    console.log(`[worker-start] WORKER_ROLE=${role || "main"} → worker/index.ts`);
    await import("./index");
  }
}

main().catch((err) => {
  console.error("[worker-start] fatal startup error:", err);
  process.exit(1);
});
