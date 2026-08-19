/**
 * The E2E harness must never write to a remote database.
 *
 * `e2e/global-setup.ts` calls `prisma.user.upsert` and `prisma.campaign.create`,
 * and `envLocalPath()` resolves a worktree's `.env.local` to the MAIN checkout —
 * whose `DATABASE_URL` is the production Supabase pooler. Without this guard a
 * stray `npx playwright test` seeds rows into the live customer database.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  assertLocalDatabase,
  isLocalDatabase,
  databaseHost,
} from "@/e2e/assert-local-database";

const PROD_LIKE = "postgresql://u:p@aws-1-us-east-1.pooler.supabase.com:6543/postgres";
const LOCAL = "postgresql://postgres:pw@localhost:5434/ripple_main";

describe("E2E refuses a non-local database", () => {
  it("accepts localhost and the usual local aliases", () => {
    for (const host of ["localhost", "127.0.0.1", "0.0.0.0", "host.docker.internal"]) {
      expect(isLocalDatabase(`postgresql://u:p@${host}:5432/db`)).toBe(true);
    }
    expect(() => assertLocalDatabase(LOCAL)).not.toThrow();
  });

  it("REFUSES the production pooler", () => {
    expect(isLocalDatabase(PROD_LIKE)).toBe(false);
    expect(() => assertLocalDatabase(PROD_LIKE)).toThrow(/not a local database/i);
  });

  it("names the host it refused, so the failure is diagnosable", () => {
    expect(() => assertLocalDatabase(PROD_LIKE)).toThrow(/pooler\.supabase\.com/);
    expect(databaseHost(PROD_LIKE)).toBe("aws-1-us-east-1.pooler.supabase.com");
  });

  it("FAILS CLOSED on a missing or unparseable URL", () => {
    // "Could not tell" must never mean "proceed against production".
    for (const bad of [undefined, "", "not-a-url", "postgresql://"]) {
      expect(isLocalDatabase(bad as string | undefined)).toBe(false);
      expect(() => assertLocalDatabase(bad as string | undefined)).toThrow();
    }
  });

  it("global-setup calls the guard BEFORE constructing a Prisma client", () => {
    const src = readFileSync(
      path.join(process.cwd(), "e2e/global-setup.ts"),
      "utf8",
    );
    const guard = src.indexOf("assertLocalDatabase()");
    const client = src.indexOf("new PrismaClient");
    expect(guard).toBeGreaterThan(-1);
    expect(client).toBeGreaterThan(-1);
    // Order matters: a client built first can already have been used to write.
    expect(guard).toBeLessThan(client);
  });
});
