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

  // ── Inc 8 phase guard (re-gate #2: whitelist keyed off videoId, not phase) ─
  it("attaches all four legitimate videoless states", () => {
    const fresh = { ...row, creativePhase: "NOT_STARTED", editorState: "NOT_STARTED" };
    const revisionReset = { ...row, creativePhase: "EDITING", editorState: "NOT_STARTED" };
    const editing = { ...row, creativePhase: "EDITING", editorState: "IN_PROGRESS" };
    // Submit-before-poll (Inc 6b): pool-submit drove the row to FEEDBACK/DONE
    // WITHOUT a video — the documented "awaiting the READY import" state.
    const submittedFirst = { ...row, creativePhase: "FEEDBACK", editorState: "DONE" };
    expect(matchReadyFileToScriptRow([fresh], "AB12CD", "camp1").kind).toBe("match");
    expect(matchReadyFileToScriptRow([revisionReset], "AB12CD", "camp1").kind).toBe("match");
    expect(matchReadyFileToScriptRow([editing], "AB12CD", "camp1").kind).toBe("match");
    expect(matchReadyFileToScriptRow([submittedFirst], "AB12CD", "camp1").kind).toBe("match");
  });
  it("already-delivered is keyed off videoId: FEEDBACK/DONE WITH a video → already-filled hold", () => {
    // Re-gate #2 semantics: phase never signals delivery — the videoId does.
    const delivered = { ...row, creativePhase: "FEEDBACK", editorState: "DONE", videoId: "v-old" };
    expect(matchReadyFileToScriptRow([delivered], "AB12CD", "camp1")).toMatchObject({
      kind: "hold",
      reason: "already-filled",
    });
  });
  it("HOLDS (wrong-phase) every phase outside the videoless-awaiting whitelist", () => {
    for (const [creativePhase, editorState] of [
      ["FEEDBACK", "IN_PROGRESS"], // not a documented awaiting state (mid-drift)
      ["FEEDBACK", "NOT_STARTED"], // ditto
      ["FILMING", "NOT_STARTED"], // creator-side phase — script rows never film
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
  it("is exactly the four states a videoless script row passes through", () => {
    expect(isAttachablePhaseState("NOT_STARTED", "NOT_STARTED")).toBe(true); // script-drop mint
    expect(isAttachablePhaseState("EDITING", "NOT_STARTED")).toBe(true); // revision reset
    expect(isAttachablePhaseState("EDITING", "IN_PROGRESS")).toBe(true); // pool accept
    expect(isAttachablePhaseState("FEEDBACK", "DONE")).toBe(true); // submit-before-poll (Inc 6b)
    // Outside the pipeline, terminal, or an impossible combo is rejected.
    expect(isAttachablePhaseState("FEEDBACK", "IN_PROGRESS")).toBe(false);
    expect(isAttachablePhaseState("EDITING", "DONE")).toBe(false);
    expect(isAttachablePhaseState("NOT_STARTED", "IN_PROGRESS")).toBe(false);
    expect(isAttachablePhaseState("FILMING", "NOT_STARTED")).toBe(false);
    expect(isAttachablePhaseState("POSTED", "DONE")).toBe(false);
    expect(isAttachablePhaseState("ERROR", "NOT_STARTED")).toBe(false);
  });
});

describe("arg shapes", () => {
  const now = new Date("2026-07-08T12:00:00Z");
  const CAS_WHERE = {
    id: "p1",
    videoId: null,
    status: { in: ["SCHEDULED", "PENDING_APPROVAL"] },
    OR: [
      { creativePhase: "NOT_STARTED", editorState: "NOT_STARTED" },
      { creativePhase: "EDITING", editorState: "NOT_STARTED" },
      { creativePhase: "EDITING", editorState: "IN_PROGRESS" },
      { creativePhase: "FEEDBACK", editorState: "DONE" },
    ],
  };

  it("attachCasArgs pins the CAS contract: videoId null + status + the WHOLE phase whitelist as an OR", () => {
    // Re-gate #2: the where carries ALL four whitelist pairs (not the exact
    // observed phase) so a benign transition between match-read and CAS still
    // attaches; genuine conflicts (videoId set / status flipped / non-whitelist
    // phase) still match 0 rows. ONE updateMany — no read-then-write.
    // The where is INVARIANT across both accounting branches (F3).
    expect(
      attachCasArgs({ postId: "p1", videoId: "v1", now, hashtags: "#x", description: "New video", accounting: null }).where,
    ).toEqual(CAS_WHERE);
  });

  it("F3 accounting path (pre-state mid-edit): merges editDoneAt + net/break totals into the attach", () => {
    // When the attach IS the finishing act, the FINISH accounting rides along in
    // the SAME guarded write: editDoneAt=now plus the ABSOLUTE accumulated totals.
    const args = attachCasArgs({
      postId: "p1",
      videoId: "v1",
      now,
      hashtags: "#x",
      description: "New video",
      accounting: { editNetMs: 42 * 60_000, editBreakCount: 3 },
    });
    expect(args.data).toEqual({
      videoId: "v1",
      status: "PENDING_APPROVAL",
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      editDoneAt: now,
      filledFromDriveAt: now,
      hashtags: "#x",
      description: "New video",
      editNetMs: 42 * 60_000,
      editBreakCount: 3,
    });
  });

  it("F3 attach-only path (pre-state already DONE): OMITS editDoneAt/editNetMs/editBreakCount so the earlier finish is preserved", () => {
    // Submit-before-poll already stamped editDoneAt + the net totals; the attach
    // must NOT overwrite them (the pre-F3 bug clobbered editDoneAt with attach time).
    const args = attachCasArgs({ postId: "p1", videoId: "v1", now, hashtags: "#x", description: "New video", accounting: null });
    expect(args.data).toEqual({
      videoId: "v1",
      status: "PENDING_APPROVAL",
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      filledFromDriveAt: now,
      hashtags: "#x",
      description: "New video",
    });
    expect(args.data).not.toHaveProperty("editDoneAt");
    expect(args.data).not.toHaveProperty("editNetMs");
    expect(args.data).not.toHaveProperty("editBreakCount");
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
