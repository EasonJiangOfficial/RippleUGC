import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  boundDatabaseUrl,
  parsePositiveIntEnv,
  boundedDatasourcesFromEnv,
} from "@/lib/prisma-pool-bound";

// A recognizable, obviously-sensitive fragment we can assert never leaks into
// any console.warn output. Passwords in a real DATABASE_URL are the crown
// jewels — the redaction guarantee is the reason this module exists.
const SECRET = "supersecretpw";
const PG_URL = `postgresql://appuser:${SECRET}@db.example.com:6543/postgres`;

describe("boundDatabaseUrl — passthrough / no-op", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
  });

  it("returns undefined for undefined input", () => {
    expect(boundDatabaseUrl(undefined, { connectionLimit: 10 })).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it("returns empty string for empty input (cannot bound nothing)", () => {
    expect(boundDatabaseUrl("", { connectionLimit: 10 })).toBe("");
    expect(warn).not.toHaveBeenCalled();
  });

  it("returns the URL byte-identical when no options are requested", () => {
    expect(boundDatabaseUrl(PG_URL, {})).toBe(PG_URL);
    expect(boundDatabaseUrl(PG_URL)).toBe(PG_URL);
    expect(warn).not.toHaveBeenCalled();
  });

  it("ignores a zero connection limit (not a positive integer)", () => {
    expect(boundDatabaseUrl(PG_URL, { connectionLimit: 0 })).toBe(PG_URL);
  });

  it("ignores a negative pool timeout (not a positive integer)", () => {
    expect(boundDatabaseUrl(PG_URL, { poolTimeout: -5 })).toBe(PG_URL);
  });

  it("ignores a non-integer connection limit", () => {
    expect(boundDatabaseUrl(PG_URL, { connectionLimit: 1.5 })).toBe(PG_URL);
    expect(boundDatabaseUrl(PG_URL, { connectionLimit: Number.NaN })).toBe(PG_URL);
    expect(boundDatabaseUrl(PG_URL, { connectionLimit: Number.POSITIVE_INFINITY })).toBe(PG_URL);
  });
});

describe("boundDatabaseUrl — appending", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
  });

  it("appends connection_limit with '?' when there is no query string", () => {
    expect(boundDatabaseUrl(PG_URL, { connectionLimit: 10 })).toBe(
      `${PG_URL}?connection_limit=10`,
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("appends pool_timeout with '?' when there is no query string", () => {
    expect(boundDatabaseUrl(PG_URL, { poolTimeout: 15 })).toBe(
      `${PG_URL}?pool_timeout=15`,
    );
  });

  it("appends both params in a stable order", () => {
    expect(
      boundDatabaseUrl(PG_URL, { connectionLimit: 10, poolTimeout: 15 }),
    ).toBe(`${PG_URL}?connection_limit=10&pool_timeout=15`);
  });

  it("appends with '&' and preserves an existing query string", () => {
    const withQuery = `${PG_URL}?sslmode=require`;
    expect(boundDatabaseUrl(withQuery, { connectionLimit: 10 })).toBe(
      `${withQuery}&connection_limit=10`,
    );
  });

  it("preserves pgbouncer=true untouched while appending", () => {
    const withPgbouncer = `${PG_URL}?pgbouncer=true`;
    const result = boundDatabaseUrl(withPgbouncer, { connectionLimit: 10 });
    expect(result).toBe(`${withPgbouncer}&connection_limit=10`);
    expect(result).toContain("pgbouncer=true");
  });

  it("supports the postgres:// short scheme", () => {
    const shortScheme = `postgres://appuser:${SECRET}@db.example.com:6543/postgres`;
    expect(boundDatabaseUrl(shortScheme, { connectionLimit: 10 })).toBe(
      `${shortScheme}?connection_limit=10`,
    );
  });
});

describe("boundDatabaseUrl — existing params always win (never overridden)", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
  });

  it("does NOT override an existing connection_limit", () => {
    const url = `${PG_URL}?connection_limit=3`;
    // request a DIFFERENT limit — the URL's value must survive untouched.
    expect(boundDatabaseUrl(url, { connectionLimit: 99 })).toBe(url);
  });

  it("does NOT override an existing pool_timeout", () => {
    const url = `${PG_URL}?pool_timeout=2`;
    expect(boundDatabaseUrl(url, { poolTimeout: 99 })).toBe(url);
  });

  it("returns the input byte-identical when BOTH params already present", () => {
    const url = `${PG_URL}?connection_limit=3&pool_timeout=2`;
    expect(boundDatabaseUrl(url, { connectionLimit: 99, poolTimeout: 88 })).toBe(url);
  });

  it("appends only the missing param, leaving the present one intact", () => {
    const url = `${PG_URL}?connection_limit=3`;
    expect(boundDatabaseUrl(url, { connectionLimit: 99, poolTimeout: 15 })).toBe(
      `${url}&pool_timeout=15`,
    );
  });
});

describe("boundDatabaseUrl — fail-open + redaction", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
  });

  it("returns a malformed URL unchanged without throwing, and warns", () => {
    const malformed = `not-a-valid-url-${SECRET}`;
    let result: string | undefined;
    expect(() => {
      result = boundDatabaseUrl(malformed, { connectionLimit: 10 });
    }).not.toThrow();
    expect(result).toBe(malformed);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("returns a non-postgres (but valid) URL unchanged, and warns", () => {
    const httpUrl = `https://appuser:${SECRET}@db.example.com/postgres`;
    expect(boundDatabaseUrl(httpUrl, { connectionLimit: 10 })).toBe(httpUrl);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("NEVER includes URL content (or the password) in any warn message", () => {
    boundDatabaseUrl(`::::garbage::${SECRET}`, { connectionLimit: 10 });
    boundDatabaseUrl(`ftp://appuser:${SECRET}@host/db`, { poolTimeout: 5 });
    expect(warn).toHaveBeenCalled();
    for (const call of warn.mock.calls) {
      const message = String(call[0]);
      expect(message).not.toContain(SECRET);
      expect(message).not.toContain("db.example.com");
      expect(message).not.toContain("garbage");
      expect(message).not.toContain("host/db");
    }
  });
});

describe("parsePositiveIntEnv", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
  });

  it("returns undefined and does NOT warn when unset", () => {
    expect(parsePositiveIntEnv(undefined, "PRISMA_CONNECTION_LIMIT")).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it("returns undefined and does NOT warn for empty / whitespace-only", () => {
    expect(parsePositiveIntEnv("", "PRISMA_CONNECTION_LIMIT")).toBeUndefined();
    expect(parsePositiveIntEnv("   ", "PRISMA_CONNECTION_LIMIT")).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it("parses a bare positive integer", () => {
    expect(parsePositiveIntEnv("10", "PRISMA_CONNECTION_LIMIT")).toBe(10);
    expect(warn).not.toHaveBeenCalled();
  });

  it("trims surrounding whitespace before parsing", () => {
    expect(parsePositiveIntEnv("  10  ", "PRISMA_CONNECTION_LIMIT")).toBe(10);
    expect(warn).not.toHaveBeenCalled();
  });

  it('rejects "0" (not positive) and warns once', () => {
    expect(parsePositiveIntEnv("0", "PRISMA_CONNECTION_LIMIT")).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('rejects "-5" and warns once', () => {
    expect(parsePositiveIntEnv("-5", "PRISMA_POOL_TIMEOUT")).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('rejects "abc" and warns once', () => {
    expect(parsePositiveIntEnv("abc", "PRISMA_CONNECTION_LIMIT")).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('rejects a decimal "1.5" and warns once', () => {
    expect(parsePositiveIntEnv("1.5", "PRISMA_CONNECTION_LIMIT")).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("names the variable but NEVER prints its (invalid) value in the warning", () => {
    parsePositiveIntEnv("abc123xyz", "PRISMA_CONNECTION_LIMIT");
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain("PRISMA_CONNECTION_LIMIT");
    expect(message).not.toContain("abc123xyz");
  });
});

describe("boundedDatasourcesFromEnv — env glue / byte-identical rollout", () => {
  const OLD_ENV = process.env;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    process.env = { ...OLD_ENV };
    delete process.env.PRISMA_CONNECTION_LIMIT;
    delete process.env.PRISMA_POOL_TIMEOUT;
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    process.env = OLD_ENV;
    warn.mockRestore();
  });

  it("returns {} when DATABASE_URL is set but no knobs (byte-identical no-op)", () => {
    process.env.DATABASE_URL = PG_URL;
    expect(boundedDatasourcesFromEnv()).toEqual({});
  });

  it("returns {} when DATABASE_URL is absent", () => {
    delete process.env.DATABASE_URL;
    expect(boundedDatasourcesFromEnv()).toEqual({});
  });

  it("returns a bounded datasource url when PRISMA_CONNECTION_LIMIT is set", () => {
    process.env.DATABASE_URL = PG_URL;
    process.env.PRISMA_CONNECTION_LIMIT = "7";
    expect(boundedDatasourcesFromEnv()).toEqual({
      datasources: { db: { url: `${PG_URL}?connection_limit=7` } },
    });
  });

  it("applies both knobs when both are set", () => {
    process.env.DATABASE_URL = PG_URL;
    process.env.PRISMA_CONNECTION_LIMIT = "7";
    process.env.PRISMA_POOL_TIMEOUT = "20";
    expect(boundedDatasourcesFromEnv()).toEqual({
      datasources: { db: { url: `${PG_URL}?connection_limit=7&pool_timeout=20` } },
    });
  });

  it("returns {} (original wins) when the URL already carries the param", () => {
    process.env.DATABASE_URL = `${PG_URL}?connection_limit=3`;
    process.env.PRISMA_CONNECTION_LIMIT = "7";
    expect(boundedDatasourcesFromEnv()).toEqual({});
  });

  it("returns {} and warns when the knob is invalid (env unchanged, fail-open)", () => {
    process.env.DATABASE_URL = PG_URL;
    process.env.PRISMA_CONNECTION_LIMIT = "abc";
    expect(boundedDatasourcesFromEnv()).toEqual({});
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
