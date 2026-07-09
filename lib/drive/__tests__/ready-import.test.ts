import { describe, it, expect } from "vitest";
import {
  parseRugcCode,
  matchReadyFileToScriptRow,
  attachCasArgs,
  editTaskSubmitArgs,
  codeCandidateQueryArgs,
  isDriveFileDedupeViolation,
  isAttachablePhaseState,
} from "@/lib/drive/ready-import";

describe("parseRugcCode", () => {
  it("parses dash/underscore/space/nothing separators, case-insensitive", () => {
    expect(parseRugcCode("RUGC-ab12cd final.mp4")).toBe("AB12CD");
    expect(parseRugcCode("rugc_AB12CD.mov")).toBe("AB12CD");
    expect(parseRugcCode("Rugc ab12cd v2.mp4")).toBe("AB12CD");
    expect(parseRugcCode("RUGCab12cd.mp4")).toBe("AB12CD");
    expect(parseRugcCode("  RUGC-ab12cd.mp4")).toBe("AB12CD");
  });
  it("requires a boundary after 6 chars (7th alnum cannot truncate-match)", () => {
    expect(parseRugcCode("RUGC-ab12cd7.mp4")).toBeNull();
    expect(parseRugcCode("RUGC-ab12cd.mp4")).toBe("AB12CD");
  });
  it("rejects non-anchored / missing codes", () => {
    expect(parseRugcCode("final RUGC-ab12cd.mp4")).toBeNull();
    expect(parseRugcCode("myvideo.mp4")).toBeNull();
    expect(parseRugcCode("RUGC-ab12.mp4")).toBeNull();
  });
});

describe("matchReadyFileToScriptRow", () => {
  // Canonical attachable row: pool-accepted, actively editing (EDITING/IN_PROGRESS).
  const row = {
    id: "ab12cdxyz",
    campaignId: "camp1",
    videoId: null,
    status: "SCHEDULED",
    creativePhase: "EDITING",
    editorState: "IN_PROGRESS",
    hashtags: null,
  };
  it("matches a single attachable candidate", () => {
    expect(matchReadyFileToScriptRow([row], "AB12CD", "camp1")).toEqual({ kind: "match", row });
  });
  it("holds: no-code / no-candidate / ambiguous / campaign-mismatch / already-filled / not-attachable", () => {
    expect(matchReadyFileToScriptRow([], null, "camp1").kind).toBe("hold");
    expect(matchReadyFileToScriptRow([], "AB12CD", "camp1")).toMatchObject({ reason: "no-candidate" });
    expect(matchReadyFileToScriptRow([row, { ...row, id: "ab12cdqqq" }], "AB12CD", "camp1")).toMatchObject({ reason: "ambiguous" });
    expect(matchReadyFileToScriptRow([{ ...row, campaignId: "other" }], "AB12CD", "camp1")).toMatchObject({ reason: "campaign-mismatch" });
    expect(matchReadyFileToScriptRow([{ ...row, videoId: "v1" }], "AB12CD", "camp1")).toMatchObject({ reason: "already-filled" });
    expect(matchReadyFileToScriptRow([{ ...row, status: "PUBLISHED" }], "AB12CD", "camp1")).toMatchObject({ reason: "not-attachable" });
  });
  it("PENDING_APPROVAL revision row with cleared video is attachable", () => {
    const rev = { ...row, status: "PENDING_APPROVAL" };
    expect(matchReadyFileToScriptRow([rev], "AB12CD", "camp1").kind).toBe("match");
  });

  // ── Inc 8 fix #1: creativePhase/editorState phase guard ──────────────────
  it("attaches the three legitimate pre-delivery editing states", () => {
    const fresh = { ...row, creativePhase: "NOT_STARTED", editorState: "NOT_STARTED" };
    const revisionReset = { ...row, creativePhase: "EDITING", editorState: "NOT_STARTED" };
    const editing = { ...row, creativePhase: "EDITING", editorState: "IN_PROGRESS" };
    expect(matchReadyFileToScriptRow([fresh], "AB12CD", "camp1").kind).toBe("match");
    expect(matchReadyFileToScriptRow([revisionReset], "AB12CD", "camp1").kind).toBe("match");
    expect(matchReadyFileToScriptRow([editing], "AB12CD", "camp1").kind).toBe("match");
  });
  it("HOLDS (wrong-phase) an already-delivered FEEDBACK/DONE row — never re-stamps a done cut", () => {
    const done = { ...row, creativePhase: "FEEDBACK", editorState: "DONE" };
    expect(matchReadyFileToScriptRow([done], "AB12CD", "camp1")).toMatchObject({
      kind: "hold",
      reason: "wrong-phase",
    });
  });
  it("HOLDS (wrong-phase) every non-attachable phase, even at an attachable status", () => {
    for (const [creativePhase, editorState] of [
      ["FEEDBACK", "IN_PROGRESS"], // mid-revision, not done
      ["FEEDBACK", "DONE"], // delivered
      ["FILMING", "NOT_STARTED"], // creator-side phase — never an Ultra script row
      ["POSTED", "DONE"], // terminal
      ["ERROR", "NOT_STARTED"], // terminal
      ["EDITING", "DONE"], // impossible combo — fail closed
      ["NOT_STARTED", "IN_PROGRESS"], // impossible combo — fail closed
    ] as const) {
      const bad = { ...row, creativePhase, editorState };
      expect(
        matchReadyFileToScriptRow([bad], "AB12CD", "camp1"),
        `${creativePhase}/${editorState} must hold`,
      ).toMatchObject({ kind: "hold", reason: "wrong-phase" });
    }
  });
});

describe("isAttachablePhaseState — the derived whitelist", () => {
  it("is exactly the three pre-delivery editing states", () => {
    expect(isAttachablePhaseState("NOT_STARTED", "NOT_STARTED")).toBe(true);
    expect(isAttachablePhaseState("EDITING", "NOT_STARTED")).toBe(true);
    expect(isAttachablePhaseState("EDITING", "IN_PROGRESS")).toBe(true);
    // Anything past editing, terminal, or an impossible combo is rejected.
    expect(isAttachablePhaseState("FEEDBACK", "DONE")).toBe(false);
    expect(isAttachablePhaseState("EDITING", "DONE")).toBe(false);
    expect(isAttachablePhaseState("NOT_STARTED", "IN_PROGRESS")).toBe(false);
    expect(isAttachablePhaseState("POSTED", "DONE")).toBe(false);
  });
});

describe("arg shapes", () => {
  const now = new Date("2026-07-08T12:00:00Z");
  it("attachCasArgs pins the CAS contract, incl. the expected-phase compare-and-set", () => {
    expect(
      attachCasArgs({
        postId: "p1",
        videoId: "v1",
        now,
        hashtags: "#x",
        expectedCreativePhase: "EDITING",
        expectedEditorState: "IN_PROGRESS",
      }),
    ).toEqual({
      where: {
        id: "p1",
        videoId: null,
        status: { in: ["SCHEDULED", "PENDING_APPROVAL"] },
        // The state guard — a true compare-and-set on the observed phase.
        creativePhase: "EDITING",
        editorState: "IN_PROGRESS",
      },
      data: {
        videoId: "v1", status: "PENDING_APPROVAL", creativePhase: "FEEDBACK",
        editorState: "DONE", editDoneAt: now, filledFromDriveAt: now, hashtags: "#x",
      },
    });
  });
  it("attachCasArgs carries whatever phase the matcher observed (fresh row)", () => {
    const where = attachCasArgs({
      postId: "p1",
      videoId: "v1",
      now,
      hashtags: null,
      expectedCreativePhase: "NOT_STARTED",
      expectedEditorState: "NOT_STARTED",
    }).where;
    expect(where.creativePhase).toBe("NOT_STARTED");
    expect(where.editorState).toBe("NOT_STARTED");
  });
  it("editTaskSubmitArgs pins the idempotent SUBMITTED flip", () => {
    expect(editTaskSubmitArgs("p1", now)).toEqual({
      where: { scheduledPostId: "p1", status: { in: ["AVAILABLE", "CLAIMED"] } },
      data: { status: "SUBMITTED", submittedAt: now },
    });
  });
  it("codeCandidateQueryArgs lowercases + scopes to ultra script rows, and selects the phase columns", () => {
    const args = codeCandidateQueryArgs("u1", "AB12CD");
    expect(args.where).toEqual({ userId: "u1", id: { startsWith: "ab12cd" }, ultraScriptDroppedAt: { not: null } });
    // The matcher's phase guard needs these — a dropped column would silently
    // read undefined and fail closed on every file.
    expect(args.select.creativePhase).toBe(true);
    expect(args.select.editorState).toBe(true);
  });
  it("isDriveFileDedupeViolation is TRUE only for the (userId, driveFileId) P2002", () => {
    // Column-array shape (both orders), and the index-name shape.
    expect(
      isDriveFileDedupeViolation({ code: "P2002", meta: { target: ["userId", "driveFileId"] } }),
    ).toBe(true);
    expect(
      isDriveFileDedupeViolation({ code: "P2002", meta: { target: ["driveFileId", "userId"] } }),
    ).toBe(true);
    expect(
      isDriveFileDedupeViolation({ code: "P2002", meta: { target: "Video_userId_driveFileId_key" } }),
    ).toBe(true);
  });
  it("isDriveFileDedupeViolation is FALSE for a storagePath P2002 (must not delete an existing object)", () => {
    expect(
      isDriveFileDedupeViolation({ code: "P2002", meta: { target: ["storagePath"] } }),
    ).toBe(false);
    expect(
      isDriveFileDedupeViolation({ code: "P2002", meta: { target: "Video_storagePath_key" } }),
    ).toBe(false);
  });
  it("isDriveFileDedupeViolation fails closed on a bare/unknown P2002 and non-P2002 errors", () => {
    expect(isDriveFileDedupeViolation({ code: "P2002" })).toBe(false); // no meta.target → cannot confirm
    expect(isDriveFileDedupeViolation({ code: "P2002", meta: {} })).toBe(false);
    expect(isDriveFileDedupeViolation({ code: "P2002", meta: { target: ["userId"] } })).toBe(false); // partial
    expect(isDriveFileDedupeViolation({ code: "P2025" })).toBe(false);
    expect(isDriveFileDedupeViolation(null)).toBe(false);
  });
});
