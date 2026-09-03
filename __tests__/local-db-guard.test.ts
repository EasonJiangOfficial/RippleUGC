/**
 * The loopback rail that stands between `scripts/seed-analytics-max-local.mts`
 * and production. `.env.local` in this repo holds a REAL production
 * DATABASE_URL, so "the seed picked up the ambient value" is one shell away at
 * all times — these cases are the tripwire, not a formality.
 */
import { describe, it, expect } from "vitest";
import { assertLoopbackDatabaseUrl } from "@/lib/local-db-guard";

const LOCAL = "postgresql://u:p@localhost:5433/ripplev2?schema=public";

describe("assertLoopbackDatabaseUrl", () => {
  it("accepts the local development database and returns a credential-free label", () => {
    expect(assertLoopbackDatabaseUrl(LOCAL)).toBe("localhost:5433/ripplev2");
  });

  it.each([
    "postgresql://u:p@127.0.0.1:5433/ripplev2",
    "postgresql://u:p@0.0.0.0:5432/ripplev2",
    "postgresql://u:p@[::1]:5432/ripplev2",
  ])("accepts loopback host %s", (url) => {
    expect(() => assertLoopbackDatabaseUrl(url)).not.toThrow();
  });

  it("never leaks the password in the returned label", () => {
    expect(assertLoopbackDatabaseUrl(LOCAL)).not.toContain("p@");
  });

  it.each([
    // The shape of the production URL this repo's root .env.local really holds.
    "postgresql://u:p@aws-1-us-east-1.pooler.supabase.com:6543/postgres",
    "postgresql://u:p@db.example.supabase.co:5432/postgres",
    "postgresql://u:p@10.0.0.5:5432/ripplev2",
    // Docker service names ARE accepted by integration/db.ts; here they are
    // NOT — a seed runs on a developer box where those resolve anywhere.
    "postgresql://u:p@postgres:5432/ripplev2",
    "postgresql://u:p@db:5432/ripplev2",
    // A hostname that merely CONTAINS "localhost" is a different machine.
    "postgresql://u:p@localhost.evil.example.com:5432/ripplev2",
  ])("refuses non-loopback host %s", (url) => {
    expect(() => assertLoopbackDatabaseUrl(url)).toThrow(/not loopback/);
  });

  it.each([undefined, "", "   ", "not-a-url"])(
    "refuses the unusable value %p rather than defaulting to something",
    (url) => {
      expect(() => assertLoopbackDatabaseUrl(url)).toThrow(/REFUSING/);
    },
  );
});
