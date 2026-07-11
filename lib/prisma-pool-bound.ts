/**
 * Env-activated Prisma connection-pool bounding.
 *
 * WHY: Supabase's Supavisor pooler enforces a client-side cap
 * (`FATAL: (EMAXCONN) max client connections reached, limit: 200`). Prisma's
 * default per-process pool is `num_cpus * 2 + 1`, and Railway/Vercel containers
 * observe the HOST's CPU count — so every worker replica and every serverless
 * lambda can hold a large pool. Multiplied across services and deploy churn,
 * that overruns the pooler's cap and bursts EMAXCONN → 500s on the plan-gate,
 * notification count, NextAuth role re-checks, and worker plan sync. Postgres
 * itself is healthy; the choke is the pooler's per-client ceiling.
 *
 * WHAT: append `connection_limit` and/or `pool_timeout` query params to the
 * runtime DATABASE_URL so each PrismaClient bounds its own pool. The knobs come
 * from env (`PRISMA_CONNECTION_LIMIT`, `PRISMA_POOL_TIMEOUT`).
 *
 * ROLLOUT SAFETY (the load-bearing property): with NEITHER env var set, every
 * helper here is a pure no-op — `boundedDatasourcesFromEnv()` returns `{}`, so
 * the constructed client is byte-identical in behavior to before this change.
 * The operator opts in per-service by setting the env on Railway/Vercel AFTER
 * merge. Params already present in the URL always win and are never overridden.
 *
 * Migrations are unaffected: `prisma migrate deploy` runs via the Prisma CLI
 * against the schema's `directUrl = env("DIRECT_URL")` — it never touches the
 * runtime PrismaClient constructed here.
 *
 * SECURITY: this module never logs, throws, or otherwise emits the database URL
 * or any fragment of it, and never emits an env var VALUE. On any parse problem
 * it fails open (returns the input unchanged) with a single redacted warning.
 */

/** Redacted, one-line warnings — never contain a URL or an env var value. */
function warnRedacted(message: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[prisma-pool-bound] ${message}`);
}

/** A value we are willing to append: a real, finite, positive integer. */
function isPositiveInteger(value: number | undefined): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    Number.isFinite(value) &&
    value > 0
  );
}

export interface PoolBoundOptions {
  /** Prisma `connection_limit` (max pool size per process). */
  connectionLimit?: number;
  /** Prisma `pool_timeout` in seconds (wait for a free connection). */
  poolTimeout?: number;
}

/**
 * Pure. Return `url` with `connection_limit` / `pool_timeout` query params
 * APPENDED — but only for params that are (a) requested as a positive integer
 * and (b) not already present in the URL. Params already in the URL always win.
 *
 * Guarantees:
 * - `undefined` / empty input → returned unchanged (passthrough).
 * - Nothing to append (no valid opts, or all requested params already present)
 *   → the ORIGINAL string is returned byte-for-byte unchanged.
 * - Malformed URL, or a non-postgres scheme → returned unchanged (fail open)
 *   plus ONE redacted `console.warn` that contains no URL content.
 * - When it does append, it concatenates onto the original string (no URL
 *   re-serialization) so the existing bytes — password, `pgbouncer=true`, any
 *   other params — are preserved exactly.
 */
export function boundDatabaseUrl(
  url: string | undefined,
  options: PoolBoundOptions = {},
): string | undefined {
  // undefined / empty passthrough — nothing to bound.
  if (!url) {
    return url;
  }

  const wantLimit = isPositiveInteger(options.connectionLimit);
  const wantTimeout = isPositiveInteger(options.poolTimeout);

  // No valid knob requested → return the input untouched (byte-identical).
  if (!wantLimit && !wantTimeout) {
    return url;
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Fail open: leave the URL exactly as-is. No URL content in the message.
    warnRedacted("DATABASE_URL could not be parsed; leaving connection settings unchanged");
    return url;
  }

  const scheme = parsed.protocol.toLowerCase();
  if (scheme !== "postgres:" && scheme !== "postgresql:") {
    warnRedacted("DATABASE_URL is not a postgres URL; leaving connection settings unchanged");
    return url;
  }

  const toAppend: string[] = [];
  if (wantLimit && !parsed.searchParams.has("connection_limit")) {
    toAppend.push(`connection_limit=${options.connectionLimit}`);
  }
  if (wantTimeout && !parsed.searchParams.has("pool_timeout")) {
    toAppend.push(`pool_timeout=${options.poolTimeout}`);
  }

  // All requested params already present → nothing to do; original wins.
  if (toAppend.length === 0) {
    return url;
  }

  // `parsed.search` is "" when there is no query string, "?..." otherwise —
  // a robust way to pick the separator without misreading a '?' in credentials.
  const separator = parsed.search ? "&" : "?";
  return `${url}${separator}${toAppend.join("&")}`;
}

/**
 * Strictly parse a positive-integer env var. Returns `undefined` for:
 * - unset / empty (a legitimate no-op — NO warning), or
 * - anything that is not a bare positive integer (emits ONE redacted warning
 *   naming the variable — never its value).
 *
 * Rejects: "0", "-5", "abc", "1.5", "  " → undefined. Accepts: "10", " 10 ".
 */
export function parsePositiveIntEnv(
  raw: string | undefined,
  varName: string,
): number | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return undefined;
  }
  // Bare digits only — rejects signs, decimals, exponents, whitespace-in-middle.
  if (!/^\d+$/.test(trimmed)) {
    warnRedacted(`${varName} must be a positive integer; ignoring it`);
    return undefined;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    warnRedacted(`${varName} must be a positive integer; ignoring it`);
    return undefined;
  }
  return parsed;
}

/**
 * Build the `datasources` override for a PrismaClient constructor from env.
 *
 * Returns `{}` (an empty object, spreadable into the constructor with zero
 * effect) whenever nothing should change — env unset, DATABASE_URL absent, or
 * the URL already carries the requested params. Returns
 * `{ datasources: { db: { url } } }` ONLY when a bounded URL that differs from
 * the raw one was produced. This is what makes the change byte-identical until
 * the operator sets the env.
 */
export function boundedDatasourcesFromEnv(): {
  datasources?: { db: { url: string } };
} {
  const raw = process.env.DATABASE_URL;
  const connectionLimit = parsePositiveIntEnv(
    process.env.PRISMA_CONNECTION_LIMIT,
    "PRISMA_CONNECTION_LIMIT",
  );
  const poolTimeout = parsePositiveIntEnv(
    process.env.PRISMA_POOL_TIMEOUT,
    "PRISMA_POOL_TIMEOUT",
  );

  const bounded = boundDatabaseUrl(raw, { connectionLimit, poolTimeout });

  if (bounded === undefined || bounded === raw) {
    return {};
  }
  return { datasources: { db: { url: bounded } } };
}
