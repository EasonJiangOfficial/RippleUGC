// SPEC CHANGE (owner 2026-10-21, verbatim): "turn off boosted posting across
// the board for everyone, swello is disconinuiign services". Swello receipt
// reconciliation and the Swello account import are no longer mounted.
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const source = readFileSync(path.resolve(__dirname, "../index.ts"), "utf8");

it("receipt reconciliation and the account import are unregistered", () => {
  expect(source).not.toContain("runSwelloReceiptReconciliation");
  expect(source).not.toContain("runSwelloAccountSync");
  expect(source).not.toMatch(/name: "swello-receipt-reconciliation"/);
  expect(source).not.toMatch(/name: "swello-account-sync"/);
});
