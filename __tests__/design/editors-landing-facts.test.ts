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

/**
 * /editors — THE PAGE MAY NOT NAME A WITHDRAWAL RAIL AN EDITOR CANNOT ACTUALLY
 * CONFIGURE. (Codex stop-gate finding: the page promised "PayPal or Wise";
 * lib/editor/payout-account.ts — the one writer of an editor's stored payout
 * destination, app/api/editor/payout-account/route.ts's only backing module —
 * supports PayPal ONLY. There is no editor-facing way to register a Wise
 * account, independent of whether EDITOR_PAYOUT_ENABLED is ever turned on.
 * lib/editor/payout.ts's WISE rail exists purely for the flag-gated ADMIN
 * manual-payout screen, which no editor ever touches.)
 *
 * This re-derives "what can an editor actually configure" from
 * payout-account.ts's exports and fails the page copy the moment it claims a
 * rail that module does not support — the same shape as the figures above,
 * applied to a promise instead of a number.
 */
describe("/editors landing — advertised withdrawal rail matches what editors can configure", () => {
  const payoutAccountSource = readFileSync(
    join(ROOT, "lib/editor/payout-account.ts"),
    "utf8",
  );

  it("payout-account.ts supports PayPal and has no Wise-shaped setter today", () => {
    expect(payoutAccountSource).toMatch(
      /export\s+(?:async\s+)?function\s+setEditorPayPalEmail/,
    );
    // If a Wise setter is ever added here, THIS assertion goes red first —
    // update it, the page copy, and the next test together.
    expect(payoutAccountSource).not.toMatch(
      /export\s+(?:async\s+)?function\s+\w*[Ww]ise\w*/,
    );
  });

  it("withdrawal minimum matches EDITOR_WITHDRAWAL_MINIMUM_CREDITS", () => {
    const floor = sourceInt(
      "lib/editor/withdrawal.ts",
      "EDITOR_WITHDRAWAL_MINIMUM_CREDITS",
    );
    expect(pageConst("WITHDRAWAL_MINIMUM_CREDITS")).toBe(String(floor));
  });

  it("the pitch page's withdrawal copy matches in-app earnings, not auto-pay", () => {
    // Scoped to the visible marketing paragraph, not the file-header comment
    // block, which legitimately discusses lib/editor/payout.ts's admin-only
    // WISE rail as an implementation note rather than a promise to editors.
    const paragraph = pageSource.match(
      /want cash, you request a withdrawal\.[^`]*?on file first\./,
    );
    expect(paragraph).not.toBeNull();
    expect(paragraph![0]).toMatch(/PayPal/);
    expect(paragraph![0]).not.toMatch(/Wise/);
    // In-app (EditorEarningsView): requesting does not send money; paid by
    // hand; not instant. Recruiting must not promise auto-pay or an SLA.
    expect(paragraph![0]).toMatch(/does not send\s+money/);
    expect(paragraph![0]).toMatch(/by hand/);
    expect(paragraph![0]).toMatch(/not instant/);
    expect(paragraph![0]).toMatch(/No auto-pay, no SLA/);
    expect(paragraph![0]).not.toMatch(/payouts go out/);
    expect(paragraph![0]).toContain(
      `{WITHDRAWAL_MINIMUM_CREDITS}{" "}`,
    );
  });

  it("the accrual kill flag stays off — recruiting copy must not enable payouts", () => {
    const earnings = readFileSync(join(ROOT, "lib/editor/earnings.ts"), "utf8");
    expect(earnings).toMatch(
      /export const EDITOR_PAYOUTS_ENABLED = false as const/,
    );
  });

  it("the pitch page's <head> metadata description names PayPal only, never Wise", () => {
    const metaSource = readFileSync(join(ROOT, "app/editors/page.tsx"), "utf8");
    expect(metaSource).toMatch(/withdraw by PayPal/);
    expect(metaSource).not.toMatch(/Wise/);
  });
});
