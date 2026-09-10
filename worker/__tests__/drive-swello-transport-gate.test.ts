/**
 * worker/__tests__/drive-swello-transport-gate.test.ts
 *
 * ⛳ THE DRIVE IMPORTER MAY NOT MINT ITS OWN TRANSPORT.
 *
 * Both Drive-import sites used to write the string `"SWELLO_PENDING"` inline —
 * the poller's new-row path put it straight into the `create` data with NO
 * dispatch check of any kind, which is why that one path had no flag guard at
 * all. A consenting watch folder therefore stamped every imported post onto a
 * transport that legacy publishing refuses, that `submitReadySwelloPost`
 * answers `DISABLED` for, and that no sweep can see. The post published
 * nowhere, forever.
 *
 * Both now call `reserveSwelloTransportInTx` — one marker, one gate, one
 * compare-and-set, in `lib/swello/transport-selection.ts`.
 *
 * Two kinds of proof here, because either alone is weak:
 *   1. SOURCE: neither site holds the literal, so a future edit cannot quietly
 *      re-inline it past the gate (importing `worker/index.ts` would register
 *      real BullMQ workers, so the source is read, not imported);
 *   2. BEHAVIOUR: the ACTUAL callbacks are extracted and executed against a
 *      fake transaction with the flag off and on.
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reserveSwelloTransportInTx } from "@/lib/swello/transport-selection";

const SOURCE_TEXT = readFileSync("worker/index.ts", "utf8");
const source = ts.createSourceFile("worker.ts", SOURCE_TEXT, ts.ScriptTarget.Latest, true);

function compile(node: ts.Node): string {
  return ts.transpileModule(`const callback = ${node.getText(source)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

/** The poller's `prisma.$transaction` callback — the arrow enclosing the
 *  DRIVE_WATCH_WORKER call to the shared creation seam. */
function newRowCallback(): string {
  let found: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(source) === "createScheduledPostRow" &&
      node.arguments[0]?.getText(source).includes("DRIVE_WATCH_WORKER")
    ) {
      let parent = node.parent;
      while (parent && !ts.isArrowFunction(parent)) parent = parent.parent;
      found = parent;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(found, "Drive worker creation callback missing").toBeDefined();
  return compile(found!);
}

/** The slot-fill's `prisma.$transaction` callback (`const updated = await ...`). */
function fillCallback(): string {
  let found: ts.Node | undefined;
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(source) === "updated" &&
      node.initializer &&
      node.getText(source).includes("lockedTargetSeeds")
    ) {
      const awaited = node.initializer;
      if (ts.isAwaitExpression(awaited) && ts.isCallExpression(awaited.expression)) found = awaited.expression.arguments[0];
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(found, "Drive fill callback missing").toBeDefined();
  return compile(found!);
}

const FOLDER = {
  userId: "u",
  campaignId: "c",
  swelloUseAccountDefaults: true,
  premiumRail: true,
  captionMode: "filename",
  campaign: { defaultHashtags: [], fulfilment: "BOOSTED" },
};

/** A transaction that records what the transport column ends up as. */
function fakeTx(state: { publishTransport: string | null }) {
  const stamp = (args: { where: { publishTransport?: unknown }; data: { publishTransport?: string } }) => {
    if (args.data.publishTransport === undefined) return { count: 1 };
    if ("publishTransport" in args.where && state.publishTransport !== args.where.publishTransport) return { count: 0 };
    state.publishTransport = args.data.publishTransport ?? null;
    return { count: 1 };
  };
  return {
    $queryRaw: vi.fn(async () => []),
    scheduledPost: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.publishTransport = (data.publishTransport as string | undefined) ?? null;
        return { id: "post-1", userId: "u" };
      }),
      update: vi.fn(async (args: never) => stamp(args)),
      updateMany: vi.fn(async (args: never) => stamp(args)),
      findUnique: vi.fn(async () => ({ id: "post-1", userId: "u", publishTransport: state.publishTransport })),
    },
    postTarget: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      createMany: vi.fn(async ({ data }: { data: unknown[] }) => ({ count: data.length })),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    swelloAccountMapping: { findFirst: vi.fn(async () => null) },
  };
}

/**
 * Run the poller's real creation callback. `createScheduledPostRow` is stubbed
 * to a pass-through so this test measures the DRIVE site's own transport write,
 * not the shared layer's (which `lib/scheduling/__tests__/swello-consent-charge.test.ts`
 * owns). Seeds carry no consent, which is the case only the folder can express.
 */
async function runNewRow(state: { publishTransport: string | null }) {
  const tx = fakeTx(state);
  const bindings: Record<string, unknown> = {
    tx,
    folder: FOLDER,
    video: { id: "v" },
    autoCaption: "caption",
    youtubeTitle: "Synthetic",
    label: "[test]",
    scheduleTime: new Date(),
    status: "SCHEDULED",
    needsApproval: false,
    fileIndex: 0,
    INITIAL_TOP_SORT_ORDER: 1,
    CAMPAIGN_FULFILMENT: { BOOSTED: "BOOSTED" },
    lockDriveImportSettingsInTx: async () => [],
    buildDriveTargetSeeds: () => [{ connectedAccountId: "yt", status: "SCHEDULED" }],
    stampPremiumRail: () => true,
    loadEffectivePlan: async () => "MAX",
    createScheduledPostRow: async (_intent: unknown, create: () => Promise<unknown>) => create(),
    reserveSwelloTransportInTx,
  };
  const run = new Function(...Object.keys(bindings), `${newRowCallback()}; return callback;`)(...Object.values(bindings));
  return run(tx);
}

async function runFill(state: { publishTransport: string | null }, needsApproval = false) {
  const tx = fakeTx(state);
  const bindings: Record<string, unknown> = {
    folder: FOLDER,
    claimed: { id: "post-1", targets: [], scheduledAt: new Date() },
    args: { videoId: "v", fileName: "synthetic.mp4" },
    rowStatus: needsApproval ? "PENDING_APPROVAL" : "SCHEDULED",
    needsApproval,
    moved: false,
    scheduledAt: new Date(),
    hasOwnTargets: false,
    label: "[test]",
    lockDriveImportSettingsInTx: async () => [],
    buildDriveTargetSeeds: () => [{ connectedAccountId: "yt", status: needsApproval ? "PENDING_APPROVAL" : "SCHEDULED" }],
    DriveSwelloSettingsRefusal: class extends Error {},
    resolveDriveIngestCaption: () => "caption",
    resolveFillHashtags: () => [],
    driveFolderRail: () => true,
    reserveSwelloTransportInTx,
  };
  const run = new Function(...Object.keys(bindings), `${fillCallback()}; return callback;`)(...Object.values(bindings));
  return run(tx);
}

beforeEach(() => {
  vi.unstubAllEnvs();
});

describe("source: the marker literal is gone from the worker", () => {
  it("worker/index.ts contains no SWELLO_PENDING write", () => {
    const writes = SOURCE_TEXT.split("\n")
      .map((line, index) => ({ line, number: index + 1 }))
      .filter(({ line }) => line.includes('"SWELLO_PENDING"') && !line.trimStart().startsWith("//") && !line.trimStart().startsWith("*"));
    expect(writes).toEqual([]);
  });

  it("both Drive sites call the shared reservation helper", () => {
    expect(newRowCallback()).toContain("reserveSwelloTransportInTx");
    expect(fillCallback()).toContain("reserveSwelloTransportInTx");
  });
});

describe("behaviour: the poller's new-row import", () => {
  it("does NOT stamp a transport with dispatch off, even for a consenting folder", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
    const state = { publishTransport: null as string | null };
    await runNewRow(state);
    expect(state.publishTransport).toBeNull();
  });

  it("reserves the folder's consent with dispatch on", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
    const state = { publishTransport: null as string | null };
    await runNewRow(state);
    expect(state.publishTransport).toBe("SWELLO_PENDING");
  });

  it("leaves the INSERT payload free of a transport — only the gated reservation writes one", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
    const state = { publishTransport: "sentinel" as string | null };
    await runNewRow(state);
    // `scheduledPost.create` overwrites the sentinel with whatever the payload
    // carried. Null means the payload carried nothing, and with the gate shut
    // nothing wrote after it either.
    expect(state.publishTransport).toBeNull();
  });
});

describe("behaviour: the slot fill", () => {
  it("does NOT stamp a transport with dispatch off", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
    const state = { publishTransport: null as string | null };
    await runFill(state);
    expect(state.publishTransport).toBeNull();
  });

  it("reserves the folder's consent with dispatch on", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
    const state = { publishTransport: null as string | null };
    await runFill(state);
    expect(state.publishTransport).toBe("SWELLO_PENDING");
  });

  it("reserves a held row too, so a later folder edit cannot erase the intent", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
    const state = { publishTransport: null as string | null };
    await runFill(state, true);
    expect(state.publishTransport).toBe("SWELLO_PENDING");
  });
});
