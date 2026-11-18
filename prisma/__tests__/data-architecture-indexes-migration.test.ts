/**
 * The 2026-11-16 audit indexes exist in THREE places that must agree:
 * `schema.prisma` (so `prisma migrate diff` sees no drift), the migration (what
 * a fresh database runs), and the manual CONCURRENTLY twin (what production runs
 * before the merge, so the migration finds every index and does nothing). A name
 * or a column that differs between them builds a second index, or none.
 *
 * Static parse, no database. The measured effect of each index is in
 * docs/perf/DATA-ARCHITECTURE-AUDIT-2026-11-16.md and is reproduced by
 * scripts/perf/data-architecture-bench.ts.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const PRISMA_DIR = path.resolve(__dirname, "..");
const NAME = "20261116120000_data_architecture_indexes";
const strip = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
const migration = strip(readFileSync(path.join(PRISMA_DIR, "migrations", NAME, "migration.sql"), "utf8"));
const manual = strip(readFileSync(path.join(PRISMA_DIR, "manual", `${NAME}.sql`), "utf8"));
const schema = readFileSync(path.join(PRISMA_DIR, "schema.prisma"), "utf8");

/** name, table, SQL column list, and the `@@index` line the schema must carry. */
//
// THE ORDER IS THE LOCK SCHEDULE. `prisma migrate deploy` sends migration.sql as
// one multi-statement query, so Postgres runs it as one transaction and every
// SHARE lock is held until COMMIT: a table locked first waits for every build
// after it. Largest worker-only tables first, the publish tables last, so
// ScheduledPost and PostTarget are write-locked for their own milliseconds, not
// for the ~7.6 s cold PublicCreatorVideo + TrendVideo builds (production
// scan-and-sort proxy, 2026-11-18). It also takes TrendVideo before
// TrendVideoMetric and ScheduledPost before PostTarget, the order the app's
// nested creates write in, so those pairs cannot form a lock cycle.
const INDEXES = [
  ["PublicCreatorVideo_createdAt_id_idx", "PublicCreatorVideo", `"createdAt" DESC, "id" DESC`, "@@index([createdAt(sort: Desc), id(sort: Desc)])"],
  ["TrendVideo_createdAt_id_idx", "TrendVideo", `"createdAt" DESC, "id" DESC`, "@@index([createdAt(sort: Desc), id(sort: Desc)])"],
  ["TrendVideoMetric_capturedAt_idx", "TrendVideoMetric", `"capturedAt"`, "@@index([capturedAt])"],
  ["Notification_type_idx", "Notification", `"type"`, "@@index([type])"],
  ["UnifiedVideo_videoId_idx", "UnifiedVideo", `"videoId"`, "@@index([videoId])"],
  ["ScheduledPost_status_videoId_idx", "ScheduledPost", `"status", "videoId"`, "@@index([status, videoId])"],
  ["PostTarget_status_idx", "PostTarget", `"status"`, "@@index([status])"],
] as const;

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

function modelBlock(model: string): string {
  const start = schema.indexOf(`\nmodel ${model} {\n`);
  expect(start, `model ${model} not found`).toBeGreaterThan(-1);
  return schema.slice(start, schema.indexOf("\n}\n", start) + 1);
}

describe(NAME, () => {
  it("the migration is exactly the seven additive indexes, each IF NOT EXISTS", () => {
    const statements = squash(migration).split(";").map((s) => s.trim()).filter(Boolean);
    expect(statements).toEqual(
      INDEXES.map(([name, table, cols]) => `CREATE INDEX IF NOT EXISTS "${name}" ON "${table}"(${cols})`),
    );
  });

  it("locks the publish tables last, after the big worker-only builds", () => {
    const tables = INDEXES.map(([, table]) => table);
    expect(tables.slice(0, 2)).toEqual(["PublicCreatorVideo", "TrendVideo"]);
    expect(tables.slice(-2)).toEqual(["ScheduledPost", "PostTarget"]);
    expect(tables.indexOf("TrendVideo")).toBeLessThan(tables.indexOf("TrendVideoMetric"));
  });

  it("the manual twin builds the same seven indexes CONCURRENTLY, same names and columns", () => {
    const built = [...squash(manual).matchAll(/CREATE INDEX CONCURRENTLY IF NOT EXISTS "([^"]+)" ON "([^"]+)" \(([^)]+)\)/g)]
      .map((m) => [m[1], m[2], m[3]]);
    expect(built).toEqual(INDEXES.map(([name, table, cols]) => [name, table, cols]));
    // It must stop loudly on a missing or INVALID index, and name every one.
    expect(manual).toMatch(/RAISE\s+EXCEPTION/i);
    const guard = manual.slice(manual.indexOf("$guard$"));
    for (const [name] of INDEXES) expect(guard, `guard does not check ${name}`).toContain(`'${name}'`);
  });

  it("schema.prisma declares each index on its model, so migrate diff sees no drift", () => {
    for (const [name, model, , line] of INDEXES) {
      expect(modelBlock(model), `${name}: ${model} lacks ${line}`).toContain(`  ${line}\n`);
    }
  });
});
