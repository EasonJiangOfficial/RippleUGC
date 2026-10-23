/**
 * The NON-BullMQ Redis namespace guard — sibling of
 * `__tests__/queue-prefix-namespace.test.ts`.
 *
 * `988dacee0` namespaced the 23 BullMQ queues but left every other Redis key
 * shared: `.env.local` points `REDIS_URL` at PRODUCTION Redis, so a laptop's
 * cron locks, rate-limit counters, dedup markers and vendor budget counters all
 * wrote into the production keyspace.
 *
 * The sharp one is `withCronLock`: it exists so exactly ONE replica runs a
 * sweep per tick, so a laptop taking `lock:cron:<name>` makes the REAL
 * production worker skip its tick and believe a sibling replica holds it — a
 * silent outage of a scheduled job, caused by `npm run dev`.
 *
 * Three invariants are pinned here:
 *   A. there is exactly ONE environment check for BOTH namespaces, and an
 *      unknown environment resolves to the DEV namespace, never production's;
 *   B. production's keys keep the names they have today (prefix `""`) — a
 *      rename would drop live counters and orphan any lock currently held;
 *   C. every non-BullMQ ioredis client passes `keyPrefix: getKeyPrefix()`, so
 *      a new key site cannot forget the namespace and a reader and a writer
 *      cannot disagree.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, readdirSync } from "fs";
import path from "path";
import {
  getKeyPrefix,
  isProductionRedisEnv,
  postEventsChannel,
} from "@/lib/redis-namespace";
import { getQueuePrefix } from "@/lib/redis-connection";

const ROOT = process.cwd();

describe("getKeyPrefix — derivation", () => {
  const saved = {
    VERCEL_ENV: process.env.VERCEL_ENV,
    RAILWAY_ENVIRONMENT_NAME: process.env.RAILWAY_ENVIRONMENT_NAME,
  };

  beforeEach(() => {
    delete process.env.VERCEL_ENV;
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("production keeps its EXISTING, un-prefixed key names — nothing live is renamed or orphaned", () => {
    process.env.VERCEL_ENV = "production";
    expect(getKeyPrefix()).toBe("");
    expect(postEventsChannel("p1")).toBe("post-events:p1");

    delete process.env.VERCEL_ENV;
    process.env.RAILWAY_ENVIRONMENT_NAME = "production";
    expect(getKeyPrefix()).toBe("");
  });

  it("an UNKNOWN environment — no marker at all — gets the DEV namespace, never production's", () => {
    expect(isProductionRedisEnv()).toBe(false);
    expect(getKeyPrefix()).toBe("dev:");
    expect(getKeyPrefix()).not.toBe("");
    expect(postEventsChannel("p1")).toBe("dev:post-events:p1");
  });

  it("NODE_ENV=production alone is NOT enough — local `next build && next start` must not claim production's keys", () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(getKeyPrefix()).toBe("dev:");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("Vercel preview and a non-production Railway environment are non-production", () => {
    process.env.VERCEL_ENV = "preview";
    expect(getKeyPrefix()).toBe("dev:");
    delete process.env.VERCEL_ENV;
    process.env.RAILWAY_ENVIRONMENT_NAME = "staging";
    expect(getKeyPrefix()).toBe("dev:");
  });

  it("the queue namespace and the key namespace agree — ONE environment check, not two", () => {
    expect(getQueuePrefix()).toBe("bull-dev");
    expect(getKeyPrefix()).toBe("dev:");

    process.env.VERCEL_ENV = "production";
    expect(getQueuePrefix()).toBe("bull");
    expect(getKeyPrefix()).toBe("");
  });

  it("the environment check is written ONCE — lib/redis-connection.ts re-uses it rather than re-reading env", () => {
    const conn = readFileSync(path.join(ROOT, "lib/redis-connection.ts"), "utf8");
    expect(conn).toContain('import { isProductionRedisEnv } from "@/lib/redis-namespace"');
    expect(conn, "getQueuePrefix must not re-read the environment itself").not.toMatch(
      /VERCEL_ENV|RAILWAY_ENVIRONMENT_NAME/,
    );
    const ns = readFileSync(path.join(ROOT, "lib/redis-namespace.ts"), "utf8");
    expect(ns).toContain('return isProductionRedisEnv() ? "" : "dev:";');
  });
});

/**
 * Every file that constructs its own ioredis client for NON-BullMQ keys.
 * BullMQ's connections (`lib/redis-connection.ts`) are deliberately absent:
 * they carry BullMQ's own `prefix: getQueuePrefix()`, and a `keyPrefix` there
 * would namespace those keys TWICE.
 */
const NON_BULLMQ_CLIENT_FILES = [
  "lib/alerts/throttle.ts",
  "lib/auth/two-factor-store.ts",
  "lib/cron-lock.ts",
  "lib/drive/access-token.ts",
  "lib/oauth-connect-start.ts",
  "lib/oauth-pfm-pending-attach.ts",
  "lib/oauth-state.ts",
  "lib/portfolio/rate-limit.ts",
  "lib/rate-limit.ts",
  "lib/redis-pubsub.ts",
  "lib/worker-heartbeat.ts",
];

describe("every non-BullMQ Redis client is namespaced", () => {
  it.each(NON_BULLMQ_CLIENT_FILES)(
    "%s — one keyPrefix: getKeyPrefix() per ioredis client",
    (f) => {
      const src = readFileSync(path.join(ROOT, f), "utf8");
      const clients = (src.match(/new IORedis\(/g) ?? []).length;
      expect(clients).toBeGreaterThan(0);
      const prefixes = (src.match(/keyPrefix: getKeyPrefix\(\)/g) ?? []).length;
      expect(prefixes).toBe(clients);
      expect(src).toContain('from "@/lib/redis-namespace"');
    },
  );

  it("no file hard-codes its own key namespace — the derivation lives ONLY in lib/redis-namespace.ts", () => {
    for (const f of NON_BULLMQ_CLIENT_FILES) {
      const src = readFileSync(path.join(ROOT, f), "utf8");
      expect(src, `${f} hard-codes a keyPrefix literal`).not.toMatch(
        /keyPrefix:\s*["'`]/,
      );
      expect(src, `${f} re-reads the environment instead of importing the check`).not.toMatch(
        /VERCEL_ENV|RAILWAY_ENVIRONMENT_NAME/,
      );
    }
  });

  it("the list above is COMPLETE — a new ioredis client anywhere in lib/ must be added to it", async () => {
    const found = readdirSync(path.join(ROOT, "lib"), { recursive: true })
      .map((e) => `lib/${String(e).split(path.sep).join("/")}`)
      .filter((f) => f.endsWith(".ts") && !f.includes("__tests__"))
      .filter((f) => readFileSync(path.join(ROOT, f), "utf8").includes("new IORedis("))
      .sort();
    expect(found).toEqual([...NON_BULLMQ_CLIENT_FILES].sort());
  });

  it("BullMQ's own connections do NOT also carry keyPrefix — that would namespace queue keys twice", () => {
    const conn = readFileSync(path.join(ROOT, "lib/redis-connection.ts"), "utf8");
    expect(conn).not.toContain("keyPrefix");
  });

  it("the pub/sub CHANNEL is namespaced by both sides — keyPrefix does not cover channels", () => {
    const pubsub = readFileSync(path.join(ROOT, "lib/redis-pubsub.ts"), "utf8");
    const route = readFileSync(
      path.join(ROOT, "app/api/posts/[id]/events/route.ts"),
      "utf8",
    );
    // Publisher and subscriber both call the ONE helper, and neither builds the
    // channel name by hand.
    expect(pubsub).toContain("pub.publish(postEventsChannel(postId)");
    expect(route).toContain("postEventsChannel(id)");
    for (const [name, src] of [["lib/redis-pubsub.ts", pubsub], ["events/route.ts", route]] as const) {
      expect(src, `${name} builds the channel name by hand`).not.toMatch(
        /["'`]post-events:\$\{/,
      );
    }
  });
});
