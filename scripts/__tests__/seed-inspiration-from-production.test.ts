/**
 * The loopback rail on scripts/seed-inspiration-from-production.mts.
 *
 * The script reads PRODUCTION and writes a LOCAL database. The single thing
 * that stops those two ever being swapped is `assertLocalSeedTarget`, and it
 * has to refuse BEFORE a connection is opened — which is exactly why it is a
 * pure function taking two strings rather than a check inside the write path.
 * Importing this module must therefore also connect to nothing: the script's
 * `main()` is guarded on `process.argv[1]`, and these tests would hang or fail
 * if that guard ever regressed.
 */
import { describe, it, expect } from "vitest";

import { assertLocalSeedTarget } from "@/scripts/seed-inspiration-from-production.mjs";

// Production-SHAPED, never a real credential.
const PROD = "postgresql://u:p@aws-1-us-east-1.pooler.supabase.com:6543/postgres?pgbouncer=true";
const LOCAL = "postgresql://postgres:postgres@localhost:5433/ripplev2";

describe("assertLocalSeedTarget", () => {
  it("accepts a loopback target against a remote source", () => {
    expect(assertLocalSeedTarget(LOCAL, PROD)).toEqual({
      host: "localhost",
      database: "ripplev2",
    });
  });

  it.each(["127.0.0.1", "::1", "0.0.0.0"])("accepts loopback host %s", (host) => {
    const url = `postgresql://postgres:postgres@${host === "::1" ? "[::1]" : host}:5433/ripplev2`;
    expect(assertLocalSeedTarget(url, PROD).host).toBe(host);
  });

  it("REFUSES a production-shaped target", () => {
    expect(() => assertLocalSeedTarget(PROD, PROD)).toThrow(/non-loopback DB host/);
  });

  it("refuses any other remote host", () => {
    expect(() =>
      assertLocalSeedTarget("postgresql://u:p@db.internal.example.com:5432/ripple", PROD),
    ).toThrow(/non-loopback DB host/);
  });

  it("refuses when target and source are the same host", () => {
    expect(() => assertLocalSeedTarget(LOCAL, "postgresql://u:p@localhost:5432/other")).toThrow(
      /same host/,
    );
  });

  it("refuses an unparsable url", () => {
    expect(() => assertLocalSeedTarget("not-a-url", PROD)).toThrow(/not a valid URL/);
    expect(() => assertLocalSeedTarget(LOCAL, "not-a-url")).toThrow(/not a valid URL/);
  });

  it("never echoes the url it refused", () => {
    try {
      assertLocalSeedTarget(PROD, PROD);
      throw new Error("expected a refusal");
    } catch (err) {
      expect(String(err)).not.toContain("u:p@");
      expect(String(err)).not.toContain("pgbouncer");
    }
  });
});
