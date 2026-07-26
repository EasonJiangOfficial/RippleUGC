/**
 * Source-tree invariant: the three (table, column) allowlists in the S3 → CDN
 * cutover must stay identical.
 *
 * ## The bug this exists to prevent, which already happened
 *
 * `scripts/rewrite-bare-s3-urls-to-cdn.ts` migrates rows listed in its
 * `TARGETS`. `scripts/lock-down-s3-public-read.ts` decides whether it is SAFE
 * to remove the bucket's public-read grant by counting bare rows in ITS
 * `TARGETS`. The lists were maintained by hand, in two files, with a
 * "keep these in sync" comment.
 *
 * On 2026-07-26 a schema-wide sweep (`scripts/audit-s3-url-shapes.ts`) found
 * `PublicCreator.profilePicUrl` holding 84 bare-bucket URLs and present in
 * NEITHER list. That combination is the dangerous one: the rewrite would never
 * touch those rows, and the lockdown precondition would count them as zero and
 * report the backlog clean — so the grant would have been removed and 84
 * creator avatars would have started 403ing, with both scripts reporting
 * success. A comment cannot enforce this. A test can.
 *
 * ## Why the lists are read as TEXT
 *
 * Both scripts execute `main()` at import time (they are executables, not
 * modules) and open a Prisma connection doing it. Importing them from a unit
 * test would fire a database call. Parsing the literal out of the source is
 * the honest way to assert on it without that side effect.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const SCRIPTS_DIR = path.resolve(__dirname, "..");

/**
 * Pull every `{ table: "X", column: "Y" }` pair out of a source file, in order.
 * Deliberately simple: these literals are hand-written in a fixed shape, and a
 * parser that silently matched nothing would make this test vacuous — the
 * "finds a plausible number" assertion below guards against exactly that.
 */
function extractTargets(file: string): string[] {
  const src = readFileSync(path.join(SCRIPTS_DIR, file), "utf8");
  const pairs: string[] = [];
  const re = /table:\s*"([A-Za-z0-9_]+)"\s*,\s*\n?\s*column:\s*"([A-Za-z0-9_]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) pairs.push(`${m[1]}.${m[2]}`);
  return pairs;
}

const FILES = {
  rewrite: "rewrite-bare-s3-urls-to-cdn.ts",
  lockdown: "lock-down-s3-public-read.ts",
  audit: "audit-s3-url-shapes.ts",
} as const;

describe("S3 → CDN (table, column) allowlists", () => {
  it("the extractor actually finds targets (guards against a vacuous test)", () => {
    for (const [name, file] of Object.entries(FILES)) {
      const found = extractTargets(file);
      expect(found.length, `${name} (${file}) parsed no targets`).toBeGreaterThanOrEqual(6);
    }
  });

  it("the rewrite script and the lockdown precondition cover the SAME columns", () => {
    const rewrite = new Set(extractTargets(FILES.rewrite));
    const lockdown = new Set(extractTargets(FILES.lockdown));

    const missingFromLockdown = [...rewrite].filter((t) => !lockdown.has(t)).sort();
    const missingFromRewrite = [...lockdown].filter((t) => !rewrite.has(t)).sort();

    // A column the rewrite migrates but the lockdown does not check is the
    // SAFE-ish direction (the grant stays until someone notices). A column the
    // lockdown checks but the rewrite cannot fix is a permanent block. Both are
    // bugs; assert on both with a message that says which happened.
    expect(
      missingFromLockdown,
      "columns the rewrite migrates but the lockdown precondition never counts",
    ).toEqual([]);
    expect(
      missingFromRewrite,
      "columns the lockdown blocks on but the rewrite cannot fix",
    ).toEqual([]);
  });

  it("the audit script's fast path lists the same columns as the rewrite", () => {
    const rewrite = new Set(extractTargets(FILES.rewrite));
    const audit = new Set(extractTargets(FILES.audit));
    expect([...audit].sort()).toEqual([...rewrite].sort());
  });

  it("includes PublicCreator.profilePicUrl — the column the sweep caught missing", () => {
    // Named explicitly so a future 'cleanup' that drops it fails loudly rather
    // than silently reopening the 84-row hole.
    for (const [name, file] of Object.entries(FILES)) {
      expect(extractTargets(file), `${name} dropped PublicCreator.profilePicUrl`).toContain(
        "PublicCreator.profilePicUrl",
      );
    }
  });

  it("lists no column twice", () => {
    for (const [name, file] of Object.entries(FILES)) {
      const found = extractTargets(file);
      expect(new Set(found).size, `${name} has a duplicate target`).toBe(found.length);
    }
  });
});
