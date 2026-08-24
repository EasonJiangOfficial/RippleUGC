/**
 * A REAL READING MUST NEVER BE STORED AS A MISSING ONE.
 *
 * `PlatformPost.viewsSyncedAt` is the repo's agreed "a provider reading landed
 * on this row" watermark — the DB-side sweeps select on it, and the read-side
 * floor in lib/format-views.ts exists for the rows that lack it. So any write
 * that puts a fresh provider `viewCount` into the column MUST stamp
 * `viewsSyncedAt` in the SAME write. A write that does not leaves a row holding
 * a genuine measurement while every consumer reads it as never measured.
 *
 * WHY THIS GUARD EXISTS (measured read-only on production, 2026-08-24, while
 * working ticket 5d862648). 9124 PlatformPost rows carry a NULL stamp, and 6526
 * of them hold a POSITIVE viewCount — a real number reported as absent. The
 * bulk of that is history: `viewsSyncedAt` shipped on 2026-07-11 (a09444ef5,
 * PR #773) with no backfill. But three live view-refresh writers reproduced the
 * same shape in new code — `refreshTikTokViews`, `refreshInstagramViews` and
 * `refreshYouTubeViews` each wrote a fresh positive provider viewCount and
 * stamped nothing. They are cheap to get wrong (one field in an update payload)
 * and expensive to notice, so the rule is asserted on the source rather than
 * re-derived per call site.
 *
 * The check is deliberately source-level and narrow: within lib/sync/*.ts, any
 * `prisma.platformPost.update`/`updateMany` payload that assigns `viewCount:`
 * must also assign `viewsSyncedAt` inside the same object literal. Freeze-only
 * writes (`viewsFrozen: true` with no viewCount) are untouched — they carry no
 * reading, so they must NOT stamp.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const SYNC_DIR = join(process.cwd(), "lib", "sync");

/**
 * Extract every balanced `data: { ... }` object literal from a source file.
 * A brace counter is used rather than a regex — these payloads nest (spreads,
 * ternaries, nested objects) and a non-greedy regex stops at the first `}`.
 */
function dataPayloads(source: string): string[] {
  const out: string[] = [];
  const marker = /\bdata:\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = marker.exec(source)) !== null) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < source.length && depth > 0; i++) {
      if (source[i] === "{") depth++;
      else if (source[i] === "}") depth--;
    }
    out.push(source.slice(m.index, i));
  }
  return out;
}

describe("a fresh view reading must stamp viewsSyncedAt in the same write", () => {
  const files = readdirSync(SYNC_DIR).filter((f) => f.endsWith(".ts"));

  it("finds the sync sources to check (guard is not vacuous)", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    it(`lib/sync/${file} never writes viewCount without viewsSyncedAt`, () => {
      const source = readFileSync(join(SYNC_DIR, file), "utf8");
      const offenders = dataPayloads(source).filter(
        (p) => /\bviewCount:/.test(p) && !/\bviewsSyncedAt\b/.test(p),
      );
      expect(offenders).toEqual([]);
    });
  }
});
