/**
 * Guard: Railway must NOT build the Next.js app.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * Every Railway service on this repo is a WORKER. They all start
 * `npx tsx worker/start.ts` and none of them ever serves a page. But Railway's
 * builder auto-detects a Node repo and runs `npm run build` unless told
 * otherwise — so all three services were running a full `next build`,
 * compiling and type-checking every route, and discarding the output.
 *
 * That was not merely wasted minutes. On 2026-07-31 the type-check step inside
 * `next build` outgrew Node's default ~4GB heap and killed Portfolio-builder's
 * deploy 25+ consecutive times, while `railway status` reported `Online`
 * throughout — Railway keeps the last good container up when a deploy fails,
 * so it silently served ~4-day-old code and nothing alerted. See CLAUDE.md
 * "## Build heap" for the full incident.
 *
 * Raising the heap (see `build-heap-config-guard.test.ts`) unblocked it. NOT
 * building the app on the workers removes the failure surface entirely, so it
 * cannot return as the codebase grows past the next ceiling. This test keeps
 * that property: `railway.toml` is a small, rarely-read file that is easy to
 * "tidy up", and the cost of losing this block is re-arming the OOM on all
 * three workers simultaneously.
 *
 * ═══ WHAT IS DELIBERATELY NOT ASSERTED ═════════════════════════════════════
 * The exact build command string. `npx prisma generate` is what the workers
 * need today, but the invariant is "does not build the Next app", not "is
 * exactly this command". Adding a step is fine; adding `next build` is not.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const toml = readFileSync(join(process.cwd(), "railway.toml"), "utf8");

/**
 * Minimal section reader. The repo has no TOML dependency and this file is a
 * handful of flat key/value pairs, so pulling one in to read four strings
 * would be worse than a scan. Strips `#` comments so the long explanatory
 * prose above the sections cannot satisfy or trip an assertion.
 */
function valueIn(section: string, key: string): string | null {
  const lines = toml
    .split("\n")
    .map((l) => l.replace(/#.*$/, "").trim())
    .filter(Boolean);
  let inSection = false;
  for (const line of lines) {
    if (/^\[.+\]$/.test(line)) {
      inSection = line === `[${section}]`;
      continue;
    }
    if (!inSection) continue;
    const m = line.match(new RegExp(`^${key}\\s*=\\s*"(.*)"$`));
    if (m) return m[1];
  }
  return null;
}

describe("railway.toml keeps the workers off the Next build", () => {
  it("declares an explicit [build] buildCommand", () => {
    // Without this, Railway auto-runs `npm run build` — the whole point.
    expect(
      valueIn("build", "buildCommand"),
      "railway.toml must declare [build] buildCommand, or Railway falls back " +
        "to `npm run build` and every worker builds the Next app again",
    ).toBeTruthy();
  });

  it("does not build the Next app", () => {
    const cmd = valueIn("build", "buildCommand") ?? "";
    expect(cmd, `buildCommand runs a Next build: ${cmd}`).not.toMatch(
      /next\s+build/,
    );
    // `npm run build` is the indirect form — it resolves to `next build`.
    expect(
      cmd,
      `buildCommand delegates to the npm build script, which runs next build: ${cmd}`,
    ).not.toMatch(/\b(npm|pnpm|yarn)\s+run\s+build\b/);
  });

  it("still generates the Prisma client the workers depend on", () => {
    expect(valueIn("build", "buildCommand") ?? "").toMatch(/prisma\s+generate/);
  });

  it("still starts the worker dispatcher, not a Next server", () => {
    const start = valueIn("deploy", "startCommand") ?? "";
    expect(start).toMatch(/worker\/start\.ts/);
    expect(
      start,
      "a Next server start would mean some service DOES need the build",
    ).not.toMatch(/next\s+start/);
  });

  it("still runs migrations in the release phase", () => {
    // Release runs before any worker boots; losing it reintroduces the
    // split-brain this file's header describes.
    expect(valueIn("deploy", "releaseCommand") ?? "").toMatch(
      /prisma\s+migrate\s+deploy/,
    );
  });
});
