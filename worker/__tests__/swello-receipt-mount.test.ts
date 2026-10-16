import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const source = readFileSync(path.resolve(__dirname, "../index.ts"), "utf8");

it("B4: receipt reconciliation has its own housekeeping cron, independent of the creators import", () => {
  expect(source).toContain('import { runSwelloReceiptReconciliation } from "@/lib/swello/receipt-reconciliation";');
  expect(source).toMatch(/if \(roles\.has\("housekeeping"\)\) cron\.schedule\("\*\/5 \* \* \* \*", \(\) => \{\s*(\/\/[^\n]*\n\s*)*void safeWithCronLock\("swello-receipt-reconciliation", 5 \* 60 \* 1000, \(\) => runSwelloReceiptReconciliation\(\)\);\s*\}, \{ name: "swello-receipt-reconciliation" \}\);/);
  expect(source.match(/name: "swello-receipt-reconciliation"/g)).toHaveLength(1);
  // The account-sync tick no longer carries receipts: its body never names them.
  const accountSync = source.slice(source.indexOf('safeWithCronLock("swello-account-sync"'), source.indexOf('{ name: "swello-account-sync" }'));
  expect(accountSync).not.toMatch(/Receipt|reconcile/i);
});
