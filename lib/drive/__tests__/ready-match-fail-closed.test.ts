/**
 * Ultra Inc 8 — READY-folder import: MATCH-FIRST + FAIL-CLOSED (adversarial).
 *
 * Exercises importUltraReadyFile end-to-end against a mocked Prisma boundary
 * (same pattern as lib/va/__tests__/notify-editors-revision-note.test.ts):
 * every hold verdict must produce EXACTLY a SystemAlert + VA notification and
 * ZERO writes to the script row — never an overwrite, never a guess-attach.
 * The attached path must write EXACTLY the VA-queue state (PENDING_APPROVAL +
 * FEEDBACK + DONE) and nothing publish-shaped (rail B9).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => {
  const tx = {
    scheduledPost: { updateMany: vi.fn(), findUnique: vi.fn() },
    postTarget: { count: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
    editTask: { updateMany: vi.fn() },
    // The attach locks + re-reads the row and settles its edit breaks
    // (lib/editor/locked-post.ts).
    editBreak: { findMany: vi.fn(), updateMany: vi.fn() },
    $queryRaw: vi.fn(),
  };
  return {
    tx,
    prisma: {
      scheduledPost: { findMany: vi.fn() },
      vaAssignment: { findUnique: vi.fn() },
      $transaction: vi.fn(
        async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
      ),
    },
    recordAlert: vi.fn(),
    createNotification: vi.fn(),
  };
});
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: mocks.recordAlert }));
vi.mock("@/lib/notification-service", () => ({
  createNotification: mocks.createNotification,
}));

import { importUltraReadyFile } from "@/lib/drive/ready-attach";
import { parseRugcCode } from "@/lib/drive/ready-import";
import { resolveDriveImportFolderId } from "@/lib/drive/va-working-hours";

const NOW = new Date("2026-07-08T12:00:00.000Z");
/** cuid-shaped script row whose RUGC code is AB12CD (first 6 id chars). */
const ROW = {
  id: "ab12cdw000001clxyz",
  campaignId: "camp-1",
  videoId: null as string | null,
  status: "SCHEDULED",
  creativePhase: "EDITING",
  editorState: "IN_PROGRESS",
  hashtags: null as string | null,
  description: "script caption — day 3 hook" as string | null,
  // Break/net-time accumulators — non-null with default 0 in the schema, so a
  // locked re-read always sees numbers. The attach finishes this IN_PROGRESS
  // round, so it accounts them onto the CAS write.
  editStartedAt: null as Date | null,
  editNetMs: 0,
  editBreakCount: 0,
};
const SEED = { connectedAccountId: "acct-1" };
const INPUT = {
  videoId: "vid-1",
  fileName: "RUGC-AB12CD hook v3.mp4",
  folderId: "folder-1",
  creatorUserId: "creator-1",
  campaignId: "camp-1",
  campaignDefaultHashtags: "#brand #ad",
  targetSeeds: [SEED],
  now: NOW,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([ROW]);
  mocks.prisma.vaAssignment.findUnique.mockResolvedValue({ vaUserId: "va-9" });
  mocks.tx.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  // Row lock + locked re-read: the pre-CAS editorState (IN_PROGRESS here)
  // decides whether the attach accounts for this round's break time.
  mocks.tx.$queryRaw.mockResolvedValue([]);
  mocks.tx.scheduledPost.findUnique.mockResolvedValue(ROW);
  mocks.tx.editBreak.findMany.mockResolvedValue([]);
  mocks.tx.editBreak.updateMany.mockResolvedValue({ count: 0 });
  mocks.tx.postTarget.count.mockResolvedValue(0);
  mocks.tx.postTarget.createMany.mockResolvedValue({ count: 1 });
  mocks.tx.postTarget.updateMany.mockResolvedValue({ count: 0 });
  mocks.tx.editTask.updateMany.mockResolvedValue({ count: 1 });
  mocks.recordAlert.mockResolvedValue(undefined);
  mocks.createNotification.mockResolvedValue({ id: "n1" });
});

/** The one hold alert filed this test (throws if the count is wrong). */
function theHoldAlert() {
  expect(mocks.recordAlert).toHaveBeenCalledTimes(1);
  return mocks.recordAlert.mock.calls[0][0];
}

function expectNoRowWrites() {
  expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  expect(mocks.tx.scheduledPost.updateMany).not.toHaveBeenCalled();
  expect(mocks.tx.postTarget.createMany).not.toHaveBeenCalled();
  expect(mocks.tx.editTask.updateMany).not.toHaveBeenCalled();
}

function expectHoldRecorded(
  reason: string,
  severity: "WARN" | "ERROR",
  fileName: string = INPUT.fileName,
) {
  const alert = theHoldAlert();
  expect(alert).toMatchObject({
    severity,
    source: "worker/drive-watch",
    code: "DRIVE_READY_UNMATCHED_IMPORT",
    entityType: "video",
    entityId: "vid-1",
    context: expect.objectContaining({
      fileName,
      folderId: "folder-1",
      campaignId: "camp-1",
      creatorUserId: "creator-1",
      reason,
    }),
  });
  expect(mocks.createNotification).toHaveBeenCalledTimes(1);
  expect(mocks.createNotification.mock.calls[0][0]).toMatchObject({
    userId: "va-9",
    dedupeKey: "drive-ready-unmatched:vid-1",
  });
}

describe("parseRugcCode — adversarial exactness", () => {
  it("accepts -, _, space, and no separator, any case, and uppercases", () => {
    for (const name of [
      "RUGC-ab12cd.mp4",
      "rugc_AB12CD final.mov",
      "rUgC aB12cD.mp4",
      "RUGCab12cd_v2.mp4",
    ]) {
      expect(parseRugcCode(name)).toBe("AB12CD");
    }
  });
  it("boundary after 6 chars: dot/underscore/space OK, 7th alnum rejects", () => {
    expect(parseRugcCode("RUGC-ab12cd.mp4")).toBe("AB12CD");
    expect(parseRugcCode("RUGC-ab12cd_final.mp4")).toBe("AB12CD");
    expect(parseRugcCode("RUGC-ab12cd7.mp4")).toBeNull(); // 7-char prefix
    expect(parseRugcCode("RUGC-ab12cdx v2.mp4")).toBeNull();
  });
  it("rejects absent / short / doubled-separator / non-anchored codes", () => {
    expect(parseRugcCode("")).toBeNull();
    expect(parseRugcCode("my hook video.mp4")).toBeNull();
    expect(parseRugcCode("RUGC.mp4")).toBeNull();
    expect(parseRugcCode("RUGC-ab12c.mp4")).toBeNull(); // 5 chars
    expect(parseRugcCode("RUGC--ab12cd.mp4")).toBeNull(); // double separator
    expect(parseRugcCode("Final RUGC-ab12cd.mp4")).toBeNull(); // not anchored
    expect(parseRugcCode("XRUGC-ab12cd.mp4")).toBeNull();
  });
  it("tolerates surrounding whitespace only (trim), not tabs as separator", () => {
    expect(parseRugcCode("  RUGC-ab12cd.mp4  ")).toBe("AB12CD");
    expect(parseRugcCode("RUGC\tab12cd.mp4")).toBeNull();
  });
});

describe("match-first attaches the RIGHT row with the exact VA-queue state", () => {
  it("queries candidates scoped to the creator, lowercased code, ultra rows only", async () => {
    await importUltraReadyFile(INPUT);
    expect(mocks.prisma.scheduledPost.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.scheduledPost.findMany.mock.calls[0][0]).toMatchObject({
      where: {
        userId: "creator-1",
        id: { startsWith: "ab12cd" }, // parsed AB12CD → lowercased for cuid
        ultraScriptDroppedAt: { not: null },
      },
      take: 3,
    });
  });

  it("CAS writes videoId + PENDING_APPROVAL/FEEDBACK/DONE on THAT row and nothing publish-shaped", async () => {
    const result = await importUltraReadyFile(INPUT);
    expect(result).toEqual({ outcome: "attached", postId: ROW.id });

    expect(mocks.tx.scheduledPost.updateMany).toHaveBeenCalledTimes(1);
    const cas = mocks.tx.scheduledPost.updateMany.mock.calls[0][0];
    expect(cas.where).toEqual({
      id: ROW.id,
      videoId: null, // never claim an already-filled row
      status: { in: ["SCHEDULED", "PENDING_APPROVAL"] },
      // Re-gate #2: the phase guard is the WHOLE whitelist as an OR, so a
      // benign transition between match-read and CAS still attaches while a
      // non-whitelist drift still matches 0 rows.
      OR: [
        { creativePhase: "NOT_STARTED", editorState: "NOT_STARTED" },
        { creativePhase: "EDITING", editorState: "NOT_STARTED" },
        { creativePhase: "EDITING", editorState: "IN_PROGRESS" },
        { creativePhase: "FEEDBACK", editorState: "DONE" },
      ],
    });
    expect(cas.data).toEqual({
      videoId: "vid-1",
      status: "PENDING_APPROVAL",
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      editDoneAt: NOW,
      filledFromDriveAt: NOW,
      hashtags: "#brand #ad", // row hashtags null → campaign default
      // Filename mode keeps the script caption (RUGC filename is not a caption).
      description: "script caption — day 3 hook",
      // The attach IS the finishing act for this IN_PROGRESS row, so it merges
      // the round's break accounting. No editStartedAt and no breaks → 0 net.
      editNetMs: 0,
      editBreakCount: 0,
    });
    // Rail B9: toEqual above already proves NO scheduledAt / publishJobId.
    expect(Object.keys(cas.data)).not.toContain("scheduledAt");
    expect(Object.keys(cas.data)).not.toContain("publishJobId");

    expect(mocks.tx.postTarget.createMany).toHaveBeenCalledWith({
      data: [
        {
          connectedAccountId: "acct-1",
          scheduledPostId: ROW.id,
          status: "PENDING_APPROVAL", // forced — never SCHEDULED
        },
      ],
    });
    expect(mocks.tx.editTask.updateMany).toHaveBeenCalledWith({
      where: { scheduledPostId: ROW.id, status: { in: ["AVAILABLE", "CLAIMED"] } },
      data: { status: "SUBMITTED", submittedAt: NOW },
    });
    expect(mocks.recordAlert).not.toHaveBeenCalled();
    expect(mocks.createNotification).not.toHaveBeenCalled();
  });

  it("keeps the row's own hashtags over the campaign default", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      { ...ROW, hashtags: "#rowtag" },
    ]);
    await importUltraReadyFile(INPUT);
    expect(
      mocks.tx.scheduledPost.updateMany.mock.calls[0][0].data.hashtags,
    ).toBe("#rowtag");
  });

  it("custom caption mode writes the saved folder caption", async () => {
    await importUltraReadyFile({
      ...INPUT,
      captionMode: "custom",
      customCaption: "Same caption for all",
    });
    expect(
      mocks.tx.scheduledPost.updateMany.mock.calls[0][0].data.description,
    ).toBe("Same caption for all");
  });

  it("REQUEST_REVISION re-export: a videoless PENDING_APPROVAL row re-attaches", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      { ...ROW, status: "PENDING_APPROVAL" },
    ]);
    const result = await importUltraReadyFile(INPUT);
    expect(result).toEqual({ outcome: "attached", postId: ROW.id });
  });

  it("defensive: a row that already has targets gets them ALIGNED, not duplicated", async () => {
    mocks.tx.postTarget.count.mockResolvedValue(2);
    const result = await importUltraReadyFile(INPUT);
    expect(result.outcome).toBe("attached");
    expect(mocks.tx.postTarget.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.postTarget.updateMany).toHaveBeenCalledWith({
      where: { scheduledPostId: ROW.id },
      data: { status: "PENDING_APPROVAL" },
    });
  });
});

describe("fail-closed holds — no attach, no overwrite, hold + alert", () => {
  it("no RUGC code → held before any DB lookup", async () => {
    const result = await importUltraReadyFile({
      ...INPUT,
      fileName: "final cut v3.mp4",
    });
    expect(result).toEqual({ outcome: "held", reason: "no-code" });
    expect(mocks.prisma.scheduledPost.findMany).not.toHaveBeenCalled();
    expectNoRowWrites();
    expectHoldRecorded("no-code", "ERROR", "final cut v3.mp4");
  });

  it("code buried mid-filename is NOT a code (anchored) → held", async () => {
    const result = await importUltraReadyFile({
      ...INPUT,
      fileName: "Final RUGC-AB12CD.mp4",
    });
    expect(result).toEqual({ outcome: "held", reason: "no-code" });
    expectNoRowWrites();
  });

  it("code matches no script row → held no-candidate", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
    const result = await importUltraReadyFile(INPUT);
    expect(result).toEqual({ outcome: "held", reason: "no-candidate" });
    expectNoRowWrites();
    expectHoldRecorded("no-candidate", "ERROR");
  });

  it("TWO rows share the prefix → held ambiguous, NEITHER row touched", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      ROW,
      { ...ROW, id: "ab12cdz999999other" },
    ]);
    const result = await importUltraReadyFile(INPUT);
    expect(result).toEqual({ outcome: "held", reason: "ambiguous" });
    expectNoRowWrites();
    expectHoldRecorded("ambiguous", "ERROR");
  });

  it("row already holds a video → held WARN, existing videoId NEVER overwritten", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      { ...ROW, videoId: "vid-existing" },
    ]);
    const result = await importUltraReadyFile(INPUT);
    expect(result).toEqual({ outcome: "held", reason: "already-filled" });
    expectNoRowWrites();
    expectHoldRecorded("already-filled", "WARN");
  });

  it("row belongs to ANOTHER campaign (wrong folder drop) → held, never stamps this folder's accounts", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      { ...ROW, campaignId: "camp-OTHER" },
    ]);
    const result = await importUltraReadyFile(INPUT);
    expect(result).toEqual({ outcome: "held", reason: "campaign-mismatch" });
    expectNoRowWrites();
    expectHoldRecorded("campaign-mismatch", "ERROR");
  });

  it("row in a terminal state (PUBLISHED) → held not-attachable", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      { ...ROW, status: "PUBLISHED" },
    ]);
    const result = await importUltraReadyFile(INPUT);
    expect(result).toEqual({ outcome: "held", reason: "not-attachable" });
    expectNoRowWrites();
    expectHoldRecorded("not-attachable", "ERROR");
  });

  // Re-gate #2 REPLACED the round-1 "FEEDBACK/DONE → wrong-phase hold" test: it
  // pinned broken behavior. FEEDBACK/DONE *videoless* is the Inc 6b
  // submit-before-poll state (pool-submit never attaches a video) — holding it
  // stranded the delivery forever. "Already delivered" is keyed off videoId.
  it("submit-before-poll: a VIDEOLESS FEEDBACK/DONE row (editor clicked Done first) ATTACHES", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      { ...ROW, creativePhase: "FEEDBACK", editorState: "DONE" },
    ]);
    const result = await importUltraReadyFile(INPUT);
    expect(result).toEqual({ outcome: "attached", postId: ROW.id });
    expect(mocks.recordAlert).not.toHaveBeenCalled();
  });

  it("FEEDBACK/DONE row WITH a video (genuinely delivered) → held already-filled, NEVER re-stamped", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      { ...ROW, videoId: "vid-old", creativePhase: "FEEDBACK", editorState: "DONE" },
    ]);
    const result = await importUltraReadyFile(INPUT);
    expect(result).toEqual({ outcome: "held", reason: "already-filled" });
    expectNoRowWrites();
    expectHoldRecorded("already-filled", "WARN");
  });

  it("row dragged out of the editing pipeline (FILMING) → held wrong-phase", async () => {
    // The planner lets a creator move phases freely; a script row moved to a
    // creator-side phase is outside the videoless-awaiting whitelist.
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      { ...ROW, creativePhase: "FILMING", editorState: "NOT_STARTED" },
    ]);
    const result = await importUltraReadyFile(INPUT);
    expect(result).toEqual({ outcome: "held", reason: "wrong-phase" });
    expectNoRowWrites();
    expectHoldRecorded("wrong-phase", "ERROR");
  });

  it("CAS races to 0 rows (filled concurrently) → held attach-conflict WARN, targets + EditTask untouched", async () => {
    mocks.tx.scheduledPost.updateMany.mockResolvedValue({ count: 0 });
    const result = await importUltraReadyFile(INPUT);
    expect(result).toEqual({ outcome: "held", reason: "attach-conflict" });
    expect(mocks.tx.postTarget.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.editTask.updateMany).not.toHaveBeenCalled();
    expectHoldRecorded("attach-conflict", "WARN");
  });

  it("zero target seeds and no pre-existing targets → held no-targets, EditTask untouched", async () => {
    const result = await importUltraReadyFile({ ...INPUT, targetSeeds: [] });
    expect(result).toEqual({ outcome: "held", reason: "no-targets" });
    expect(mocks.tx.postTarget.createMany).not.toHaveBeenCalled();
    expect(mocks.tx.editTask.updateMany).not.toHaveBeenCalled();
    expectHoldRecorded("no-targets", "ERROR");
  });

  it("no assigned VA → SystemAlert still filed, no notification, no throw", async () => {
    mocks.prisma.vaAssignment.findUnique.mockResolvedValue(null);
    const result = await importUltraReadyFile({
      ...INPUT,
      fileName: "no-code-here.mp4",
    });
    expect(result).toEqual({ outcome: "held", reason: "no-code" });
    expect(mocks.recordAlert).toHaveBeenCalledTimes(1);
    expect(mocks.createNotification).not.toHaveBeenCalled();
  });
});

describe("non-Ultra folder resolution", () => {
  const folder = {
    folderId: "legacy-main",
    rawFolderId: null,
    readyFolderId: "ready-1",
  };
  it("non-Ultra imports from a configured READY folder (opt-in two-folder flow)", () => {
    expect(resolveDriveImportFolderId(folder, false)).toBe("ready-1");
  });
  it("non-Ultra with no READY folder imports from the main folder", () => {
    expect(
      resolveDriveImportFolderId({ ...folder, readyFolderId: null }, false),
    ).toBe("legacy-main");
  });
  it("Ultra without a READY folder fails closed (null), never the main folder", () => {
    expect(
      resolveDriveImportFolderId({ ...folder, readyFolderId: null }, true),
    ).toBeNull();
  });
});
