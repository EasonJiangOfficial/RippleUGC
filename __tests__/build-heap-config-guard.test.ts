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
 *
 * ═══ RULING UPDATE, 2026-11-16: PREVIEW BUILDS NO LONGER TYPE-CHECK ═══════
 * next.config.ts sets `typescript.ignoreBuildErrors` to
 * `process.env.VERCEL_ENV !== "production"`, so a PREVIEW `next build` skips
 * the `Running TypeScript` worker that OOMed above. That step was 82 s of a
 * 177 s Vercel build, billed per CPU-minute. Previews lean on the mandatory
 * pre-push gate (scripts/pre-push-ripple.mjs), which runs `tsc --noEmit` over
 * the whole tree and refuses a red push.
 *
 * The PRODUCTION build still type-checks and fails safe: it is the only build
 * of main's merged tree, and it also checks Next's generated route validator
 * (<distDir>/types/validator.ts), which a local tsc cannot. So the heap floor
 * STAYS: production still runs the type-check worker in that heap. The second
 * describe block below pins both halves of the trade: production keeps the
 * check, and previews may skip it only while the pre-push gate provably runs
 * tsc first and the installed hook really executes that gate.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { runGate } from "../scripts/pre-push-ripple.mjs";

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

describe("previews may skip the build type-check only while pre-push runs tsc", () => {
  const nextConfig = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");

  /** A pre-push run where every command succeeds; records what it ran. */
  async function gateCalls(failing?: string) {
    const calls: string[] = [];
    const status = await runGate({
      exists: () => true,
      report: () => {},
      acquire: async () => true,
      release: () => {},
      run: (argv: string[]) => {
        const line = argv.join(" ");
        calls.push(line);
        const failed = failing !== undefined && line.includes(failing);
        // `test-gate status` says "no receipt" so the full run is exercised too.
        return { status: failed ? 1 : line.includes(" status .") ? 1 : 0, stdout: "" };
      },
    });
    return { status, calls };
  }

  it("next.config.ts skips the type-check on previews only; production keeps it", () => {
    // `true` would also skip it in production: the only build of main's merged
    // tree and the only check of Next's generated route validator.
    expect(nextConfig).toMatch(/ignoreBuildErrors:\s*process\.env\.VERCEL_ENV\s*!==\s*["']production["']/);
  });

  it("the pre-push gate runs `tsc --noEmit` before it accepts any receipt or runs tests", async () => {
    const { calls } = await gateCalls();
    const tsc = calls.findIndex((c) => /\btsc --noEmit\b/.test(c));
    expect(tsc, "scripts/pre-push-ripple.mjs no longer runs tsc --noEmit — remove ignoreBuildErrors from next.config.ts or restore it").toBeGreaterThan(-1);
    const testGate = calls.findIndex((c) => c.includes("test-gate"));
    expect(testGate).toBeGreaterThan(tsc);
  });

  it("a red tsc refuses the push", async () => {
    const { status, calls } = await gateCalls("tsc --noEmit");
    expect(status).not.toBe(0);
    expect(calls.some((c) => c.includes("test-gate"))).toBe(false);
  });

  it("this checkout's installed pre-push hook, when there is one, execs that gate", () => {
    // The hook lives in the common git dir and is not committed, so a fresh
    // clone (the main-canary's) has none and this check has nothing to read.
    // Where a hook IS installed it must EXEC the gate (so the gate's exit code
    // is the hook's), not merely mention its name in a comment or an echo.
    let commonDir: string;
    try {
      commonDir = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
    } catch {
      return;
    }
    const hook = join(commonDir, "hooks", "pre-push");
    if (!existsSync(hook)) return;
    expect(readFileSync(hook, "utf8")).toMatch(/^\s*exec\s+node\s+.*pre-push-ripple\.mjs/m);
  });
});
