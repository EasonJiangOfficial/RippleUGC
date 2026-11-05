/**
 * "Worker runs separately on Railway — never import worker code into Next.js
 * app" (CLAUDE.md). The routes that queue a first scrape or refresh a student
 * only ENQUEUE through lib/queue.ts; nothing under app/ or lib/ may import a
 * module from worker/.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(path.join(ROOT, dir))) {
    if (name === "node_modules" || name === "__tests__") continue;
    const rel = path.join(dir, name);
    if (statSync(path.join(ROOT, rel)).isDirectory()) out.push(...sources(rel));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(rel);
  }
  return out;
}
/**
 * Pre-existing, deliberate: the route documents that the digest sweep is
 * import-safe outside the worker (prisma + Discord only). Listed so a NEW
 * import fails; not a licence to add another.
 */
const KNOWN = new Set(["app/api/brand/messaging/discord/send-digest-now/route.ts"]);
const WORKER_IMPORT = /(?:from\s+|import\(\s*|require\(\s*)["'](?:@\/worker\/|(?:\.\.\/)+worker\/)/;

describe("no app or lib module imports worker code", () => {
  it.each(["app", "lib"])("%s/** never imports from worker/", (dir) => {
    const offenders = sources(dir).filter((f) => !KNOWN.has(f) && WORKER_IMPORT.test(readFileSync(path.join(ROOT, f), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("the guard catches a worker import (self-check)", () => {
    expect(WORKER_IMPORT.test('import { x } from "@/worker/public-handle-first-scrape";')).toBe(true);
    expect(WORKER_IMPORT.test('const m = await import("../../worker/scrape");')).toBe(true);
    expect(WORKER_IMPORT.test('import { enqueuePublicHandleFirstScrape } from "@/lib/queue";')).toBe(false);
  });

  it("the new routes reach the worker only through lib/queue.ts", () => {
    for (const f of [
      "lib/sync/first-sync-on-attach.ts",
      "app/api/org/members/[creatorId]/refresh/route.ts",
      "app/api/campaigns/[id]/accounts/route.ts",
      "lib/org/member-account-edit.ts",
    ]) {
      expect(readFileSync(path.join(ROOT, f), "utf8"), f).not.toMatch(/bullmq/);
    }
  });
});
