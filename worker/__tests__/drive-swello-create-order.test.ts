import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { hasExplicitSwelloIntent } from "@/lib/swello/instagram-settings";

// Execute the actual callback passed by the Drive worker to the shared charge
// seam. Importing worker/index would register real BullMQ workers.
function creationCallback(tx: unknown) {
  const source = ts.createSourceFile("worker.ts", readFileSync("worker/index.ts", "utf8"), ts.ScriptTarget.Latest, true);
  let callback: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "createScheduledPostRow" && node.arguments[0]?.getText(source).includes("DRIVE_WATCH_WORKER")) callback = node.arguments[1];
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(callback).toBeDefined();
  const js = ts.transpileModule(`const callback = ${callback!.getText(source)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function("tx", "folder", "video", "autoCaption", "scheduleTime", "status", "driveStampedPremiumRail", "INITIAL_TOP_SORT_ORDER", "fileIndex", "lockedTargetSeeds", "needsApproval", "hasExplicitSwelloIntent", "driveRequireApproval", `${js}; return callback();`)(tx, { userId: "u", campaignId: "c", swelloUseAccountDefaults: true, campaign: { defaultHashtags: [] } }, { id: "v" }, "caption", new Date(), "SCHEDULED", true, 1, 0, [{ connectedAccountId: "tt", status: "SCHEDULED", swelloUseAccountDefaults: true }], false, hasExplicitSwelloIntent, false);
}

it("Drive targets exist before the creation callback returns to billing/transport selection", async () => {
  const persisted: unknown[] = [];
  const tx = {
    scheduledPost: { create: vi.fn(async ({ data }) => {
      persisted.push(...(data.targets?.create ?? []));
      return { id: "post" };
    }) },
    postTarget: { createMany: vi.fn(async ({ data }) => { persisted.push(...data); return { count: data.length }; }) },
  };
  await creationCallback(tx);
  expect(persisted).toEqual([expect.objectContaining({ connectedAccountId: "tt", swelloUseAccountDefaults: true })]);
});
