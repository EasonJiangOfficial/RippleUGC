/**
 * The guards standing between a working media pipeline and a bucket-wide 403.
 *
 * Before this file existed, `scripts/lock-down-s3-public-read.ts` had ZERO
 * behavioural tests: every decision lived inside `main()`, which opens a Prisma
 * connection at import time, so nothing could be exercised. The decisions now
 * live in `scripts/s3-lockdown-plan.ts` (pure) and this is their net.
 *
 * The last block is a SOURCE-TEXT invariant on the script itself — the same
 * technique `s3-cdn-target-allowlists.test.ts` uses, and for the same reason:
 * the ordering of the re-count relative to the mutation is the entire point of
 * the fix, and it cannot be asserted any other way without executing the script.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_WINDOW_SECONDS,
  MAX_WINDOW_SECONDS,
  MIN_WINDOW_SECONDS,
  type PolicyStatement,
  type TargetSample,
  evaluateStabilityWindow,
  isAnonymousReadStatement,
  parseWindowSeconds,
  planPolicyChange,
  rollbackArtifactPath,
} from "../s3-lockdown-plan";

const sample = (bare: number, cdn: number, total: number): TargetSample => ({
  bare,
  cdn,
  total,
});

const PUBLIC_READ: PolicyStatement = {
  Sid: "PublicReadGetObject",
  Effect: "Allow",
  Principal: "*",
  Action: "s3:GetObject",
  Resource: "arn:aws:s3:::bucket/*",
};

const CLOUDFRONT: PolicyStatement = {
  Sid: "AllowCloudFrontServicePrincipal",
  Effect: "Allow",
  Principal: { Service: "cloudfront.amazonaws.com" },
  Action: "s3:GetObject",
  Resource: "arn:aws:s3:::bucket/*",
  Condition: { StringEquals: { "AWS:SourceArn": "arn:aws:cloudfront::1:distribution/E1" } },
};

describe("evaluateStabilityWindow", () => {
  it("ABORTS when bare rows appear DURING the window (the TOCTOU race)", () => {
    // This is the defect. The opening count is 0 — which is all the old code
    // ever checked, ~60 lines and one S3 round trip before the write — and a
    // producer writes a bare-bucket row while we wait.
    const v = evaluateStabilityWindow(sample(0, 100, 1000), sample(3, 100, 1003));
    expect(v.ok).toBe(false);
    expect(v.kind).toBe("bare-at-close");
    expect(v.reason).toMatch(/RACE DETECTED/);
    // The operator must be pointed at the PRODUCER, not told to re-run the
    // rewrite: rows appearing now means something is still emitting them.
    expect(v.reason).toMatch(/MEDIA_CDN_URL/);
  });

  it("ABORTS on a race even when the window otherwise looks healthy", () => {
    // CDN writes DID land (cdn +40) — the liveness signal is green. A naive
    // implementation that accepted "writes happened" without re-checking `bare`
    // would pass this. One bare row is still a 403.
    const v = evaluateStabilityWindow(sample(0, 100, 1000), sample(1, 140, 1041));
    expect(v.ok).toBe(false);
    expect(v.kind).toBe("bare-at-close");
    expect(v.cdnDelta).toBe(40);
  });

  it("ABORTS when bare rows were already present at window open", () => {
    const v = evaluateStabilityWindow(sample(14457, 8008, 30000), sample(14457, 8008, 30000));
    expect(v.ok).toBe(false);
    expect(v.kind).toBe("bare-at-open");
  });

  it("ABORTS on a QUIET window — no writes proves nothing", () => {
    // Zero bare rows at both ends, but nothing was written in between. An idle
    // producer and a totally broken one are indistinguishable from here, so
    // this must NOT be read as an all-clear.
    const v = evaluateStabilityWindow(sample(0, 8008, 30000), sample(0, 8008, 30000));
    expect(v.ok).toBe(false);
    expect(v.kind).toBe("quiet-window");
    expect(v.cdnDelta).toBe(0);
  });

  it("a quiet window is NOT rescued by row inserts alone", () => {
    // `total` advanced by 25 — the WEAK signal. Those inserts may have left
    // every media column NULL, so they say nothing about URL construction.
    const v = evaluateStabilityWindow(sample(0, 8008, 30000), sample(0, 8008, 30025));
    expect(v.ok).toBe(false);
    expect(v.kind).toBe("quiet-window");
    expect(v.totalDelta).toBe(25);
    expect(v.cdnDelta).toBe(0);
  });

  it("treats a FALLING cdn count as quiet, not as evidence", () => {
    // Deletions can net out concurrent writes; a negative delta is if anything
    // less informative than a flat one.
    const v = evaluateStabilityWindow(sample(0, 8008, 30000), sample(0, 8000, 29990));
    expect(v.ok).toBe(false);
    expect(v.kind).toBe("quiet-window");
    expect(v.cdnDelta).toBe(-8);
  });

  it("--allow-quiet-window downgrades ONLY the no-writes case to a warning", () => {
    const v = evaluateStabilityWindow(sample(0, 8008, 30000), sample(0, 8008, 30000), {
      allowQuietWindow: true,
    });
    expect(v.ok).toBe(true);
    expect(v.kind).toBe("quiet-window");
    expect(v.reason).toMatch(/PROCEEDING ANYWAY/);
  });

  it("--allow-quiet-window NEVER relaxes the bare-row checks", () => {
    // Absent evidence may be waived by an operator. OBSERVED CORRUPTION may not.
    const race = evaluateStabilityWindow(sample(0, 100, 1000), sample(2, 140, 1040), {
      allowQuietWindow: true,
    });
    expect(race.ok).toBe(false);
    expect(race.kind).toBe("bare-at-close");

    const dirty = evaluateStabilityWindow(sample(5, 100, 1000), sample(5, 140, 1040), {
      allowQuietWindow: true,
    });
    expect(dirty.ok).toBe(false);
    expect(dirty.kind).toBe("bare-at-open");
  });

  it("PASSES the genuine all-clear: zero bare at both ends, CDN writes observed", () => {
    const v = evaluateStabilityWindow(sample(0, 8008, 30000), sample(0, 8011, 30004));
    expect(v.ok).toBe(true);
    expect(v.kind).toBe("stable");
    expect(v.cdnDelta).toBe(3);
    expect(v.totalDelta).toBe(4);
  });

  it("a single observed CDN write is enough, when it is unambiguous", () => {
    const v = evaluateStabilityWindow(sample(0, 8008, 30000), sample(0, 8009, 30000));
    expect(v.ok).toBe(true);
    expect(v.kind).toBe("stable");
  });
});

describe("planPolicyChange", () => {
  it("REFUSES when removing the grants would leave an EMPTY policy", () => {
    // An empty policy cuts off CloudFront too — the OAC grant reaches the
    // bucket THROUGH a statement. That is a total media outage, not a lockdown.
    const plan = planPolicyChange([PUBLIC_READ]);
    expect(plan.kind).toBe("would-empty-policy");
    expect(plan.kept).toEqual([]);
    expect(plan.toRemove).toHaveLength(1);
  });

  it("REFUSES an empty-policy outcome even with several anonymous statements", () => {
    const plan = planPolicyChange([PUBLIC_READ, { ...PUBLIC_READ, Sid: "Legacy" }]);
    expect(plan.kind).toBe("would-empty-policy");
  });

  it("reports already-locked-down when there is no anonymous grant", () => {
    const plan = planPolicyChange([CLOUDFRONT]);
    expect(plan.kind).toBe("already-locked-down");
    expect(plan.toRemove).toEqual([]);
    expect(plan.kept).toEqual([CLOUDFRONT]);
  });

  it("reports already-locked-down for an empty statement list", () => {
    // Nothing to remove wins over would-be-empty: there is no mutation to
    // refuse, and this is the SUCCESS state, not a failure.
    expect(planPolicyChange([]).kind).toBe("already-locked-down");
  });

  it("proceeds when the CloudFront statement survives, and keeps it VERBATIM", () => {
    const plan = planPolicyChange([PUBLIC_READ, CLOUDFRONT]);
    expect(plan.kind).toBe("proceed");
    expect(plan.toRemove).toEqual([PUBLIC_READ]);
    // Byte-identical, Condition included — this statement is what keeps media
    // serving after the lockdown.
    expect(plan.kept).toEqual([CLOUDFRONT]);
  });

  it("preserves the relative order of kept statements", () => {
    const other: PolicyStatement = { ...CLOUDFRONT, Sid: "SecondKeeper" };
    const plan = planPolicyChange([CLOUDFRONT, PUBLIC_READ, other]);
    expect(plan.kept.map((s) => s.Sid)).toEqual(["AllowCloudFrontServicePrincipal", "SecondKeeper"]);
  });
});

describe("isAnonymousReadStatement", () => {
  it('matches the bare "*" principal', () => {
    expect(isAnonymousReadStatement(PUBLIC_READ)).toBe(true);
  });

  it('matches { AWS: "*" } and { AWS: ["*"] }', () => {
    expect(isAnonymousReadStatement({ ...PUBLIC_READ, Principal: { AWS: "*" } })).toBe(true);
    expect(isAnonymousReadStatement({ ...PUBLIC_READ, Principal: { AWS: ["*"] } })).toBe(true);
  });

  it("NEVER matches the CloudFront service principal", () => {
    expect(isAnonymousReadStatement(CLOUDFRONT)).toBe(false);
  });

  it("does not match a Deny, even with a wildcard principal", () => {
    // A public Deny is a guard, not a grant. Removing it would OPEN the bucket.
    expect(isAnonymousReadStatement({ ...PUBLIC_READ, Effect: "Deny" })).toBe(false);
  });

  it("does not match a named AWS account principal", () => {
    expect(
      isAnonymousReadStatement({ ...PUBLIC_READ, Principal: { AWS: "arn:aws:iam::1:root" } }),
    ).toBe(false);
  });
});

describe("parseWindowSeconds", () => {
  it("defaults to the calibrated window", () => {
    expect(parseWindowSeconds(["node", "script"])).toBe(DEFAULT_WINDOW_SECONDS);
    expect(DEFAULT_WINDOW_SECONDS).toBe(300);
  });

  it("accepts an explicit in-range value", () => {
    expect(parseWindowSeconds(["--window-seconds=600"])).toBe(600);
    expect(parseWindowSeconds([`--window-seconds=${MIN_WINDOW_SECONDS}`])).toBe(MIN_WINDOW_SECONDS);
    expect(parseWindowSeconds([`--window-seconds=${MAX_WINDOW_SECONDS}`])).toBe(MAX_WINDOW_SECONDS);
  });

  it("THROWS rather than clamping a too-short window", () => {
    // Clamping would let an operator believe they ran a 5-second gate and get a
    // 60-second one. The floor also stops the flag being used to reduce the
    // window to a formality.
    expect(() => parseWindowSeconds(["--window-seconds=5"])).toThrow(/between 60 and 3600/);
    expect(() => parseWindowSeconds(["--window-seconds=0"])).toThrow(/between 60 and 3600/);
    expect(() => parseWindowSeconds(["--window-seconds=-300"])).toThrow(/between 60 and 3600/);
  });

  it("THROWS on a too-long or unparseable window", () => {
    expect(() => parseWindowSeconds(["--window-seconds=99999"])).toThrow(/between 60 and 3600/);
    expect(() => parseWindowSeconds(["--window-seconds=abc"])).toThrow(/must be an integer/);
    expect(() => parseWindowSeconds(["--window-seconds=90.5"])).toThrow(/must be an integer/);
    expect(() => parseWindowSeconds(["--window-seconds="])).toThrow(/must be an integer/);
  });
});

describe("rollbackArtifactPath", () => {
  const now = new Date("2026-07-26T21:34:05.123Z");

  it("lands under the gitignored scripts/output tree", () => {
    // The policy document embeds the CloudFront distribution ARN, which embeds
    // the AWS account ID. It is an operational artifact, never a commit.
    expect(rollbackArtifactPath("ripple-media", now)).toBe(
      "scripts/output/s3-policy-rollback/ripple-media-20260726T213405Z.json",
    );
  });

  it("is chronologically sortable", () => {
    const earlier = rollbackArtifactPath("b", new Date("2026-07-26T09:00:00.000Z"));
    const later = rollbackArtifactPath("b", new Date("2026-07-26T21:00:00.000Z"));
    expect([later, earlier].sort()).toEqual([earlier, later]);
  });

  it("cannot be steered out of the output directory by the bucket env var", () => {
    const p = rollbackArtifactPath("../../../etc/evil", now);
    expect(p.startsWith("scripts/output/s3-policy-rollback/")).toBe(true);
    expect(p).not.toContain("..");
    expect(p).not.toContain("/etc/");
  });
});

/**
 * Source-text invariants on the executable. `main()` cannot be imported (it
 * connects to Prisma and S3 at import time), and the ORDERING of the re-count
 * relative to the mutation IS the fix — so it is asserted against the text.
 */
describe("lock-down-s3-public-read.ts wiring", () => {
  const src = readFileSync(
    path.resolve(__dirname, "..", "lock-down-s3-public-read.ts"),
    "utf8",
  );

  it("samples the target columns at least TWICE (window open and close)", () => {
    const calls = src.match(/await sampleTargets\(/g) ?? [];
    expect(calls.length, "a single sample is the TOCTOU this fix removes").toBeGreaterThanOrEqual(2);
  });

  it("evaluates the stability window BEFORE the PutBucketPolicy call", () => {
    const verdict = src.indexOf("evaluateStabilityWindow(before, after");
    const put = src.indexOf("new PutBucketPolicyCommand(");
    expect(verdict, "evaluateStabilityWindow(before, after) not found").toBeGreaterThan(-1);
    expect(put, "PutBucketPolicyCommand not found").toBeGreaterThan(-1);
    expect(verdict).toBeLessThan(put);
  });

  it("writes the rollback artifact BEFORE the PutBucketPolicy call", () => {
    const write = src.indexOf("writeFileSync(rollbackPath");
    const put = src.indexOf("new PutBucketPolicyCommand(");
    expect(write, "rollback artifact is never written to disk").toBeGreaterThan(-1);
    expect(write).toBeLessThan(put);
  });

  it("aborts the apply when the window verdict is not ok", () => {
    expect(src).toMatch(/if \(!verdict\.ok\)/);
  });

  it("prints the PER-COLUMN evidence, not just the aggregate", () => {
    // The aggregate cdn delta can be carried entirely by one healthy producer
    // while the suspect one is idle. The operator has to be able to see which
    // columns the window actually exercised.
    expect(src).toContain("cdnByTarget");
    expect(src).toMatch(/NOT EXERCISED/);
    // …and before the verdict, so it survives an abort.
    expect(src.indexOf("NOT EXERCISED")).toBeLessThan(
      src.indexOf("evaluateStabilityWindow(before, after"),
    );
  });

  it("does not stall the read-only dry run on the window", () => {
    // The wait must sit on the --apply path only; a multi-minute preview is how
    // you train an operator to stop previewing.
    const dryRunReturn = src.indexOf("DRY RUN — no write performed");
    const sleepCall = src.indexOf("await sleep(remainingMs)");
    expect(sleepCall).toBeGreaterThan(dryRunReturn);
  });
});
