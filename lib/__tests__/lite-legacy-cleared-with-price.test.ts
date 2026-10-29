/**
 * billing-F1: every write that nulls `User.stripePriceId` also clears
 * `User.liteLegacyLimits`. The old Lite limits go with the old Lite price
 * (owner, 2026-10-23, "1. A"). An admin Set FREE nulled the price and the
 * subscription id but kept the flag, and the later `subscription.deleted`
 * webhook matched 0 rows, so a later $29 Lite purchase kept 3 deals / 40 posts.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const REPO = path.resolve(__dirname, "..", "..");

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
}

function sourceFiles(): string[] {
  return ["app", "lib", "worker"].flatMap((dir) =>
    (readdirSync(path.join(REPO, dir), { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !/__tests__|\.test\./.test(f))
      .map((f) => path.join(dir, f)),
  );
}

const NULL_PRICE = /stripePriceId\s*[:=]\s*null/g;
const CLEAR_FLAG = /liteLegacyLimits\s*[:=]\s*false/g;

describe("a nulled Stripe price clears the legacy Lite flag", () => {
  const writers = sourceFiles().filter((rel) =>
    new RegExp(NULL_PRICE.source).test(stripComments(readFileSync(path.join(REPO, rel), "utf8"))),
  );

  it("finds the known writers (not vacuous)", () => {
    expect(writers).toEqual(
      expect.arrayContaining([
        "app/api/admin/route.ts",
        "app/api/pricing/decision/free/route.ts",
        "app/api/stripe/webhook/route.ts",
        "lib/plan.ts",
      ]),
    );
  });

  it.each(writers.map((w) => [w]))("%s clears liteLegacyLimits wherever it nulls stripePriceId", (rel) => {
    const src = stripComments(readFileSync(path.join(REPO, rel), "utf8"));
    const nulls = src.match(NULL_PRICE)?.length ?? 0;
    const clears = src.match(CLEAR_FLAG)?.length ?? 0;
    expect(clears, `${rel}: ${nulls} stripePriceId null write(s), ${clears} liteLegacyLimits false`).toBeGreaterThanOrEqual(nulls);
  });
});
