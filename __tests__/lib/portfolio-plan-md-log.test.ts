/**
 * Tests for `logPlanMd` — the helper that reads the Step 2.5 design plan
 * from a portfolio workdir and echoes its first ~1500 chars into the
 * live log so admins / creators can see what the skill planned without
 * needing to dig the tarball out of S3.
 *
 * The helper is PURE: it takes injected `fileExists` / `readFileText`
 * seams so these tests never touch the real filesystem and never need a
 * Prisma-backed logger. The contract being pinned:
 *
 *   - Canonical path `<workdir>/out/_meta/plan.md` is preferred.
 *   - Workdir-root `<workdir>/plan.md` is the fallback (preserved by
 *     `cleanWorkdirRoot`'s defense-in-depth allowlist).
 *   - When BOTH paths are absent, the helper logs a single INFO and
 *     returns `missing: true` — never throws.
 *   - When the plan exceeds the byte cap, the body is truncated and the
 *     suffix carries the S3 cache key for full retrieval.
 *   - Read errors log a WARN and never throw — the plan is an
 *     audit/observability artifact, NOT a build dependency.
 */
import { describe, expect, it } from "vitest";
import path from "path";
import {
  logPlanMd,
  PLAN_MD_LOG_LIMIT,
  planMdCandidatePaths,
  truncateForLog,
} from "@/lib/portfolio/plan-md-log";

interface FakeLogger {
  warn: (m: string) => void;
  info: (m: string) => void;
  warns: string[];
  infos: string[];
}

function makeLogger(): FakeLogger {
  const warns: string[] = [];
  const infos: string[] = [];
  return {
    warns,
    infos,
    warn: (m: string) => warns.push(m),
    info: (m: string) => infos.push(m),
  };
}

const WORKDIR = "/tmp/fake-portfolio-workdir";
const CANONICAL = path.join(WORKDIR, "out", "_meta", "plan.md");
const FALLBACK = path.join(WORKDIR, "plan.md");
const S3_CACHE_KEY = "portfolio-cache/skill-abcdef01/pf-xyz/1234567890abcdef.tar.gz";

describe("planMdCandidatePaths — path priority", () => {
  it("returns canonical ./out/_meta/plan.md FIRST, then workdir-root fallback", () => {
    const paths = planMdCandidatePaths(WORKDIR);
    expect(paths).toEqual([CANONICAL, FALLBACK]);
  });

  it("is pure — same input → same output every call", () => {
    expect(planMdCandidatePaths(WORKDIR)).toEqual(planMdCandidatePaths(WORKDIR));
  });
});

describe("truncateForLog — byte-aware truncation with S3 suffix", () => {
  it("passes content under the cap through verbatim", () => {
    const tiny = "# Plan\n\n- one\n- two";
    expect(truncateForLog(tiny, S3_CACHE_KEY)).toEqual({
      body: tiny,
      truncated: false,
    });
  });

  it("truncates content over the cap and appends the S3 URL suffix", () => {
    const huge = "x".repeat(PLAN_MD_LOG_LIMIT + 500);
    const { body, truncated } = truncateForLog(huge, S3_CACHE_KEY);
    expect(truncated).toBe(true);
    expect(body.length).toBeLessThanOrEqual(
      PLAN_MD_LOG_LIMIT + ` ... (truncated, full plan at s3://${S3_CACHE_KEY})`.length,
    );
    expect(body).toContain(`s3://${S3_CACHE_KEY}`);
    expect(body).toContain("truncated");
  });

  it("uses a generic '(truncated)' suffix when no S3 key is provided", () => {
    const huge = "x".repeat(PLAN_MD_LOG_LIMIT + 500);
    const { body, truncated } = truncateForLog(huge);
    expect(truncated).toBe(true);
    expect(body).toContain("(truncated)");
    expect(body).not.toContain("s3://");
  });

  it("is byte-aware — multi-byte chars do not sneak past the cap", () => {
    // Each smiley face is 4 bytes in UTF-8. PLAN_MD_LOG_LIMIT / 4 smileys
    // sits exactly at the byte cap; one more crosses it.
    const smiley = "😀";
    const halfBytes = Math.floor(PLAN_MD_LOG_LIMIT / 4);
    const tooManyBytes = smiley.repeat(halfBytes + 50);
    const { body, truncated } = truncateForLog(tooManyBytes, S3_CACHE_KEY);
    expect(truncated).toBe(true);
    // The CONTENT portion (before the suffix) must be ≤ PLAN_MD_LOG_LIMIT bytes.
    const suffix = ` ... (truncated, full plan at s3://${S3_CACHE_KEY})`;
    const contentOnly = body.slice(0, body.length - suffix.length);
    expect(Buffer.byteLength(contentOnly, "utf8")).toBeLessThanOrEqual(
      PLAN_MD_LOG_LIMIT,
    );
  });
});

describe("logPlanMd — reads canonical path and echoes content into the log", () => {
  it("reads <workdir>/out/_meta/plan.md when present and logs its content", () => {
    const planBody = "# Portfolio Generation Plan\n\n## 1. Creator narrative\n- crisp";
    const logger = makeLogger();
    const result = logPlanMd({
      workdir: WORKDIR,
      logger,
      s3CacheKey: S3_CACHE_KEY,
      fileExists: (p) => p === CANONICAL,
      readFileText: (p) => {
        expect(p).toBe(CANONICAL);
        return planBody;
      },
    });

    expect(result.readFrom).toBe(CANONICAL);
    expect(result.originalBytes).toBe(Buffer.byteLength(planBody, "utf8"));
    expect(result.truncated).toBe(false);
    expect(result.missing).toBe(false);
    expect(result.errored).toBe(false);

    // Header INFO names the relative path + byte size so the operator
    // sees WHERE the plan came from.
    const header = logger.infos.find((m) => m.includes("design plan from"));
    expect(header).toBeTruthy();
    expect(header).toContain(path.join("out", "_meta", "plan.md"));
    expect(header).toContain(`${Buffer.byteLength(planBody, "utf8")} bytes`);

    // The S3 cache key is echoed so admins know where to fetch the full plan.
    expect(
      logger.infos.some((m) => m.includes(`s3://${S3_CACHE_KEY}`)),
    ).toBe(true);

    // The actual plan content lands as its own INFO row so the log
    // viewer doesn't squeeze it into the header.
    expect(logger.infos).toContain(planBody);

    // No WARN on the happy path.
    expect(logger.warns).toEqual([]);
  });

  it("falls back to <workdir>/plan.md when ./out/_meta/plan.md is missing", () => {
    const planBody = "# Plan from workdir root";
    const logger = makeLogger();
    const result = logPlanMd({
      workdir: WORKDIR,
      logger,
      s3CacheKey: S3_CACHE_KEY,
      // Canonical missing, fallback present.
      fileExists: (p) => p === FALLBACK,
      readFileText: (p) => {
        expect(p).toBe(FALLBACK);
        return planBody;
      },
    });

    expect(result.readFrom).toBe(FALLBACK);
    expect(result.missing).toBe(false);
    // Header names the fallback path.
    const header = logger.infos.find((m) => m.includes("design plan from"));
    expect(header).toBeTruthy();
    expect(header).toContain("plan.md");
    // Plan body present.
    expect(logger.infos).toContain(planBody);
  });

  it("prefers canonical over fallback when BOTH paths exist", () => {
    const canonicalBody = "# canonical";
    const fallbackBody = "# fallback (should NOT win)";
    const logger = makeLogger();
    const reads: string[] = [];
    const result = logPlanMd({
      workdir: WORKDIR,
      logger,
      // BOTH paths exist.
      fileExists: () => true,
      readFileText: (p) => {
        reads.push(p);
        return p === CANONICAL ? canonicalBody : fallbackBody;
      },
    });

    // Only the canonical was read; the fallback was never opened.
    expect(reads).toEqual([CANONICAL]);
    expect(result.readFrom).toBe(CANONICAL);
    expect(logger.infos).toContain(canonicalBody);
    expect(logger.infos).not.toContain(fallbackBody);
  });

  it("no-ops gracefully when plan.md is absent at BOTH paths", () => {
    const logger = makeLogger();
    const result = logPlanMd({
      workdir: WORKDIR,
      logger,
      fileExists: () => false,
      readFileText: () => {
        throw new Error("should not be called");
      },
    });

    expect(result.missing).toBe(true);
    expect(result.readFrom).toBeNull();
    expect(result.originalBytes).toBeNull();
    expect(result.errored).toBe(false);

    // Single INFO line names BOTH candidate locations so the operator
    // can spot a misconfigured skill quickly.
    expect(logger.infos.length).toBe(1);
    expect(logger.infos[0]).toMatch(/no plan\.md found/);
    expect(logger.infos[0]).toContain("./out/_meta/plan.md");
    expect(logger.infos[0]).toContain("workdir root");

    // Absence is not a failure — no WARN.
    expect(logger.warns).toEqual([]);
  });

  it("truncates a large plan and includes the S3 URL in the suffix", () => {
    const longPlan = "# Plan\n\n" + "x".repeat(PLAN_MD_LOG_LIMIT + 500);
    const logger = makeLogger();
    const result = logPlanMd({
      workdir: WORKDIR,
      logger,
      s3CacheKey: S3_CACHE_KEY,
      fileExists: (p) => p === CANONICAL,
      readFileText: () => longPlan,
    });

    expect(result.truncated).toBe(true);
    expect(result.originalBytes).toBe(Buffer.byteLength(longPlan, "utf8"));

    // Header signals truncation + cap size.
    expect(
      logger.infos.find((m) => m.includes("truncated to")),
    ).toBeTruthy();

    // Body INFO carries the suffix with the S3 URL.
    const bodyRow = logger.infos.find((m) => m.includes("truncated"));
    expect(bodyRow).toBeTruthy();
    expect(
      logger.infos.some((m) => m.includes(`s3://${S3_CACHE_KEY}`)),
    ).toBe(true);
  });

  it("logs a WARN and continues when readFileText throws on the canonical path", () => {
    const fallbackBody = "# fallback survives";
    const logger = makeLogger();
    const result = logPlanMd({
      workdir: WORKDIR,
      logger,
      // BOTH paths "exist" per fileExists, but the canonical read throws.
      fileExists: () => true,
      readFileText: (p) => {
        if (p === CANONICAL) throw new Error("EACCES: permission denied");
        return fallbackBody;
      },
    });

    // WARN row surfaces the canonical-path failure.
    expect(logger.warns.some((w) => w.includes("EACCES"))).toBe(true);
    expect(logger.warns.some((w) => w.includes("plan-md"))).toBe(true);

    // Fallback was still consulted — the helper did not abort on the
    // first read failure.
    expect(result.readFrom).toBe(FALLBACK);
    expect(logger.infos).toContain(fallbackBody);
  });

  it("logs WARN + errored=true when readFileText throws on BOTH paths", () => {
    const logger = makeLogger();
    const result = logPlanMd({
      workdir: WORKDIR,
      logger,
      fileExists: () => true,
      readFileText: () => {
        throw new Error("EACCES: permission denied");
      },
    });

    // Two WARNs (one per path) but NEVER a throw.
    const planWarns = logger.warns.filter((w) => w.includes("plan-md"));
    expect(planWarns.length).toBe(2);
    expect(result.errored).toBe(true);
    expect(result.readFrom).toBeNull();
  });

  it("works without an S3 cache key (force-fresh / test paths)", () => {
    const planBody = "# Plan";
    const logger = makeLogger();
    const result = logPlanMd({
      workdir: WORKDIR,
      logger,
      // s3CacheKey deliberately omitted.
      fileExists: (p) => p === CANONICAL,
      readFileText: () => planBody,
    });

    expect(result.readFrom).toBe(CANONICAL);
    // No `s3://` URL row when the caller didn't pass a cache key.
    expect(
      logger.infos.some((m) => m.includes("s3://")),
    ).toBe(false);
    expect(logger.infos).toContain(planBody);
  });
});
