/**
 * BOOSTED POSTING HAS ENDED — the source guard (owner, 2026-10-21, verbatim):
 * "turn off boosted posting across the board for everyone, swello is
 * disconinuiign services".
 *
 * The shutdown is done at the BOUNDARIES: no live file may reach the Swello
 * modules that send, authorize, recover, sync or reconcile, and no cron for
 * Swello, boosted charges or boosted refreshes may be registered. lib/swello
 * itself (and every test) is exempt: those internals are dead code now and
 * their deletion is a follow-up.
 *
 * A type-only import is allowed: it is erased at build and cannot call Swello.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { CRON_REGISTRY } from "@/lib/worker/cron-registry";

const ROOT = process.cwd();

const RETIRED_MODULES = [
  "dispatcher",
  "ready-post",
  "authorization",
  "recover-intents",
  "retry-pending-drive",
  "status-sync",
  "account-sync",
  "receipt-reconciliation",
  "remote-edit",
  "remote-cancellation",
] as const;

/** `lib/swello/<retired>` or `lib/swello/metrics*`, by alias or relative path. */
const RETIRED_SPEC = new RegExp(
  String.raw`(?:@/lib/swello/|(?:\.\./)+(?:lib/)?swello/|\./swello/)(?:${RETIRED_MODULES.join("|")}|metrics[\w-]*)["']`,
);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) continue;
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(abs);
  }
  return out;
}

function liveSourceFiles(): string[] {
  const files = [...walk(join(ROOT, "app")), ...walk(join(ROOT, "worker")), ...walk(join(ROOT, "lib"))];
  return files
    .map((abs) => relative(ROOT, abs).split(sep).join("/"))
    .filter((rel) => !rel.startsWith("lib/swello/"));
}

/** Every import / export-from / dynamic import specifier line that is not type-only. */
function runtimeImportsOf(source: string): string[] {
  const hits: string[] = [];
  const statement = /(?:^|\n)\s*(import|export)\s+(type\s+)?[^;]*?from\s+["'][^"']+["']/g;
  let m: RegExpExecArray | null;
  while ((m = statement.exec(source))) if (!m[2]) hits.push(m[0]);
  const dynamic = /import\(\s*["'][^"']+["']\s*\)/g;
  while ((m = dynamic.exec(source))) hits.push(m[0]);
  const bare = /(?:^|\n)\s*import\s+["'][^"']+["']/g;
  while ((m = bare.exec(source))) hits.push(m[0]);
  return hits;
}

describe("boosted posting is retired at the boundaries", () => {
  const files = liveSourceFiles();

  it("scans a realistic tree (guards the guard)", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files).toContain("worker/index.ts");
    expect(files).toContain("app/api/posts/route.ts");
  });

  it("the pattern catches a retired import (guards the guard)", () => {
    const sample = 'import { submitReadySwelloPost } from "@/lib/swello/ready-post";\nimport { syncSwelloMetrics } from "@/lib/swello/metrics-sync";';
    expect(runtimeImportsOf(sample).filter((s) => RETIRED_SPEC.test(s))).toHaveLength(2);
    expect(runtimeImportsOf('import type { X } from "@/lib/swello/ready-post";').filter((s) => RETIRED_SPEC.test(s))).toHaveLength(0);
  });

  it("no live file under app/, worker/ or lib/ (outside lib/swello) imports a retired Swello module", () => {
    const offenders: string[] = [];
    for (const rel of files) {
      const source = readFileSync(join(ROOT, rel), "utf8");
      if (!source.includes("swello/")) continue;
      for (const spec of runtimeImportsOf(source)) {
        if (RETIRED_SPEC.test(spec)) offenders.push(`${rel}: ${spec.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("no live copy tells a creator to turn off a Boosted control that no longer exists", () => {
    const tree = [...files, ...walk(join(ROOT, "components")).map((abs) => relative(ROOT, abs).split(sep).join("/"))];
    const offenders = tree.filter((rel) => /["'`][^"'`\n]*(?:Turn off Boosted posting|pick Boosted)/.test(readFileSync(join(ROOT, rel), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("no rendered copy says a UGC deal is \"boosted or normal\" any more", () => {
    const tree = [...walk(join(ROOT, "app")), ...walk(join(ROOT, "components"))].map((abs) => relative(ROOT, abs).split(sep).join("/"));
    const offenders = tree.filter((rel) => {
      const code = readFileSync(join(ROOT, rel), "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\*|\/\/|\/\*|\{\/\*)/.test(line))
        .join(" ")
        .replace(/\s+/g, " ");
      return /boosted or normal/i.test(code);
    });
    expect(offenders).toEqual([]);
  });

  it("CRON_REGISTRY has no Swello, boosted or partner-analytics job", () => {
    const retired = Object.keys(CRON_REGISTRY).filter((name) => /swello|boosted|partner-analytics/.test(name));
    expect(retired).toEqual([]);
  });

  it("worker/index.ts schedules none of them either", () => {
    const worker = readFileSync(join(ROOT, "worker/index.ts"), "utf8");
    const names = [...worker.matchAll(/\{\s*name:\s*"([^"]+)"\s*\}/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(20);
    expect(names.filter((name) => /swello|boosted|partner-analytics/.test(name))).toEqual([]);
  });
});
