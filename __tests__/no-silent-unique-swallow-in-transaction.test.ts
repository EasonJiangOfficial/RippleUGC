/**
 * ⛔ NEVER SWALLOW A UNIQUE VIOLATION AND KEEP USING THE TRANSACTION.
 *
 * ═══ THE BUG THIS CLASS PRODUCED (2026-08-27) ══════════════════════════════
 * `recordEditorEarningInTx` did:
 *
 *     try { await tx.editorEarning.create(...) }
 *     catch (err) { if (isUniqueViolation(err)) return { created: false } }
 *
 * In JavaScript that reads as a harmless idempotent no-op. In Postgres a
 * statement that raises inside a transaction ABORTS THE WHOLE TRANSACTION
 * (SQLSTATE 25P02), and catching the error in JS does not un-abort it.
 *
 * The killer detail is what happens NEXT. Postgres answers COMMIT on an
 * aborted transaction with ROLLBACK — and does NOT raise. So the catch
 * returned, `deliverEditRequest` finished, the COMMIT threw the status flip
 * away, and NOTHING ANYWHERE REPORTED A FAILURE. Every marketplace delivery
 * rolled itself back for weeks. The editor uploaded 238 MB, the creator was
 * notified "Your edited video is ready" (best-effort, sent outside the
 * transaction, so it survived), and the job stayed CLAIMED.
 *
 * ═══ WHAT SEPARATES THE DANGEROUS SHAPE FROM THE SAFE ONE ══════════════════
 * A catch that goes on to TOUCH THE DATABASE fails loudly: its own query hits
 * 25P02 and throws, so the request errors and the transaction rolls back. Ugly,
 * but visible and safe.
 *
 * A catch that RETURNS WITHOUT TOUCHING THE DATABASE is the silent one. There
 * is nothing left to raise, so the loss is invisible until someone notices the
 * row never changed.
 *
 * So this test does not ban the catch. It bans the SILENT variant: a
 * unique-violation catch, inside a transaction callback, that returns without
 * a further `tx.` call. The audited-safe sites (catch OUTSIDE the transaction,
 * or a catch that re-reads through `tx`) keep passing untouched.
 *
 * ═══ WHY A SOURCE TEST AND NOT A RUNTIME ONE ═══════════════════════════════
 * Every unit test in this repo mocks `@/lib/prisma`, and a mock has no
 * transaction and no abort semantics — a rejecting mocked `create()` lets the
 * caught path return and every later write "succeed". That is precisely why the
 * defect survived ~38,000 passing tests. The runtime proof lives in
 * `integration/editor-earning-duplicate-does-not-poison-tx.integration.test.ts`
 * against real Postgres; this file stops a NEW one being written.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const SEARCH_DIRS = ["lib", "app", "worker"] as const;
const SKIP_DIRS = new Set(["node_modules", ".next", "__tests__", "integration"]);

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else if (name.endsWith(".ts") && !name.endsWith(".d.ts")) out.push(abs);
  }
  return out;
}

/**
 * A `try { … } catch (e) { … }` pair. Deliberately a regex rather than a real
 * parser: this guards a SHAPE, and a shape written unusually enough to dodge
 * the regex is also unusual enough to get read by a human.
 */
const TRY_CATCH =
  /try\s*\{([\s\S]{0,2500}?)\}\s*catch\s*\(\s*\w+[^)]*\)\s*\{([\s\S]{0,900}?)\n\s*\}/g;

/** A write issued through a TRANSACTION handle — the abort-prone case. */
const TX_WRITE = /\btx\.\w+\.(create|createMany|update|updateMany|upsert)\b/;
/**
 * The try OPENS the transaction rather than sitting inside one. Then the catch
 * runs AFTER `$transaction` has already rejected and rolled back, so there is
 * no poisoned handle to keep using and no silent loss — that is the CORRECT
 * pattern (lib/team/provision.ts, app/api/posts/draft/route.ts,
 * app/api/admin/invoices/route.ts and two more all use it). Excluded, or the
 * guard flags the very shape people should be copying.
 */
const TRY_OPENS_TX = /\$transaction\s*\(/;
/** The catch inspects a unique/duplicate-key failure. */
const UNIQUE_CHECK = /P2002|isUniqueViolation|isUniqueConstraintError|unique/i;
/** The catch goes back to the database — so it will fail loudly on 25P02. */
const CATCH_TOUCHES_DB = /\btx\.\w+\.\w+|\bprisma\.\w+\.\w+|\$queryRaw|\$executeRaw/;

interface Finding {
  readonly file: string;
  readonly line: number;
}

function findSilentSwallows(): Finding[] {
  const found: Finding[] = [];
  for (const dir of SEARCH_DIRS) {
    for (const abs of walk(join(ROOT, dir))) {
      const src = readFileSync(abs, "utf8");
      for (const m of src.matchAll(TRY_CATCH)) {
        const [, tryBody, catchBody] = m;
        if (!TX_WRITE.test(tryBody)) continue;
        // Catch is outside the transaction — safe, and the pattern to copy.
        if (TRY_OPENS_TX.test(tryBody)) continue;
        if (!UNIQUE_CHECK.test(catchBody)) continue;
        // Re-throwing is always safe — the transaction is discarded.
        if (/\bthrow\b/.test(catchBody) && !/\breturn\b/.test(catchBody)) continue;
        // Touching the DB again is LOUD: that query raises 25P02.
        if (CATCH_TOUCHES_DB.test(catchBody)) continue;
        found.push({
          file: abs.slice(ROOT.length + 1),
          line: src.slice(0, m.index ?? 0).split("\n").length,
        });
      }
    }
  }
  return found;
}

describe("a swallowed unique violation never leaves a transaction silently dead", () => {
  it("no catch returns from a poisoned transaction without touching the database", () => {
    const found = findSilentSwallows();
    expect(
      found.map((f) => `${f.file}:${f.line}`),
      "A unique-violation catch around a `tx.*` write that RETURNS without another " +
        "database call. On Postgres the transaction is already aborted (25P02) and " +
        "COMMIT will silently become ROLLBACK, so everything this transaction did is " +
        "discarded with no error anywhere. This is the exact shape that broke every " +
        "editor delivery.\n\n" +
        "Use `createMany({ data: [...], skipDuplicates: true })` instead — it emits " +
        "ON CONFLICT DO NOTHING, so Postgres absorbs the duplicate inside the " +
        "statement and nothing ever raises. See lib/editor/earnings.ts " +
        "`recordEditorEarningInTx` for the worked example.",
    ).toEqual([]);
  });

  it("the detector actually detects — it is not vacuously green", () => {
    // Guards the guard. If the regexes stop matching anything (a refactor, a
    // formatting change), the test above passes for the wrong reason and the
    // protection is gone with no signal. So assert the detector fires on the
    // exact source shape it exists to catch.
    const sample = `
      async function record(tx) {
        try {
          const row = await tx.editorEarning.create({ data: {} });
          return { created: true, id: row.id };
        } catch (err) {
          if (isUniqueViolation(err)) {
            return { created: false, id: null };
          }
          throw err;
        }
      }
    `;
    const matches = [...sample.matchAll(TRY_CATCH)];
    expect(matches.length).toBeGreaterThan(0);
    const [, tryBody, catchBody] = matches[0];
    expect(TX_WRITE.test(tryBody)).toBe(true);
    expect(TRY_OPENS_TX.test(tryBody)).toBe(false);
    expect(UNIQUE_CHECK.test(catchBody)).toBe(true);
    expect(CATCH_TOUCHES_DB.test(catchBody)).toBe(false);
  });

  it("a catch OUTSIDE the transaction is not flagged — it is the correct pattern", () => {
    // The shape used by lib/team/provision.ts and four others: the try OPENS
    // the transaction, so by the time the catch runs Postgres has already
    // rolled it back and there is nothing silent about it.
    const outside = `
      try {
        member = await prisma.$transaction(async (tx) => {
          const created = await tx.user.create({ data: {} });
          return created;
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          return { ok: false, reason: "email_taken" };
        }
        throw err;
      }
    `;
    const [, tryBody] = [...outside.matchAll(TRY_CATCH)][0];
    expect(TX_WRITE.test(tryBody)).toBe(true);
    expect(TRY_OPENS_TX.test(tryBody)).toBe(true);
  });

  it("a catch that RE-READS through tx is not flagged — it fails loudly, not silently", () => {
    const safe = `
      try {
        return await tx.escrowAccount.create({ data: {} });
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          const raced = await tx.escrowAccount.findUnique({ where: { brandId } });
          if (raced) return raced;
        }
        throw err;
      }
    `;
    const [, , catchBody] = [...safe.matchAll(TRY_CATCH)][0];
    expect(CATCH_TOUCHES_DB.test(catchBody)).toBe(true);
  });
});
