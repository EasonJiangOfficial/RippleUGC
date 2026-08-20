/**
 * The Apify integration is GONE — and must stay gone, except for one row.
 *
 * WHAT WAS DELETED. `lib/apify/` (client + facebook-posts + social-posts
 * mappers), `worker/facebook-metrics-refresh.ts`, `worker/social-metrics-
 * refresh.ts`, and the two `roles.has("enrich")` crons in worker/index.ts that
 * fired them (every 6 hours, offset 30 minutes apart). Apify existed only as a
 * provider-independent way to read a creator's back catalogue, on the belief
 * that Outstand could not — that belief was wrong, so the reason to exist was
 * gone. Facebook view metrics now come from the Post for Me feed sync ALONE.
 *
 * WHY A GUARD AND NOT JUST tsc. A deletion branch is not finished when it
 * compiles. `tsc` catches a dangling static import, but it says nothing about
 * the residue that actually rots:
 *
 *   - a `process.env.APIFY_TOKEN` read that can never be satisfied again,
 *     leaving a feature flag that silently gates nothing;
 *   - a `safeWithCronLock("facebook-metrics-refresh", …)` site that keeps
 *     taking a lock for a job that no longer exists;
 *   - the whole tree quietly reappearing in a later merge, because nothing
 *     asserts it should not.
 *
 * THE ONE DELIBERATE EXCEPTION. `lib/usage/cost-model.ts` still carries the
 * `apify` / `actor-run` RATE_TABLE entry. That is a HISTORICAL rate, not live
 * code: UsageEvent rows with provider "apify" are already persisted in
 * production, and `findRate()` must keep pricing them or past months stop
 * reporting. No new "apify" rows can be created — nothing meters against that
 * provider any more — so the entry is frozen, not dead. It is asserted here,
 * beside the deletion guard, so a future "finish the cleanup" sweep that reads
 * this file sees the carve-out instead of removing the row and breaking the
 * usage report for every prior month. That row already has its own coverage in
 * lib/usage/__tests__/cost-model.test.ts ("wildcard model ('') matches any
 * model string for a unit-priced op like actor-run") — it is NOT re-asserted
 * here, only flagged, because duplicating it would prove nothing twice.
 *
 * Explanatory COMMENTS naming Apify are expected and are not matched — the
 * removal deliberately left the history in place. Only executable references
 * are guarded.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const SKIP_DIRS = new Set([
  "node_modules", ".next", ".git", "dist", "out", "coverage", ".vercel",
  ".turbo", "public", ".claude", ".grok",
]);

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, acc);
    else if (/\.tsx?$/.test(full)) acc.push(full);
  }
  return acc;
}

// This guard file quotes the very patterns it forbids, so it excludes itself.
const SELF = "__tests__/apify-integration-removed.test.ts";
const SOURCE_FILES = walk(ROOT);
const rel = (f: string) => f.slice(ROOT.length + 1);

/**
 * Strip line and block comments so a historical note ("the now-deleted Apify
 * facebook-metrics-refresh dual writer") never reads as a live reference.
 * Deliberately crude — it only has to be safe for the patterns below, and it
 * errs toward removing MORE text, which can only cause a miss, never a false
 * failure. Template literals and strings containing `//` are the known
 * imprecision; none of the guarded patterns live inside one.
 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
}

const CODE = SOURCE_FILES
  .map((f) => ({ file: rel(f), code: stripComments(readFileSync(f, "utf8")) }))
  .filter((f) => f.file !== SELF);

/** Files whose code matches `re`, as "path:line" strings for a readable failure. */
function hits(re: RegExp): string[] {
  const found: string[] = [];
  for (const { file, code } of CODE) {
    code.split("\n").forEach((line, i) => {
      if (re.test(line)) found.push(`${file}:${i + 1}  ${line.trim()}`);
    });
  }
  return found;
}

describe("the deleted Apify tree does not exist on disk", () => {
  it("lib/apify/ is gone, mappers and fixtures with it", () => {
    expect(existsSync(join(ROOT, "lib/apify"))).toBe(false);
  });

  it("both Apify scraper workers are gone", () => {
    expect(existsSync(join(ROOT, "worker/facebook-metrics-refresh.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "worker/social-metrics-refresh.ts"))).toBe(false);
  });

  it("the shared write guard lives at lib/metrics/, its Apify-flavoured home gone", () => {
    expect(existsSync(join(ROOT, "lib/metrics/metrics-update.ts"))).toBe(true);
    expect(existsSync(join(ROOT, "lib/apify/metrics-update.ts"))).toBe(false);
  });
});

describe("no executable reference to the deleted tree survives", () => {
  it("nothing imports or requires anything under lib/apify", () => {
    // Catches `from "@/lib/apify/…"`, `from "../apify/…"`, `require("…/apify/…")`
    // and `await import("…/apify/…")` alike.
    expect(hits(/["'][^"']*\/apify\/[^"']*["']/)).toEqual([]);
  });

  it("nothing imports the deleted metrics-refresh workers", () => {
    expect(hits(/["'][^"']*(facebook|social)-metrics-refresh["']/)).toEqual([]);
  });

  it("no symbol from the deleted workers is referenced", () => {
    expect(hits(/\brun(FacebookMetricsRefresh|SocialMetricsRefresh)\b/)).toEqual([]);
  });

  it("no cron takes a lock for a job that no longer exists", () => {
    // A surviving `safeWithCronLock("facebook-metrics-refresh", …)` would keep
    // reserving a 55-minute lock every 6 hours for nothing.
    expect(hits(/CronLock|withCronLock/i).filter((h) => /metrics-refresh/.test(h))).toEqual([]);
  });
});

describe("the dead feature flag is gone, not merely unused", () => {
  it("no code reads an APIFY_* environment variable", () => {
    // APIFY_TOKEN gated the Facebook job; APIFY_SOCIAL_METRICS_ENABLED gated
    // the IG/TikTok one. Both can now only ever be absent, so any surviving
    // read is a branch that silently always takes the same side.
    expect(hits(/process\.env\.APIFY_|process\.env\[\s*["']APIFY_/)).toEqual([]);
  });

});
