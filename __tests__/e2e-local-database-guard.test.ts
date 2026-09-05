/**
 * The E2E harness must never write to a remote database.
 *
 * `e2e/global-setup.ts` calls `prisma.user.upsert` and `prisma.campaign.create`,
 * and `envLocalPath()` resolves a worktree's `.env.local` to the MAIN checkout —
 * whose `DATABASE_URL` is the production Supabase pooler. Without this guard a
 * stray `npx playwright test` seeds rows into the live customer database.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  assertLocalDatabase,
  isLocalDatabase,
  databaseHost,
} from "@/e2e/assert-local-database";

const PROD_LIKE = "postgresql://u:p@aws-1-us-east-1.pooler.supabase.com:6543/postgres";
const LOCAL = "postgresql://postgres:pw@localhost:5434/ripple_main";

/**
 * A checkout that is NOT a QA worktree. The `_qa` NAME rule is conditional on
 * the sealed QA environment, and after the round-2 review that condition is the
 * TREE (a `.env.qa` at the repo root), not only `QA_GUARD`/`QA_LANE` — because
 * the hazard those rules exist for is the shell that forgot to export them. So
 * "outside QA" is now a directory, and every non-QA case below states it
 * explicitly instead of relying on an unset variable.
 */
const NON_QA_CHECKOUT = tmpdir();

describe("E2E refuses a non-local database", () => {
  // Also unset the markers: a case must not see a QA_GUARD leaking in from the
  // shell that started vitest — `. scripts/qa/infra/env.sh` exports it.
  // DATABASE_URL is unset for the same reason: "FAILS CLOSED on a missing URL"
  // below passes `undefined`, which falls through to the DEFAULT parameter
  // `process.env.DATABASE_URL` — and the one door into vitest here
  // (`scripts/qa/infra/qa.sh vitest`) exports a real lane URL, so the case was
  // silently asserting the opposite of its name.
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ["QA_GUARD", "QA_LANE", "DATABASE_URL"]) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("accepts localhost and the usual local aliases", () => {
    for (const host of ["localhost", "127.0.0.1", "0.0.0.0", "host.docker.internal"]) {
      expect(isLocalDatabase(`postgresql://u:p@${host}:5432/db`, {}, NON_QA_CHECKOUT)).toBe(true);
    }
    expect(() => assertLocalDatabase(LOCAL, {}, NON_QA_CHECKOUT)).not.toThrow();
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

/**
 * ⛔ The gap the Gate-0 review found: loopback is not enough inside QA.
 *
 * The owner's `ripplev2` lives on the SAME loopback host and port as every QA
 * database, so the host check alone said `true` to it and `assertLocalDatabase`
 * passed — while `e2e/global-setup.ts` upserts a PRO user and creates a
 * campaign. The rule is conditional so the file stays inert everywhere else.
 */
describe("inside the sealed QA environment, the database NAME is checked too", () => {
  const OWNERS = "postgresql://postgres:pw@localhost:5433/ripplev2";
  const LANE = "postgresql://ripple_qa:pw@localhost:5433/ripplev2_qa_boosted";

  for (const marker of ["QA_GUARD", "QA_LANE"] as const) {
    it(`REFUSES the owner's loopback database when ${marker} is set`, () => {
      const env = { [marker]: "1" };
      expect(isLocalDatabase(OWNERS, env)).toBe(false);
      expect(() => assertLocalDatabase(OWNERS, env)).toThrow(/not a QA database/i);
      expect(() => assertLocalDatabase(OWNERS, env)).toThrow(/ripplev2/);
    });
  }

  it("still accepts a lane database", () => {
    const env = { QA_GUARD: "1" };
    expect(isLocalDatabase(LANE, env)).toBe(true);
    expect(() => assertLocalDatabase(LANE, env)).not.toThrow();
  });

  it("is INERT outside QA — the owner's own local runs are unchanged", () => {
    // "Outside QA" is a CHECKOUT WITH NO .env.qa, not merely a shell with
    // QA_GUARD unset. That distinction is the round-2 correction: the old
    // version of this test passed while the rail was switched off in the QA
    // worktree itself, which was the only place it mattered.
    expect(isLocalDatabase(OWNERS, {}, NON_QA_CHECKOUT)).toBe(true);
    expect(() => assertLocalDatabase(OWNERS, {}, NON_QA_CHECKOUT)).not.toThrow();
  });

  it("is ARMED in the QA worktree even with QA_GUARD and QA_LANE unset", () => {
    // The hunter's shell: a lane DATABASE_URL exported, `. env.sh` forgotten.
    expect(isLocalDatabase(OWNERS, {})).toBe(false);
    expect(() => assertLocalDatabase(OWNERS, {})).toThrow(/not a QA database/i);
  });

  it("still refuses a remote host even with a _qa name", () => {
    const env = { QA_GUARD: "1" };
    const remote = "postgresql://u:p@db.example.com:5432/ripplev2_qa";
    expect(isLocalDatabase(remote, env)).toBe(false);
    expect(() => assertLocalDatabase(remote, env)).toThrow(/not a local database/i);
  });
});
