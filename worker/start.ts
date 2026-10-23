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
/**
 * ⛳ THE PROCESS CLOCK IS UTC, AND NOW SOMETHING SAYS SO.
 *
 * Every one of worker/index.ts's 52 `cron.schedule("<expr>", …)` calls is
 * commented "UTC", and none of them passed node-cron's `{ timezone }` option —
 * node-cron 4.6.0 defaults to the CONTAINER's local time, and nothing in the
 * repo asserted `TZ`. So the claim rested entirely on an unasserted environment
 * default: set `TZ=America/New_York` on a Railway worker service (or inherit a
 * non-UTC image default) and every schedule shifts by five hours. The
 * grant-first invariant survives that (both money crons shift together), but
 * `utcDateKey` scrape dedup, `shouldRunAutoRefresh`'s UTC-day gate and the
 * payday roster ("periodEnd on today's UTC day") all read the WRONG DAY.
 *
 * Pinned HERE, before the dynamic `import()` that is the actual start, because
 * ESM imports are hoisted — a top-level assignment inside worker/index.ts would
 * run after every module it imports had already read the clock. Node
 * invalidates its timezone cache when `process.env.TZ` is written, so every
 * `Date` and every cron registration after this line agrees.
 *
 * `railway.toml`'s `startCommand` is `npx tsx worker/start.ts`, so this is the
 * only live entrypoint; worker/index.ts pins nothing of its own on purpose,
 * because there it would be too late to be true.
 */
function pinUtcClock(): void {
  const inherited = process.env.TZ;
  if (inherited && inherited !== "UTC") {
    console.warn(
      `[worker-start] TZ=${inherited} inherited from the environment — overriding to UTC. ` +
        `Every cron comment in worker/index.ts says UTC and the day-keyed crons ` +
        `(scrape dedup, auto-refresh, the payday roster) require it.`,
    );
  }
  process.env.TZ = "UTC";
}

async function main(): Promise<void> {
  pinUtcClock();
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
