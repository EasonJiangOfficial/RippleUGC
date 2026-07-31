/**
 * Guard: the production build must run with a raised Node heap.
 *
 * ═══ WHAT BROKE ════════════════════════════════════════════════════════════
 * `next build` type-checks in a build worker. On 2026-07-30/31 that worker
 * started exceeding Node's DEFAULT ~4GB old-space and took production down on
 * two platforms at once, with two different-looking symptoms and one cause:
 *
 *   Railway (Portfolio-builder) — a clean, explicit crash:
 *       Running TypeScript ...
 *       FATAL ERROR: Ineffective mark-compacts near heap limit
 *       Allocation failed - JavaScript heap out of memory   (4003 / 4128.6 MB)
 *       Next.js build worker exited with code: null and signal: SIGABRT
 *     25+ consecutive deploys failed. The service stayed "Online" the whole
 *     time on a stale image, so nothing alerted — it silently stopped picking
 *     up new code.
 *
 *   Vercel — the same step on a roomier container, so instead of crashing it
 *     thrashed in mark-compact GC (average mu = 0.098, i.e. ~90% of wall-clock
 *     spent in GC) until Vercel's 45-minute build timeout killed it. One
 *     PRODUCTION deploy died this way; other builds on the same commit range
 *     passed in 4 minutes. That intermittency is what made it look like flaky
 *     infrastructure rather than a memory ceiling.
 *
 * The repo had already hit this exact failure mode once before, in GitHub
 * Actions, and fixed it the same way (see CLAUDE.md ## CI: NODE_OPTIONS
 * --max-old-space-size=5120 on the type-check step). The build path never got
 * the same treatment, so it re-broke somewhere else.
 *
 * ═══ WHY A GUARD TEST ══════════════════════════════════════════════════════
 * The fix is one environment variable inside a package.json script — the
 * lowest-visibility place a fix can live. Anyone reformatting the scripts
 * block, or "simplifying" the build command, removes it without knowing what
 * it was load-bearing for, and the punishment is a silent 25-deploy outage
 * that still reports the service as Online. This test is the tripwire.
 *
 * It deliberately asserts the FLOOR, not the exact number: raising the ceiling
 * later is a fine thing to do and should not fail the suite. Only losing it,
 * or dropping back to something that cannot fit the observed ~4GB peak, does.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const pkg = JSON.parse(
  readFileSync(join(process.cwd(), "package.json"), "utf8"),
) as { scripts: Record<string, string> };

/**
 * The observed OOM was at a 4128.6 MB ceiling with ~4003 MB live. Anything at
 * or below that is known-insufficient, so the floor sits above it with real
 * headroom rather than a hair's breadth.
 */
const MIN_HEAP_MB = 6144;

/** Both are kept identical; Vercel prefers `vercel-build` when it exists. */
const BUILD_SCRIPTS = ["build", "vercel-build"] as const;

function heapMbFrom(script: string): number | null {
  // Last occurrence wins, mirroring how Node itself resolves a duplicated
  // flag inside NODE_OPTIONS.
  const matches = [...script.matchAll(/--max-old-space-size=(\d+)/g)];
  if (matches.length === 0) return null;
  return Number(matches[matches.length - 1][1]);
}

describe("build scripts pin a raised Node heap", () => {
  it.each(BUILD_SCRIPTS)(
    "`npm run %s` sets NODE_OPTIONS --max-old-space-size",
    (name) => {
      const script = pkg.scripts[name];
      expect(script, `package.json scripts.${name} is missing`).toBeTruthy();
      expect(
        script,
        `scripts.${name} must set NODE_OPTIONS — without it \`next build\` ` +
          `type-checks under Node's default ~4GB heap and OOMs`,
      ).toContain("NODE_OPTIONS");

      const mb = heapMbFrom(script);
      expect(
        mb,
        `scripts.${name} must carry --max-old-space-size=<mb>`,
      ).not.toBeNull();
      expect(
        mb!,
        `scripts.${name} allots ${mb}MB; the build OOMed at a 4128MB ceiling ` +
          `with ~4003MB live, so anything at or under that is known to fail`,
      ).toBeGreaterThanOrEqual(MIN_HEAP_MB);
    },
  );

  it("still runs `prisma generate` before `next build`", () => {
    // The heap fix prepends an `export`; this pins that the prepend did not
    // displace the client generation the build depends on. A stale Prisma
    // client surfaces as bogus "Property X does not exist" type errors.
    for (const name of BUILD_SCRIPTS) {
      const script = pkg.scripts[name];
      expect(script).toContain("prisma generate");
      expect(script.indexOf("prisma generate")).toBeLessThan(
        script.indexOf("next build"),
      );
    }
  });

  it("lets the platform override the heap by appending any inherited NODE_OPTIONS last", () => {
    // Node resolves duplicate --max-old-space-size by taking the LAST one, so
    // an operator who sets NODE_OPTIONS in Vercel/Railway project settings must
    // win over our default. That only holds if `$NODE_OPTIONS` is expanded
    // AFTER our literal value.
    for (const name of BUILD_SCRIPTS) {
      const script = pkg.scripts[name];
      const ours = script.indexOf("--max-old-space-size=");
      const inherited = script.indexOf("$NODE_OPTIONS");
      expect(
        inherited,
        `scripts.${name} must re-expand $NODE_OPTIONS so platform config is not discarded`,
      ).toBeGreaterThan(-1);
      expect(
        inherited,
        `scripts.${name} expands $NODE_OPTIONS before its own value, so a ` +
          `platform-set heap would be overridden instead of overriding`,
      ).toBeGreaterThan(ours);
    }
  });
});
