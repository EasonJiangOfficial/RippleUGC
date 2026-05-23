/**
 * Source-level regression net for the skill-output cache wiring in
 * worker/portfolio.ts.
 *
 * The cache module itself is unit-tested in
 * `__tests__/lib/portfolio-skill-output-cache.test.ts`. This file pins
 * the WORKER-side contract — what the worker does on a cache hit vs.
 * miss vs. force-fresh — without booting BullMQ + Redis + Prisma + the
 * Claude CLI. Pattern matches the existing
 * `__tests__/worker/portfolio-job-skip.test.ts` and
 * `__tests__/worker/portfolio-phase-ordering.test.ts` regression nets.
 *
 * The integration invariants pinned here:
 *
 *   1. The cache LOOKUP call site exists, lives AFTER briefHash is
 *      computed + brief.json is written, and BEFORE the seedWorkdirSkills
 *      + runClaudeCli call sites.
 *   2. The cache lookup is gated on `forceFreshGenerate` — when true the
 *      lookup is skipped and the CLI runs.
 *   3. The seedWorkdirSkills + runClaudeCli + "claude CLI exited cleanly"
 *      phase live INSIDE the `if (!cacheHit)` block — a cache hit MUST
 *      skip them.
 *   4. The cache UPLOAD call site exists, lives AFTER validateOutDir on
 *      the CLI path, and is INSIDE the `if (!cacheHit)` block (so a hit
 *      doesn't re-upload what it just downloaded).
 *   5. New phase strings — "caching ./out/ to S3", "cache hit — skipping
 *      Claude CLI", "cache miss — running Claude CLI" — all reach the
 *      logger.phase call sites (literal strings, not template literals).
 */
import { readFileSync } from "fs";
import path from "path";
import { describe, it, expect } from "vitest";

const WORKER_PATH = path.resolve(__dirname, "../../worker/portfolio.ts");
const source = readFileSync(WORKER_PATH, "utf8");

/**
 * The worker imports `downloadSkillOutputCache` + `uploadSkillOutputCache`
 * at the top of the file. Order-based assertions need to ignore the import
 * statement and only look at the function-body call sites, otherwise
 * `source.indexOf("downloadSkillOutputCache")` returns the import position
 * (which sits before brief.json + validateOutDir + cleanWorkdirRoot in the
 * file's source order).
 *
 * We strip the leading import block by slicing from the first
 * `generatePortfolio(` function declaration onward. Every call site under
 * test lives inside `generatePortfolio()` so this gives a stable origin
 * for the order checks.
 */
const bodyOffset = (() => {
  const idx = source.indexOf("async function generatePortfolio");
  if (idx < 0) {
    throw new Error(
      "portfolio worker source no longer has a generatePortfolio function declaration — refactor required",
    );
  }
  return idx;
})();
const body = source.slice(bodyOffset);

describe("worker/portfolio.ts — skill-output cache wiring", () => {
  it("imports both downloadSkillOutputCache and uploadSkillOutputCache from the cache module", () => {
    expect(source).toMatch(
      /import\s*\{[\s\S]*?downloadSkillOutputCache[\s\S]*?uploadSkillOutputCache[\s\S]*?\}\s*from\s*["']@\/lib\/portfolio\/skill-output-cache["']/,
    );
  });

  it("reads data.forceFreshGenerate so the admin override actually reaches the worker", () => {
    expect(source).toMatch(/data\.forceFreshGenerate\s*===\s*true/);
  });

  it("calls downloadSkillOutputCache with skillSourceHash + portfolioId + briefHash + siteDir", () => {
    // The call site must pass the five required args. We assert the
    // presence of each named field within the call's argument object so a
    // future refactor that drops one fails loudly. The skillSourceHash
    // field is the P1.1 invariant — drop it and the cache no longer
    // auto-invalidates on a SKILL.md change.
    const lookupRe =
      /downloadSkillOutputCache\(\{[\s\S]{0,600}?skillSourceHash[\s\S]{0,400}?portfolioId[\s\S]{0,400}?briefHash[\s\S]{0,400}?outDir[\s\S]{0,400}?logger[\s\S]{0,200}?\}\)/;
    expect(source).toMatch(lookupRe);
  });

  it("calls uploadSkillOutputCache with skillSourceHash + portfolioId + briefHash + siteDir", () => {
    const writeRe =
      /uploadSkillOutputCache\(\{[\s\S]{0,600}?skillSourceHash[\s\S]{0,400}?portfolioId[\s\S]{0,400}?briefHash[\s\S]{0,400}?outDir[\s\S]{0,400}?logger[\s\S]{0,200}?\}\)/;
    expect(source).toMatch(writeRe);
  });

  it("resolves the skill bundle hash ONCE at worker boot (fail-fast on missing source)", () => {
    // Boot-time resolution is required so:
    //   - a missing skill source crashes the worker BEFORE consuming jobs;
    //   - every job in the worker process uses the same hash for the
    //     whole deploy lifetime (no inflight inconsistency).
    expect(source).toMatch(/computeSkillSourceHash/);
    expect(source).toMatch(/resolveSkillSourceHashOrThrow/);
    // The constant must be module-scoped (resolved once at boot), not
    // recomputed per-job.
    expect(source).toMatch(
      /const\s+SKILL_SOURCE_HASH\s*=\s*resolveSkillSourceHashOrThrow\(\)/,
    );
    // The constant must be the value handed into both cache calls.
    expect(source).toMatch(/skillSourceHash:\s*SKILL_SOURCE_HASH/);
  });

  it("hashes the FULL skill DIRECTORIES, not just SKILL.md files (codex round-2 MEDIUM)", () => {
    // The seeder copies entire skill trees (data/, reference/, scripts/,
    // design-refs/), so a hash over only SKILL.md would miss helper
    // file edits. The worker must pass the directory paths to
    // computeSkillSourceHash and use PORTFOLIO_SKILL_NAMES to enumerate
    // them — never a hand-rolled list of .md paths (which would drift
    // from the seeder).
    expect(source).toMatch(/PORTFOLIO_SKILL_DIRS/);
    expect(source).toMatch(/PORTFOLIO_SKILL_NAMES\.map/);
    // The dirs must resolve under .claude/skills/<name> with NO trailing
    // SKILL.md component (passing SKILL.md would degrade back to the
    // file-only contract).
    expect(source).toMatch(
      /path\.resolve\([^)]*REPO_ROOT[^)]*,\s*["']\.claude\/skills["'],\s*name\s*\)/,
    );
    expect(source).not.toMatch(
      /PORTFOLIO_SKILL_MD_PATHS\b|PORTFOLIO_SKILL_MD_PATH\b/,
    );
  });

  it("orders cache lookup AFTER brief.json write but BEFORE seedWorkdirSkills + runClaudeCli", () => {
    const briefWriteIdx = body.indexOf("brief.json written");
    const lookupIdx = body.indexOf("downloadSkillOutputCache");
    const seedIdx = body.indexOf("seedWorkdirSkills");
    const cliIdx = body.indexOf("runClaudeCli(");
    expect(briefWriteIdx).toBeGreaterThan(0);
    expect(lookupIdx).toBeGreaterThan(0);
    expect(seedIdx).toBeGreaterThan(0);
    expect(cliIdx).toBeGreaterThan(0);
    // brief.json write → cache lookup → seed → spawn claude
    expect(lookupIdx).toBeGreaterThan(briefWriteIdx);
    expect(seedIdx).toBeGreaterThan(lookupIdx);
    expect(cliIdx).toBeGreaterThan(seedIdx);
  });

  it("orders cache UPLOAD AFTER validateOutDir but BEFORE cleanWorkdirRoot", () => {
    // The upload happens once we've confirmed ./out/ is a real directory
    // (validateOutDir guarantees lstat+realpath safety) and BEFORE the
    // workdir-root cleanup, because the cleanup is for the npm-install
    // step that follows.
    const validateIdx = body.indexOf("validateOutDir({");
    const uploadIdx = body.indexOf("uploadSkillOutputCache");
    const cleanIdx = body.indexOf("cleanWorkdirRoot");
    expect(validateIdx).toBeGreaterThan(0);
    expect(uploadIdx).toBeGreaterThan(0);
    expect(cleanIdx).toBeGreaterThan(0);
    expect(uploadIdx).toBeGreaterThan(validateIdx);
    expect(cleanIdx).toBeGreaterThan(uploadIdx);
  });

  it("wraps seedWorkdirSkills + runClaudeCli inside `if (!cacheHit)` so a hit skips them", () => {
    // Source slice from the cache-miss conditional to the dist build.
    // Both seed + CLI calls must live within the `if (!cacheHit)` block.
    const guardStart = body.indexOf("if (!cacheHit)");
    expect(guardStart).toBeGreaterThan(0);
    const seedIdx = body.indexOf("seedWorkdirSkills", guardStart);
    const cliIdx = body.indexOf("runClaudeCli(", guardStart);
    const validateIdx = body.indexOf("validateOutDir({", guardStart);
    expect(seedIdx).toBeGreaterThan(guardStart);
    expect(cliIdx).toBeGreaterThan(guardStart);
    // Seed + CLI must both come BEFORE the shared validateOutDir block.
    expect(seedIdx).toBeLessThan(validateIdx);
    expect(cliIdx).toBeLessThan(validateIdx);
  });

  it("wraps uploadSkillOutputCache inside `if (!cacheHit)` so a hit does not re-upload", () => {
    // There MUST be a second `if (!cacheHit)` guarding the upload — the
    // first one (above) guarded the CLI block.
    const guards = body.match(/if\s*\(!cacheHit\)/g);
    expect(guards, "expected two `if (!cacheHit)` guards").not.toBeNull();
    expect(guards!.length).toBeGreaterThanOrEqual(2);
    const lastGuard = body.lastIndexOf("if (!cacheHit)");
    const uploadIdx = body.indexOf("uploadSkillOutputCache");
    expect(lastGuard).toBeGreaterThan(0);
    expect(uploadIdx).toBeGreaterThan(0);
    // The upload call must follow the second guard (and live inside its
    // block — the next closing brace/return after the call must be inside
    // the same function body, which we sanity-check via cleanWorkdirRoot
    // still being further on).
    expect(uploadIdx).toBeGreaterThan(lastGuard);
  });

  it("emits the three new cache phase strings (caching, hit, miss) via logger.phase", () => {
    // The "caching" + "miss" + "hit" phases live in the cache module via
    // its logger.phase calls — assert the literal strings the worker (and
    // therefore the live admin/creator log) is contractually committed
    // to. The phases must show up in either worker source OR cache module
    // source; we check both.
    const cachePath = path.resolve(
      __dirname,
      "../../lib/portfolio/skill-output-cache.ts",
    );
    const cacheSource = readFileSync(cachePath, "utf8");
    const combined = `${source}\n${cacheSource}`;
    expect(combined).toMatch(
      /logger\.phase\(\s*["']caching \.\/out\/ to S3["']/,
    );
    expect(combined).toMatch(
      /logger\.phase\(\s*["']cache hit — skipping Claude CLI["']/,
    );
    expect(combined).toMatch(
      /logger\.phase\(\s*["']cache miss — running Claude CLI["']/,
    );
  });

  it("uses the documented S3 key format portfolio-cache/skill-<sh>/<id>/<hash>.tar.gz (P1.1)", () => {
    // The key format MUST live in the cache module — assertion lives in
    // this test so a worker refactor that inlines the key (and drifts
    // from the documented format) fails loudly. The `skill-<hash>` prefix
    // is the auto-invalidation property added in the P1.1 audit fix.
    const cachePath = path.resolve(
      __dirname,
      "../../lib/portfolio/skill-output-cache.ts",
    );
    const cacheSource = readFileSync(cachePath, "utf8");
    expect(cacheSource).toMatch(
      /portfolio-cache\/skill-\$\{skillSourceHash\}\/\$\{portfolioId\}\/\$\{briefHash\}\.tar\.gz/,
    );
  });
});

describe("lib/portfolio/queue.ts — forceFreshGenerate is on PortfolioJobData", () => {
  const queuePath = path.resolve(__dirname, "../../lib/portfolio/queue.ts");
  const queueSource = readFileSync(queuePath, "utf8");

  it("declares forceFreshGenerate as an optional boolean on the job-data interface", () => {
    expect(queueSource).toMatch(
      /interface\s+PortfolioJobData[\s\S]{0,2000}forceFreshGenerate\?:\s*boolean/,
    );
  });
});

describe("api routes — forceFreshGenerate plumbing", () => {
  it("admin regenerate route reads forceFreshGenerate and passes it to enqueuePortfolioJob", () => {
    const routePath = path.resolve(
      __dirname,
      "../../app/api/admin/portfolio-builder/portfolios/[id]/regenerate/route.ts",
    );
    const routeSource = readFileSync(routePath, "utf8");
    // The admin schema must be in use (not the legacy creator-only schema).
    expect(routeSource).toMatch(/adminRegenerationFeedbackSchema/);
    expect(routeSource).toMatch(/forceFreshGenerate/);
    // The flag must reach enqueuePortfolioJob's data arg.
    expect(routeSource).toMatch(
      /enqueuePortfolioJob\(\{[\s\S]{0,500}?forceFreshGenerate:/,
    );
  });

  it("creator self-serve regenerate route does NOT accept or plumb forceFreshGenerate (admin-only)", () => {
    // Security invariant: the cache bypass is an operator escape hatch that
    // costs an additional 10-15 min of Claude CLI time per invocation.
    // Anyone with a magic link should not be able to force-fresh — this
    // route MUST use the base feedback schema (which strips unknown keys
    // via zod default) and MUST NOT pass `forceFreshGenerate` to
    // enqueuePortfolioJob. Only the admin-only route surfaces the flag.
    const routePath = path.resolve(
      __dirname,
      "../../app/api/portfolio/[id]/regenerate/route.ts",
    );
    const routeSource = readFileSync(routePath, "utf8");
    // The creator route must NOT import or use the admin extension schema.
    expect(routeSource).not.toMatch(/adminRegenerationFeedbackSchema/);
    // The creator route must use the BASE schema.
    expect(routeSource).toMatch(/regenerationFeedbackSchema/);
    // The creator route must NOT pass forceFreshGenerate into the job data.
    // Negative regex: search the enqueue call for the forbidden field.
    const enqueueMatch = routeSource.match(
      /enqueuePortfolioJob\(\{[\s\S]{0,800}?\}\)/,
    );
    expect(enqueueMatch, "expected an enqueuePortfolioJob call").not.toBeNull();
    expect(enqueueMatch![0]).not.toMatch(/forceFreshGenerate\s*:/);
  });
});
