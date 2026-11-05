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
import { readFileSync, readdirSync, existsSync } from "node:fs";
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

  it("never runs migrations from a Railway pre-deploy step", () => {
    // Railway never applied migrations: `releaseCommand` is not a Railway field
    // (the live service config shows no pre-deploy step, 2026-11-05). The
    // Vercel production build is the only migrator, so an expand migration
    // must land before code that reads its columns. A `preDeployCommand` here
    // is refused on purpose: a failing one would silently stall all three
    // workers (railway.toml header).
    expect(valueIn("deploy", "preDeployCommand")).toBeNull();
  });
});

/**
 * ═══ AND NO SECOND ENTRYPOINT AROUND THE ROLE DISPATCHER ═══════════════════
 *
 * `railway.toml`'s `startCommand` is the worker dispatcher, and that dispatcher
 * is the ONLY thing that reads `WORKER_ROLE` / `WORKER_ROLES`.
 * `Dockerfile.worker` ended with a CMD naming `worker/index.ts` directly —
 * straight past the dispatch — so an image built from it booted the FULL worker
 * (every Worker, every cron) no matter what the role env said. That is exactly
 * the regression the dispatcher was written to prevent: Portfolio-builder
 * draining the shared publish / cron / email queues, which is how post-success
 * emails were lost.
 *
 * Nothing built the file — no builder or dockerfilePath in railway.toml, no
 * workflow under .github/, no compose file, and its apt layer was already
 * duplicated by nixpacks.toml's `aptPkgs` — so it was deleted (2026-09-06)
 * rather than repaired. This asserts the general rule rather than one filename,
 * because the risk is any Dockerfile that bypasses the dispatcher.
 *
 * The QA-suite record of the finding lives in
 * __tests__/qa/workers-crons/a6-g1-deploy-shape-and-clock.test.ts — which the
 * DEFAULT vitest config excludes (`__tests__/qa/**`), so it cannot be the gate.
 * This is.
 */
/**
 * ═══ AND THE WORKERS' NODE VERSION LIVES IN THE REPO ═══════════════════════
 *
 * Railpack (the builder on every worker service) picks Node from, in order:
 * the RAILPACK_NODE_VERSION service variable, package.json devEngines.runtime,
 * package.json engines.node, .nvmrc, .node-version. Until 2026-10-16 that
 * variable held both workers on Node 20 — set in the dashboard, recorded
 * nowhere in git — while @supabase/* already required Node >= 22 and the AWS
 * SDK warned on every boot that its 2027 releases will too. The variable was
 * deleted; `.node-version` is the pin now.
 *
 * `.node-version`, not engines.node, on purpose: Vercel reads engines.node and
 * would move the Next app's runtime with it. It ignores `.node-version`.
 *
 * This test cannot see Railway variables. Re-adding RAILPACK_NODE_VERSION on a
 * service silently outranks this file again — check the build plan's
 * `node │ <version> │ <source>` line after any such change.
 */
describe("the workers run Node 22 or newer", () => {
  // AWS SDK v3 releases after the first week of January 2027 require >= 22.
  const MIN_NODE_MAJOR = 22;
  const firstMajor = (range: unknown) =>
    Number(/(\d+)/.exec(String(range ?? ""))?.[1] ?? NaN);

  it(".node-version pins a supported major", () => {
    const pin = readFileSync(join(process.cwd(), ".node-version"), "utf8");
    expect(firstMajor(pin)).toBeGreaterThanOrEqual(MIN_NODE_MAJOR);
  });

  it("package.json does not outrank it with an older pin", () => {
    const pkg = JSON.parse(
      readFileSync(join(process.cwd(), "package.json"), "utf8"),
    ) as {
      engines?: { node?: string };
      devEngines?: { runtime?: { version?: string } };
    };
    // Both outrank .node-version for Railpack (and engines.node moves Vercel).
    for (const range of [pkg.engines?.node, pkg.devEngines?.runtime?.version]) {
      if (range === undefined) continue;
      expect(firstMajor(range), `package.json pins node ${range}`).toBeGreaterThanOrEqual(
        MIN_NODE_MAJOR,
      );
    }
  });
});

describe("no container entrypoint boots the worker around the dispatcher", () => {
  const repoRoot = process.cwd();
  const dockerfiles = readdirSync(repoRoot).filter((f) =>
    /^Dockerfile(\..+)?$/.test(f),
  );

  it("Dockerfile.worker is gone, and railway.toml does not ask for it back", () => {
    expect(existsSync(join(repoRoot, "Dockerfile.worker"))).toBe(false);
    expect(
      toml,
      "a Dockerfile-built worker service must bring its own entrypoint review",
    ).not.toMatch(/dockerfilePath/);
  });

  it("any Dockerfile that starts the worker goes through the dispatcher", () => {
    for (const f of dockerfiles) {
      const src = readFileSync(join(repoRoot, f), "utf8");
      const cmd = /CMD\s*\[([^\]]*)\]/.exec(src)?.[1] ?? "";
      if (!cmd.includes("worker/")) continue;
      expect(
        cmd,
        `${f}: boot the worker through the dispatcher — the index entrypoint ` +
          `ignores WORKER_ROLE and starts the whole fleet`,
      ).toMatch(/start\.ts/);
    }
  });
});
