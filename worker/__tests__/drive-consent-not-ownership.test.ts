/**
 * worker/__tests__/drive-consent-not-ownership.test.ts
 *
 * ═══ THE TWO DRIVE-IMPORT SITES THAT MINTED OWNERSHIP BY HAND ═════════════
 * Both Drive ingest paths used to write `publishTransport: "SWELLO_PENDING"`
 * INLINE, from `folder.swelloUseAccountDefaults` alone — the new-row create
 * (in its `scheduledPost.create` data) and the planner slot-fill (a follow-up
 * `scheduledPost.update`). Neither asked whether Swello could send anything, so
 * with `SWELLO_SCHEDULE_DISPATCH_ENABLED` off every Drive import from a
 * consenting folder was born owned by a service that would answer DISABLED, and
 * refused by both legacy rails for the rest of its life.
 *
 * Ownership is granted in ONE place — `selectSwelloTransportInTx`, which
 * `createScheduledPostRow` runs immediately after the charge and
 * `enqueueScheduledPublish` runs before any legacy handoff. The worker's job is
 * to persist the creator's SETTINGS (the consent flag on each target) and
 * nothing else.
 *
 * ⚠️ `worker/index.ts` IS NEVER IMPORTED HERE — importing it registers real
 * BullMQ workers. The creation callback is lifted out of the source with the
 * TypeScript AST and executed against a fake `tx`, the same technique
 * `./drive-swello-create-order.test.ts` uses.
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

const SOURCE = readFileSync("worker/index.ts", "utf8");
const source = ts.createSourceFile("worker.ts", SOURCE, ts.ScriptTarget.Latest, true);

/** The thunk the Drive new-row ingest hands to `createScheduledPostRow`. */
function creationCallback(tx: unknown, folder: Record<string, unknown>) {
  let callback: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "createScheduledPostRow" && node.arguments[0]?.getText(source).includes("DRIVE_WATCH_WORKER")) callback = node.arguments[1];
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(callback).toBeDefined();
  const js = ts.transpileModule(`const callback = ${callback!.getText(source)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function("tx", "folder", "video", "autoCaption", "scheduleTime", "status", "driveStampedPremiumRail", "INITIAL_TOP_SORT_ORDER", "fileIndex", "lockedTargetSeeds", "needsApproval", `${js}; return callback();`)(
    tx, folder, { id: "v" }, "caption", new Date(), "SCHEDULED", true, 1, 0,
    [{ connectedAccountId: "tt", status: "SCHEDULED", swelloUseAccountDefaults: true, tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" }], false,
  );
}

/** Source with comments removed — the rules below are quoted in them. */
const code = SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("Drive import persists consent, never ownership", () => {
  it("creates a consenting row with NO publishTransport of its own", async () => {
    let created: Record<string, unknown> | undefined;
    const tx = {
      scheduledPost: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { created = data; return { id: "post" }; }) },
      postTarget: { createMany: vi.fn(async () => ({ count: 1 })) },
    };

    await creationCallback(tx, { userId: "u", campaignId: "c", swelloUseAccountDefaults: true, campaign: { defaultHashtags: [] } });

    expect(created).toBeDefined();
    expect(created).not.toHaveProperty("publishTransport");
    // …and the creator's settings are still written down on the target.
    expect((created!.targets as { create: unknown[] }).create).toEqual([
      expect.objectContaining({ swelloUseAccountDefaults: true, tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE" }),
    ]);
  });

  it("has no inline SWELLO_PENDING stamp left anywhere in the worker", () => {
    expect(code).not.toMatch(/publishTransport:\s*["']SWELLO_PENDING["']/);
  });

  it("gives a consenting folder no exemption from the empty-targets cleanup", () => {
    // Both ingest paths bail when the folder yields no publishable target. They
    // used to make an exception for a consenting folder, which is how a
    // target-less, unpublishable shell was created on purpose.
    expect(code).not.toMatch(/targetSeeds\.length === 0 && folder\.swelloUseAccountDefaults/);
    expect(code).toMatch(/if \(targetSeeds\.length === 0\) \{/);
    expect(code).toMatch(/if \(!hasOwnTargets && args\.targetSeeds\.length === 0\) \{/);
  });

  it("decides `willPublish` from the approval hold alone", () => {
    // Consent used to suppress `willPublish`, which is what suppressed the
    // creation charge for a Drive import (lib/scheduling/hooks.ts reads it).
    expect(code).toMatch(/willPublish: !needsApproval,/);
    expect(code).not.toMatch(/willPublish: !needsApproval && !\(folder\.swelloUseAccountDefaults/);
  });
});
