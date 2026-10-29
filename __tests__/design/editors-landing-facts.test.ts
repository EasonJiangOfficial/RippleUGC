import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
// Both PURE leaves (no Prisma, no Next) — safe to import in a unit test the
// same way the page itself imports lib/editor/windows.ts.
import { formatCredits } from "@/lib/credits/cash-value";
// The page's copy lives in the catalogue now, so the copy assertions below
// read it from there. Pure data, no React and no Prisma.
import { en } from "@/lib/i18n/en";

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
      "lib/editor/pay-rate-constants.ts",
      "EDITOR_PAY_RATE_CENTS_V3",
    );
    expect(pageConst("PAY_PER_EDIT_CREDITS")).toBe(formatCredits(rateCents));
  });

  // 2026-10-23 ruling: editor pay is shown in dollars, and the credit-value,
  // creator-pays and Ripple-keeps rows are gone from the page. Pin that they
  // stay gone, and that the page shows pay in dollars.
  it("shows pay in dollars, with no credit-value / creator-pays / Ripple-keeps rows", () => {
    for (const gone of ["CREDIT_VALUE_USD", "CREATOR_PAYS_CREDITS", "RIPPLE_KEEPS_CREDITS"]) {
      expect(pageSource, gone).not.toContain(`const ${gone} =`);
    }
    expect(pageSource).toContain("const PAY_PER_EDIT_USD = `$${PAY_PER_EDIT_CREDITS}`;");
    expect(pageSource).not.toMatch(/ CR"/);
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
    /**
     * ⚠️ THE PARAGRAPH MOVED TO THE CATALOGUE, 2026-09-01 — SAME ASSERTIONS.
     * `/editors` is translated now (`lib/i18n/en/landing/editors.ts` plus hi,
     * tl, ur and id), so the sentence no longer exists as a string literal in
     * `EditorsClient.tsx` and a `pageSource` regex can no longer see it. It is
     * read from the ENGLISH catalogue instead, which is the same copy the page
     * renders and the source every translation is checked against.
     *
     * Nothing here was relaxed: every promise this test refused before, it
     * still refuses. The one change of SHAPE is the minimum, which used to be
     * pinned as the literal JSX `{WITHDRAWAL_MINIMUM_CREDITS}{" "}`. It is now
     * an interpolation token, and BOTH halves are checked — the catalogue must
     * carry `{minimum}` (never a hard-coded number a constant change would
     * silently orphan), and the page must be the thing that fills it from
     * `WITHDRAWAL_MINIMUM_CREDITS`.
     */
    const paragraph = en.landing["editors.rate.withdrawal"];
    expect(paragraph).toMatch(/want cash, you request a withdrawal\./);
    expect(paragraph).toMatch(/on file first\./);
    expect(paragraph).toMatch(/PayPal/);
    expect(paragraph).not.toMatch(/Wise/);
    // In-app (EditorEarningsView): requesting does not send money; paid by
    // hand; not instant. Recruiting must not promise auto-pay or an SLA.
    expect(paragraph).toMatch(/does not send\s+money/);
    expect(paragraph).toMatch(/by hand/);
    expect(paragraph).toMatch(/not instant/);
    expect(paragraph).toMatch(/No auto-pay, no SLA/);
    expect(paragraph).not.toMatch(/payouts go out/);
    // The floor is a TOKEN in the copy and the CONSTANT at the call site. The
    // value carries its own `$` (2026-10-23 ruling: editor pay in dollars).
    expect(paragraph).toContain("The minimum is {minimum}.");
    expect(paragraph).not.toMatch(/credits?/);
    expect(paragraph).not.toMatch(/\$\d/);
    expect(pageSource).toContain("minimum: WITHDRAWAL_MINIMUM_USD,");
    expect(pageSource).toContain("const WITHDRAWAL_MINIMUM_USD = `$${WITHDRAWAL_MINIMUM_CREDITS}`;");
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
