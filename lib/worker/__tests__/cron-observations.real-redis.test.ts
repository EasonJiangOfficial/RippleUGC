import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { withCronLock, closeCronLock } from "@/lib/cron-lock";
import { runObservedCron } from "../monitored-cron";
import { closeCronObservations, readCronObservations, writeCronObservation } from "../cron-observations";
const enabled = process.env.HEARTBEAT_LOCAL_REDIS_PROOF === "1";
beforeAll(() => {
  if (!enabled) return;
  vi.stubEnv("REDIS_URL", "redis://127.0.0.1:6396");
  vi.stubEnv("VERCEL_ENV", "development");
  vi.stubEnv("RAILWAY_ENVIRONMENT_NAME", "test");
});
afterAll(async () => { await closeCronLock(); await closeCronObservations(); vi.unstubAllEnvs(); });

it.skipIf(!enabled)("two actual Redis lock contenders execute once and preserve both skip and completion", async () => {
  const job = "escrow-disburse";
  let release!: () => void;
  let entered!: () => void;
  const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  let count = 0;
  const body = async () => { count++; entered(); await hold; };
  await writeCronObservation(job, "registered");
  const winner = runObservedCron(job, () => withCronLock("isolated-observation-race", 5_000, body));
  await enteredPromise;
  const loser = await runObservedCron(job, () => withCronLock("isolated-observation-race", 5_000, body));
  expect(loser).toEqual({ ran: false });
  const pending = await readCronObservations();
  expect(pending.jobs[job]?.["lock-held"]).toBeGreaterThan(0);
  expect(pending.jobs[job]?.returned).toBeUndefined();
  release(); expect((await winner).ran).toBe(true);
  expect(count).toBe(1);
  expect((await readCronObservations()).jobs[job]?.returned).toBeGreaterThan(0);
}, 10_000);

it.skipIf(!enabled)("out-of-order telemetry cannot regress completion and a redeploy does not erase missing-run age", async () => {
  const job = "token-refresh";
  const now = Date.now();
  await writeCronObservation(job, "registered", now - 1_000);
  await writeCronObservation(job, "returned", now);
  await writeCronObservation(job, "returned", now - 500);
  await writeCronObservation(job, "registered", now);
  let row = (await readCronObservations()).jobs[job]!;
  expect(row.returned).toBe(now); expect(row.registered).toBe(now - 1_000); expect(row.enabled).toBe(now - 1_000);
  await writeCronObservation(job, "disabled", now + 1);
  await writeCronObservation(job, "registered", now + 2);
  row = (await readCronObservations()).jobs[job]!;
  expect(row.enabled).toBe(now + 2); expect(row.registered).toBe(now - 1_000);
}, 10_000);
