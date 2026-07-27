/**
 * The PURE decision core of `scripts/lock-down-s3-public-read.ts` (#56).
 *
 * ## Why this is a separate module
 *
 * Same reason as `scripts/s3-cdn-rewrite-plan.ts`: the lockdown script is an
 * EXECUTABLE — importing it runs `main()`, which opens a Prisma connection and
 * talks to S3. That made every one of its decisions untestable, so the guards
 * standing between a working media pipeline and a bucket-wide 403 had ZERO unit
 * tests. `scripts/__tests__/s3-lockdown-plan.test.ts` is that net.
 *
 * Everything here is pure: no I/O, no env reads, no `process.argv`, no clock.
 * The script supplies the samples, the policy document, and the timestamp.
 */

export type PolicyStatement = {
  Sid?: string;
  Effect: string;
  Principal: unknown;
  Action: unknown;
  Resource: unknown;
  Condition?: unknown;
};

/**
 * A statement grants anonymous read when its Principal is the wildcard — either
 * the bare string `"*"` or `{ AWS: "*" }`. A statement with a Condition is NOT
 * treated as anonymous here: the CloudFront grant is a Service principal and is
 * additionally ArnLike-conditioned, so it can never match this predicate.
 */
export function isAnonymousReadStatement(s: PolicyStatement): boolean {
  if (s.Effect !== "Allow") return false;
  const p = s.Principal;
  const wildcard =
    p === "*" ||
    (typeof p === "object" &&
      p !== null &&
      "AWS" in p &&
      ((p as { AWS: unknown }).AWS === "*" ||
        (Array.isArray((p as { AWS: unknown }).AWS) &&
          (p as { AWS: unknown[] }).AWS.includes("*"))));
  return Boolean(wildcard);
}

/**
 * What to do with the bucket policy.
 *
 * The ORDER these are decided in is load-bearing and matches the script's
 * original control flow: "nothing to remove" wins over "removing would empty
 * the policy", because a policy with no anonymous grant at all is the SUCCESS
 * state (already locked down) even when it is also empty — there is no
 * mutation to refuse.
 */
export type PolicyPlan =
  /** No anonymous-read statement present. The bucket is already locked down. */
  | { kind: "already-locked-down"; toRemove: PolicyStatement[]; kept: PolicyStatement[] }
  /**
   * Removing the anonymous grants would leave NO statements at all. That cuts
   * off CloudFront too — the OAC grant reaches the bucket through a policy
   * statement, so an empty policy is a total media outage, not a lockdown.
   */
  | { kind: "would-empty-policy"; toRemove: PolicyStatement[]; kept: PolicyStatement[] }
  /** Anonymous grants to drop, and at least one statement surviving. */
  | { kind: "proceed"; toRemove: PolicyStatement[]; kept: PolicyStatement[] };

export function planPolicyChange(statements: PolicyStatement[]): PolicyPlan {
  const toRemove = statements.filter(isAnonymousReadStatement);
  const kept = statements.filter((s) => !isAnonymousReadStatement(s));
  if (toRemove.length === 0) return { kind: "already-locked-down", toRemove, kept };
  if (kept.length === 0) return { kind: "would-empty-policy", toRemove, kept };
  return { kind: "proceed", toRemove, kept };
}

/**
 * One observation of the rewrite-target columns, taken at a single instant.
 *
 * `bare` is the number the lockdown has always gated on. `cdn` and `total` are
 * what turn a single observation into EVIDENCE — see `evaluateStabilityWindow`.
 */
export type TargetSample = {
  /** Rows still holding a bare-bucket URL for the bucket being locked down. */
  bare: number;
  /**
   * Rows whose target column is on the CDN host. A strictly rising `cdn` is
   * direct proof that media-URL writes are happening AND landing on the CDN.
   */
  cdn: number;
  /**
   * Total rows across the target tables. Rises on INSERT only, so it proves
   * the producers are alive but says nothing about what they wrote into the
   * media columns — deliberately the WEAK signal (see below).
   */
  total: number;
};

export type StabilityVerdictKind =
  /** Both samples clean AND live CDN writes observed. The genuine all-clear. */
  | "stable"
  /** Bare rows present when the window opened — the classic precondition failure. */
  | "bare-at-open"
  /**
   * Bare rows appeared DURING the window. This is the time-of-check/time-of-use
   * race the window exists to catch: the opening count was zero, so the old
   * code would already have removed the grant.
   */
  | "bare-at-close"
  /**
   * Zero bare rows, but no media-URL write landed on the CDN during the window
   * either. Nothing was proven — see the fail-closed argument below.
   */
  | "quiet-window";

export type StabilityVerdict = {
  ok: boolean;
  kind: StabilityVerdictKind;
  /** Change in CDN-hosted rows across the window. The STRONG signal. */
  cdnDelta: number;
  /** Change in total rows across the window. The WEAK signal. */
  totalDelta: number;
  reason: string;
};

/**
 * Decide whether a stability window justifies removing the public-read grant.
 *
 * ## WHY A WINDOW AND NOT A RE-CHECK
 *
 * The original precondition counted bare rows ~60 lines before the
 * `PutBucketPolicy`, with an S3 `GetBucketPolicy` round trip in between. Any
 * row written in that gap was invisible to the check and 403'd the instant the
 * grant was removed. A bare re-check immediately before the write shrinks that
 * gap but does not close the real hole, because the precondition proves the
 * WRONG THING: it validates STORED STATE AT ONE INSTANT, when the invariant
 * that actually makes the lockdown safe is "no producer can still emit a
 * bare-bucket URL". A producer that is still broken would break new media
 * continuously, and a zero count would have been a green light for an ongoing
 * outage.
 *
 * Two counts bracketing a wait, plus proof that writes occurred in between,
 * upgrades the check from "the table is clean right now" to "the table stayed
 * clean while the producers were actively writing to it".
 *
 * ## WHY `cdn` RISING, NOT JUST `total` RISING
 *
 * `total` (row count) rises on INSERT — including inserts that leave the media
 * column NULL, which prove nothing about URL construction. `cdn` rises only
 * when something persisted a media URL on the CDN host. That is precisely the
 * observable form of "a producer ran and did not emit a bare-bucket URL", so it
 * is the signal the verdict turns on. `totalDelta` is reported for the
 * operator's context and is deliberately NOT sufficient on its own.
 *
 * A non-positive `cdnDelta` is treated as quiet even when negative: a drop
 * means rows were deleted, and deletions can net out concurrent writes, so a
 * negative delta is if anything LESS informative than a flat one.
 *
 * ## WHY A QUIET WINDOW FAILS CLOSED
 *
 * A window in which nothing was written proves nothing — it is indistinguishable
 * from a window in which every producer is broken and simply idle. Accepting it
 * would make the whole mechanism theatre, so the default is to ABORT.
 *
 * `allowQuietWindow` exists for the one legitimate case: an operator who KNOWS
 * the scrapers are paused (a maintenance window is exactly when someone would
 * run this) and is relying on the static producer audit instead. It downgrades
 * ONLY the "no writes observed" condition to a warning. It never relaxes the
 * bare-row checks — a non-zero count still aborts with the flag set, because
 * that is observed corruption rather than absent evidence.
 */
export function evaluateStabilityWindow(
  before: TargetSample,
  after: TargetSample,
  opts: { allowQuietWindow: boolean } = { allowQuietWindow: false },
): StabilityVerdict {
  const cdnDelta = after.cdn - before.cdn;
  const totalDelta = after.total - before.total;

  if (before.bare > 0) {
    return {
      ok: false,
      kind: "bare-at-open",
      cdnDelta,
      totalDelta,
      reason:
        `${before.bare} row(s) already held bare-bucket URLs when the window ` +
        `opened. Run the rewrite to completion first.`,
    };
  }
  if (after.bare > 0) {
    return {
      ok: false,
      kind: "bare-at-close",
      cdnDelta,
      totalDelta,
      reason:
        `RACE DETECTED: the opening count was 0 but ${after.bare} bare-bucket ` +
        `row(s) appeared during the window. A producer is STILL emitting ` +
        `bare-bucket URLs — removing the grant would break them immediately, ` +
        `and would keep breaking every new row. Fix the producer (almost ` +
        `certainly a service missing a valid MEDIA_CDN_URL) before retrying.`,
    };
  }
  if (cdnDelta <= 0) {
    return {
      ok: opts.allowQuietWindow,
      kind: "quiet-window",
      cdnDelta,
      totalDelta,
      reason:
        `no media URL landed on the CDN during the window (cdn delta ` +
        `${cdnDelta}, total delta ${totalDelta}). Zero bare rows is therefore ` +
        `unproven rather than proven: an idle producer and a broken one look ` +
        `identical from here.` +
        (opts.allowQuietWindow
          ? ` PROCEEDING ANYWAY because --allow-quiet-window was passed.`
          : ` Re-run during producer activity, or pass --allow-quiet-window if` +
            ` you are deliberately relying on the static producer audit.`),
    };
  }
  return {
    ok: true,
    kind: "stable",
    cdnDelta,
    totalDelta,
    reason:
      `${cdnDelta} media URL(s) landed on the CDN during the window and NONE ` +
      `landed on the bare bucket. The producers are demonstrably clean.`,
  };
}

/**
 * Default stability window, in seconds.
 *
 * Calibrated against the measured write rate: two audit runs ~4 minutes apart
 * saw `already-cdn` rise 8,006 -> 8,008 while `rewritable` held at 14,457 —
 * roughly 0.5 CDN writes per minute. At that rate a 5-minute window expects
 * ~2.5 writes, so the probability of observing none (Poisson, lambda 2.5) is
 * ~8%. That residual is not a safety hole: a quiet window ABORTS, so the failure
 * mode is a re-run, not a bad lockdown.
 *
 * Longer windows (10 min: ~0.7% quiet) buy fewer false aborts, not more safety,
 * and they trade against the thing that actually degrades safety — an operator
 * who will not sit through the gate and reaches for the escape hatch instead.
 * Five minutes is short enough to be tolerated inside a change window and long
 * enough that a genuinely live pipeline will show itself.
 */
export const DEFAULT_WINDOW_SECONDS = 300;

/** Below this the window is theatre — too short to observe a ~0.5/min process. */
export const MIN_WINDOW_SECONDS = 60;
/** Above this the operator has stopped watching; re-run instead. */
export const MAX_WINDOW_SECONDS = 3600;

/**
 * Parse `--window-seconds=N` from argv.
 *
 * Rejects out-of-range and unparseable values LOUDLY rather than clamping:
 * silently turning `--window-seconds=5` into 60 would let an operator believe
 * they ran a 5-second gate and get a 60-second one, or vice versa. The floor
 * exists so the flag cannot be used to reduce the window to a formality.
 */
export function parseWindowSeconds(argv: readonly string[]): number {
  const arg = argv.find((a) => a.startsWith("--window-seconds="));
  if (!arg) return DEFAULT_WINDOW_SECONDS;
  const raw = arg.slice("--window-seconds=".length);
  // Matched as TEXT rather than fed to `Number`, which maps "" and " " to 0 —
  // an empty flag would otherwise be reported as an out-of-range window rather
  // than as the typo it is.
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new Error(`--window-seconds must be an integer, got ${JSON.stringify(raw)}`);
  }
  const n = Number(raw.trim());
  if (n < MIN_WINDOW_SECONDS || n > MAX_WINDOW_SECONDS) {
    throw new Error(
      `--window-seconds must be between ${MIN_WINDOW_SECONDS} and ` +
        `${MAX_WINDOW_SECONDS}, got ${n}`,
    );
  }
  return n;
}

/**
 * Where the pre-change bucket policy is saved before anything is mutated.
 *
 * `scripts/output/` is already gitignored ("Local scratch script output"), which
 * matters: the policy document names the bucket and the CloudFront distribution
 * ARN, and that ARN embeds the AWS account ID. It is an operational artifact,
 * not a commit.
 *
 * The timestamp is second-resolution UTC with the punctuation stripped, so the
 * name sorts chronologically and is safe on every filesystem. The bucket name is
 * sanitised even though S3 bucket names cannot legally contain a path separator
 * — the value arrives from an environment variable, and a filename built from
 * unvalidated env is not a place to rely on someone else's validation.
 */
export function rollbackArtifactPath(bucket: string, now: Date): string {
  const stamp = now.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[:-]/g, "");
  // Separators become `_`, then any run of dots collapses too: `_` alone would
  // turn `../../x` into `.._.._x`, which is neutered as a traversal but still
  // produces a filename starting with a dot-run. Neither `.` nor `..` should
  // ever be able to appear as a path component built from an env var.
  const safeBucket = bucket.replace(/[^A-Za-z0-9._-]/g, "_").replace(/\.{2,}/g, "_");
  return `scripts/output/s3-policy-rollback/${safeBucket}-${stamp}.json`;
}
