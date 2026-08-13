import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
// Both PURE leaves (no Prisma, no Next) — safe to import in a unit test the
// same way the page itself imports lib/editor/windows.ts.
import { formatCredits } from "@/lib/credits/cash-value";
import { priceCredits } from "@/lib/credits/rates";

/**
 * /editors — EVERY FIGURE ON THE PITCH PAGE IS THE CODE'S FIGURE.
 *
 * The page promises a pay rate, a credit value, a claim cap and what the
 * creator is charged. Two of those live in modules the page cannot import
 * (lib/editor/earnings.ts and lib/editor/capacity.ts both pull in Prisma), so
 * the page carries them as literals — and THIS test is what keeps those
 * literals from drifting when a constant changes: it re-derives each figure
 * from the same source of truth and fails if the page still shows the old one.
 * (The 24h/72h windows are imported live from lib/editor/windows.ts and need
 * no pinning here.)
 */

const ROOT = process.cwd();
const pageSource = readFileSync(
  join(ROOT, "app/editors/EditorsClient.tsx"),
  "utf8",
);

function pageConst(name: string): string {
  const m = pageSource.match(new RegExp(`const ${name} = "([^"]+)"`));
  if (!m) throw new Error(`app/editors/EditorsClient.tsx no longer declares ${name}`);
  return m[1];
}

function sourceInt(relPath: string, constName: string): number {
  const src = readFileSync(join(ROOT, relPath), "utf8");
  const m = src.match(new RegExp(`export const ${constName} = (\\d+)`));
  if (!m) throw new Error(`${relPath} no longer declares ${constName}`);
  return Number(m[1]);
}

describe("/editors landing — figures match the enforcing constants", () => {
  it("pay per edit matches EDITOR_PAY_RATE_CENTS_V3", () => {
    const rateCents = sourceInt(
      "lib/editor/earnings.ts",
      "EDITOR_PAY_RATE_CENTS_V3",
    );
    expect(pageConst("PAY_PER_EDIT_CREDITS")).toBe(formatCredits(rateCents));
  });

  it("credit value matches CREDIT_CENTS (1 credit = $1.00)", () => {
    const creditCents = sourceInt("lib/credits/cash-value.ts", "CREDIT_CENTS");
    expect(pageConst("CREDIT_VALUE_USD")).toBe(
      `$${(creditCents / 100).toFixed(2)}`,
    );
  });

  it("creator charge matches priceCredits(\"EDIT\")", () => {
    expect(pageConst("CREATOR_PAYS_CREDITS")).toBe(
      `${priceCredits("EDIT", 1)}.00`,
    );
  });

  it("Ripple's keep is the difference, never an independent number", () => {
    const rateCents = sourceInt(
      "lib/editor/earnings.ts",
      "EDITOR_PAY_RATE_CENTS_V3",
    );
    const chargedCents = priceCredits("EDIT", 1) * 100;
    expect(pageConst("RIPPLE_KEEPS_CREDITS")).toBe(
      formatCredits(chargedCents - rateCents),
    );
  });

  it("claim cap matches EDITOR_MAX_ACTIVE_CLAIMS", () => {
    const cap = sourceInt("lib/editor/capacity.ts", "EDITOR_MAX_ACTIVE_CLAIMS");
    const m = pageSource.match(/const MAX_ACTIVE_CLAIMS = (\d+)/);
    expect(m && Number(m[1])).toBe(cap);
  });
});
