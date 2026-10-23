/**
 * The BullMQ namespace guard.
 *
 * `.env.local` pairs the LOCAL database (localhost:5433) with PRODUCTION Redis
 * (Railway). Before `getQueuePrefix()` existed, a local dev server wrote its
 * jobs into the SAME `bull:*` keyspace the production Railway worker consumes:
 *
 *   1. a link pasted on :3000 wrote a row to the LOCAL database,
 *   2. `app/api/transcribe/route.ts` enqueued into PRODUCTION Redis,
 *   3. the PRODUCTION worker looked that id up in the PRODUCTION database and
 *      threw `Video not found` (lib/transcription.ts).
 *
 * Transcription was the harmless case. The same Redis carries `publish-post`,
 * so a laptop could hand a REAL publish to the production worker.
 *
 * Two invariants are pinned here:
 *   A. the prefix is derived in exactly ONE place, and an unknown environment
 *      resolves to the NON-production namespace;
 *   B. every BullMQ Queue (producer) and Worker (consumer) site passes it —
 *      producer and consumer disagreeing would be a job that vanishes with no
 *      error at all, strictly worse than the loud failure this replaces.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync, readdirSync } from "fs";
import path from "path";
import { getQueuePrefix } from "@/lib/redis-connection";

const ROOT = process.cwd();

describe("getQueuePrefix — derivation", () => {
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

  it("production Vercel keeps BullMQ's DEFAULT prefix — nothing already queued is stranded", () => {
    process.env.VERCEL_ENV = "production";
    expect(getQueuePrefix()).toBe("bull");
  });

  it("the production Railway worker resolves to the SAME namespace as the production app", () => {
    process.env.RAILWAY_ENVIRONMENT_NAME = "production";
    expect(getQueuePrefix()).toBe("bull");
    // Producer (Vercel) and consumer (Railway) must agree.
    const consumer = getQueuePrefix();
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    process.env.VERCEL_ENV = "production";
    expect(getQueuePrefix()).toBe(consumer);
  });

  it("an UNKNOWN environment — no marker at all — gets the NON-production namespace", () => {
    expect(getQueuePrefix()).toBe("bull-dev");
    expect(getQueuePrefix()).not.toBe("bull");
  });

  it("NODE_ENV=production alone is NOT enough — local `next build && next start` must not claim production's queues", () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(getQueuePrefix()).toBe("bull-dev");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("Vercel preview and a non-production Railway environment are non-production", () => {
    process.env.VERCEL_ENV = "preview";
    expect(getQueuePrefix()).toBe("bull-dev");
    delete process.env.VERCEL_ENV;
    process.env.RAILWAY_ENVIRONMENT_NAME = "staging";
    expect(getQueuePrefix()).toBe("bull-dev");
  });
});

/** Producer + consumer files that construct BullMQ Queues / Workers. */
function queueFiles(): string[] {
  const workerDir = path.join(ROOT, "worker");
  const workerFiles = readdirSync(workerDir)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => path.join("worker", f));
  return ["lib/queue.ts", "lib/portfolio/queue.ts", ...workerFiles];
}

describe("every BullMQ Queue/Worker site is namespaced", () => {
  const files = queueFiles();

  it("finds the known construction sites (a new one must be namespaced too)", () => {
    let sites = 0;
    for (const f of files) {
      const src = readFileSync(path.join(ROOT, f), "utf8");
      sites += (src.match(/\bnew (?:Queue|Worker)[<(]/g) ?? []).length;
    }
    // 23 producers (22 in lib/queue.ts + portfolio) + 23 consumers under worker/.
    expect(sites).toBeGreaterThanOrEqual(46);
  });

  it.each(files)("%s — one prefix: getQueuePrefix() per connection:", (f) => {
    const src = readFileSync(path.join(ROOT, f), "utf8");
    const connections = (src.match(/connection: get(?:Redis|Worker)Connection\(\)/g) ?? []).length;
    if (connections === 0) return; // file constructs no queue/worker
    const prefixes = (src.match(/prefix: getQueuePrefix\(\)/g) ?? []).length;
    expect(prefixes).toBe(connections);
    expect(src).toContain('from "@/lib/redis-connection"');
  });

  it("no file hard-codes its own namespace — the derivation lives ONLY in lib/redis-connection.ts", () => {
    for (const f of files) {
      const src = readFileSync(path.join(ROOT, f), "utf8");
      expect(src, `${f} hard-codes a BullMQ prefix literal`).not.toMatch(
        /prefix:\s*["'`]/,
      );
    }
    const derivation = readFileSync(path.join(ROOT, "lib/redis-connection.ts"), "utf8");
    expect(derivation).toContain('return isProduction ? "bull" : "bull-dev";');
  });
});
