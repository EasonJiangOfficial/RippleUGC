/**
 * The PURE core of the S3 → CDN backlog rewrite (#56): given a persisted media
 * URL, decide what — if anything — should happen to it.
 *
 * ## Why this is a separate module
 *
 * `scripts/rewrite-bare-s3-urls-to-cdn.ts` is an executable: importing it runs
 * `main()`, which opens a Prisma connection. That made its decision function
 * (`toCdnUrl`) effectively untestable, so the single most consequential piece of
 * logic in a 14k-row production rewrite had ZERO unit tests. Everything here is
 * pure — no I/O, no env reads, no `process.argv` — so it can be exercised
 * exhaustively against fixtures. `scripts/__tests__/s3-cdn-rewrite-plan.test.ts`
 * is that net.
 *
 * ## Single source of truth for "is this a bare-bucket URL"
 *
 * The host regex is NOT redeclared here. `lib/storage-url.ts` owns it and
 * exposes `isBareBucketUrl` / `isS3StorageHost`; this module composes those.
 * The previous arrangement had the regex written out twice — once in
 * `lib/storage-url.ts`, once in the rewrite script — held together by a
 * "keep these byte-identical" comment. The runtime read-repair
 * (`normalizeStoredMediaUrl`) and this one-off data rewrite now cannot disagree
 * about which rows they cover, because they consult the same predicate.
 */
import { MEDIA_CDN_HOST, isBareBucketUrl, isS3StorageHost } from "@/lib/storage-url";

/**
 * What the rewrite should do with one persisted value.
 *
 * Every non-`rewritable` kind means LEAVE THE ROW ALONE. They are separated
 * rather than lumped into one "skip" because the counts are the operator's
 * evidence: "3 presigned" is fine and expected, "3 malformed" is a data bug,
 * and a dry run that reported a single `skipped` total would hide the
 * difference.
 */
export type MediaUrlClass =
  /** null / undefined / blank-after-trim. */
  | "empty"
  /** Not parseable by `new URL()` — e.g. a relative path, or `[SENSITIVE]/…`. */
  | "malformed"
  /** Already on the CDN host. The rewrite is a no-op; this is the target state. */
  | "already-cdn"
  /**
   * Carries `X-Amz-Signature`. Authenticated by SigV4, therefore UNAFFECTED by
   * removing public read — and host-swapping it would strip the signature and
   * break a URL that currently works.
   */
  | "presigned"
  /**
   * Bare-bucket host but carries some other query string. Not something
   * `getPublicUrl` emits, so its provenance is unknown; refuse rather than
   * guess whether the query is load-bearing.
   */
  | "query-string"
  /**
   * Bare-bucket host with a `#fragment`. `getPublicUrl` percent-encodes `#` in
   * a key (`%23`), so a RAW `#` means the value did not come from it and the
   * text after `#` is not part of the object key. Host-swapping would silently
   * drop it and point at a DIFFERENT object.
   */
  | "fragment"
  /** Bare-bucket host with no object key at all (`https://bucket.s3…/`). */
  | "bucket-root"
  /** Some other host entirely — a platform CDN, YouTube, anything. Not ours. */
  | "foreign-host"
  /** A bare-bucket URL that is safe to host-swap onto the CDN. */
  | "rewritable";

export type MediaUrlDecision =
  | { kind: Exclude<MediaUrlClass, "rewritable">; to: null }
  | { kind: "rewritable"; to: string };

/**
 * SQL pattern used to PRESELECT candidate rows.
 *
 * DELIBERATELY WIDER than `classifyMediaUrl` accepts. The old selector was
 * `%.s3.%.amazonaws.com/%`, which is NARROWER than the host regex it was
 * supposed to mirror: the regex also accepts the legacy dash form
 * (`bucket.s3-us-west-2.amazonaws.com`), and `LIKE '%.s3.%'` cannot match it.
 * A selector narrower than the predicate silently strands rows AND makes the
 * script's own "bare-S3 remaining: 0" line — the very number the lockdown
 * precondition trusts — read clean while such rows persist.
 *
 * The invariant is therefore: **SQL selector ⊇ JS predicate.** Widening costs
 * only some extra rows fetched and immediately classified as `presigned` /
 * `foreign-host`; narrowing costs correctness. Enforced by a test.
 */
export const BARE_CANDIDATE_LIKE = "%amazonaws.com/%";

/**
 * The operator this pattern MUST be used with. Not decoration — the pairing is
 * part of the selector.
 *
 * A URL hostname is case-INSENSITIVE (`new URL()` lowercases it, and so does
 * every predicate in `lib/storage-url.ts`), but Postgres `LIKE` is
 * case-SENSITIVE. With plain `LIKE`, a row stored as
 * `https://BUCKET.S3.US-EAST-1.AMAZONAWS.COM/key` classifies as `rewritable`
 * yet is never preselected — the selector-narrower-than-predicate bug again,
 * in a second guise. `ILIKE` closes it.
 */
export const BARE_CANDIDATE_LIKE_OPERATOR = "ILIKE" as const;

/**
 * Classify one persisted value against the CDN origin we are migrating TO.
 *
 * `cdnOrigin` must be a validated origin (see `validateCdnOrigin`) with no
 * trailing slash.
 */
export function classifyMediaUrl(
  value: string | null | undefined,
  cdnOrigin: string,
): MediaUrlDecision {
  if (value == null) return { kind: "empty", to: null };
  const trimmed = value.trim();
  if (!trimmed) return { kind: "empty", to: null };

  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return { kind: "malformed", to: null };
  }

  let cdn: URL;
  try {
    cdn = new URL(cdnOrigin);
  } catch {
    throw new Error(`cdnOrigin is not a valid absolute URL: ${JSON.stringify(cdnOrigin)}`);
  }
  if (u.hostname.toLowerCase() === cdn.hostname.toLowerCase()) {
    return { kind: "already-cdn", to: null };
  }

  // `isBareBucketUrl` is false for presigned URLs by design, so the signature
  // check has to come from the parsed URL, not from that predicate.
  if (u.searchParams.has("X-Amz-Signature")) {
    return { kind: "presigned", to: null };
  }
  if (!isBareBucketUrl(trimmed)) {
    // Anything left on an AWS host is a shape `getPublicUrl` never emits
    // (path-style, a different service). Report it as foreign rather than
    // inventing a rewrite for a path whose first segment may be the bucket.
    return { kind: "foreign-host", to: null };
  }
  if (u.search) return { kind: "query-string", to: null };
  if (u.hash) return { kind: "fragment", to: null };
  if (u.pathname === "" || u.pathname === "/") {
    return { kind: "bucket-root", to: null };
  }

  // Swap ONLY the host. `u.pathname` is already percent-encoded exactly as
  // `getPublicUrl` encoded it, so copying it verbatim avoids both
  // double-encoding and losing the encoding of keys containing spaces / `?` /
  // `#` (Drive imports key objects by raw filename).
  return { kind: "rewritable", to: `${cdnOrigin}${u.pathname}` };
}

/**
 * The CDN URL for a bare-bucket value, or `null` when the row must be left
 * alone. Thin nullable wrapper over `classifyMediaUrl` for call sites that only
 * need the yes/no.
 */
export function toCdnUrl(
  value: string | null | undefined,
  cdnOrigin: string,
): string | null {
  return classifyMediaUrl(value, cdnOrigin).to;
}

/**
 * TOTAL form of the rewrite: returns the new value when rewritable and the
 * input UNCHANGED otherwise.
 *
 * This is the function idempotency is stated over —
 * `rewriteToCdn(rewriteToCdn(x)) === rewriteToCdn(x)` for every input — which
 * is what makes an interrupted run safe to re-run over rows it already touched.
 */
export function rewriteToCdn(value: string, cdnOrigin: string): string {
  return classifyMediaUrl(value, cdnOrigin).to ?? value;
}

/**
 * Make a stored media URL safe to PRINT.
 *
 * Found the hard way: the first full audit run printed a sample row verbatim
 * and it was a presigned `SapientScan.videoUrl` — so the operator log captured
 * `X-Amz-Credential` (which embeds a live AWS access key ID) and the full
 * `X-Amz-Signature`. Expired or not, an access key ID does not belong in a
 * transcript, a scrollback buffer, or a pasted report.
 *
 * Scheme + host + path are KEPT — they are the whole point of a sample — and
 * the entire query string is replaced by a marker naming the parameters that
 * were present, so the shape stays diagnosable without the secrets.
 * Unparseable values are truncated rather than echoed whole, since a malformed
 * value can be an arbitrary log line.
 */
export function redactMediaUrlForLog(value: string, maxLength = 240): string {
  const trimmed = value.trim();
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength)}…` : trimmed;
  }
  let out = `${u.protocol}//${u.host}${u.pathname}`;
  if (u.search) {
    const keys = [...new Set([...u.searchParams.keys()])].sort();
    out += `?<redacted: ${keys.join(",")}>`;
  }
  if (u.hash) out += "#<redacted>";
  return out.length > maxLength ? `${out.slice(0, maxLength)}…` : out;
}

/**
 * Resolve the run mode from argv.
 *
 * Dry run is the DEFAULT — a bare invocation writes nothing. `--dry-run` exists
 * anyway, and is not redundant: the safe mode of a 14k-row production UPDATE
 * should be statable OUT LOUD in the command line that goes into a runbook, a
 * PR description, or an operator's scrollback, rather than inferred from the
 * absence of a flag. "I ran the rewrite script" and "I ran the rewrite script
 * `--dry-run`" are the same action and very different sentences.
 *
 * Passing BOTH is a hard error rather than a precedence rule. Either precedence
 * betrays somebody: if `--apply` wins, `--dry-run --apply` silently writes; if
 * `--dry-run` wins, an operator who meant to apply walks away believing 14,457
 * rows moved when none did. Refusing is the only reading that cannot be wrong.
 */
export function resolveRunMode(argv: readonly string[]): "apply" | "dry-run" {
  const apply = argv.includes("--apply");
  const dryRun = argv.includes("--dry-run");
  if (apply && dryRun) {
    throw new Error(
      "--apply and --dry-run are mutually exclusive. Pass exactly one " +
        "(or neither — dry run is the default).",
    );
  }
  return apply ? "apply" : "dry-run";
}

/**
 * Validate the origin we rewrite TO, returning it without a trailing slash.
 *
 * Load-bearing, not theoretical: `.env.local` on a dev machine has NO
 * `MEDIA_CDN_URL`, and `getPublicUrl` SILENTLY falls back to the bare bucket
 * host when it is unset. Deriving the target through `getPublicUrl` would make
 * the script "rewrite" every row to the exact URL it is trying to eliminate and
 * then report success.
 */
export function validateCdnOrigin(raw: string | null | undefined): string {
  const trimmed = raw?.trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new Error(
      "MEDIA_CDN_URL is not set. This script rewrites rows TO that host; " +
        "without it there is nothing to rewrite to (and getPublicUrl would be " +
        "emitting bare-S3 URLs on this machine anyway). Set it and re-run.",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`MEDIA_CDN_URL is not a valid absolute URL: "${trimmed}"`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`MEDIA_CDN_URL must be https, got "${parsed.protocol}"`);
  }
  if (!parsed.hostname.includes(".")) {
    throw new Error(
      `MEDIA_CDN_URL must have a dotted public hostname, got "${parsed.hostname}"`,
    );
  }
  if (isS3StorageHost(parsed.hostname)) {
    throw new Error(
      `MEDIA_CDN_URL points at an AWS S3 host ("${parsed.hostname}"). That is the ` +
        "host we are migrating AWAY from — refusing to run.",
    );
  }
  return trimmed;
}

/**
 * Same validation, but for the READ-ONLY reporters
 * (`scripts/audit-s3-url-shapes.ts`, the lockdown precondition), which need a
 * CDN origin to recognise already-migrated rows but must not refuse to run just
 * because a dev machine's `.env.local` has no `MEDIA_CDN_URL`.
 *
 * The default is derived from `MEDIA_CDN_HOST` — the ONE canonical constant in
 * `lib/storage-url.ts` — rather than a copy of the hostname pasted per script,
 * so a CDN move updates every consumer at once.
 *
 * WHY THIS EXISTS RATHER THAN AN INLINE `?? "https://…"`: both reporters
 * originally did `process.env.MEDIA_CDN_URL?.trim().replace(/\/+$/, "") || "…"`.
 * That is a TRUTHINESS check, and it is the precise shape that put
 * `[SENSITIVE]/inspiration/…` into 1,018 production rows — the placeholder is
 * truthy, so it wins over the fallback and becomes the "CDN origin" every row
 * is then classified against.
 *
 * `lib/__tests__/media-cdn-url-hardening.test.ts` now genuinely catches that
 * pattern repo-wide: its "NO file falls back on the CDN origin with `||`"
 * assertion scans every non-test source line. UNTIL 2026-07-26 this sentence
 * was an over-claim — the only structural check that existed was an allowlist
 * of files permitted to READ the env var, which would not have noticed a `||`
 * reintroduced inside an already-allowlisted file. This is the fix that
 * assertion asks for, not an exemption from it. `??` (not `||`) so an
 * explicitly-blank value is a loud error rather than a silent fallback.
 */
export function resolveCdnOriginOrDefault(raw: string | null | undefined): string {
  return validateCdnOrigin(raw ?? `https://${MEDIA_CDN_HOST}`);
}
