import { describe, it, expect } from "vitest";
import {
  parseRugcCode,
  matchReadyFileToScriptRow,
  attachCasArgs,
  editTaskSubmitArgs,
  codeCandidateQueryArgs,
  isUniqueConstraintViolation,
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
  const row = { id: "ab12cdxyz", campaignId: "camp1", videoId: null, status: "SCHEDULED", hashtags: null };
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
});

describe("arg shapes", () => {
  const now = new Date("2026-07-08T12:00:00Z");
  it("attachCasArgs pins the CAS contract", () => {
    expect(attachCasArgs({ postId: "p1", videoId: "v1", now, hashtags: "#x" })).toEqual({
      where: { id: "p1", videoId: null, status: { in: ["SCHEDULED", "PENDING_APPROVAL"] } },
      data: {
        videoId: "v1", status: "PENDING_APPROVAL", creativePhase: "FEEDBACK",
        editorState: "DONE", editDoneAt: now, filledFromDriveAt: now, hashtags: "#x",
      },
    });
  });
  it("editTaskSubmitArgs pins the idempotent SUBMITTED flip", () => {
    expect(editTaskSubmitArgs("p1", now)).toEqual({
      where: { scheduledPostId: "p1", status: { in: ["AVAILABLE", "CLAIMED"] } },
      data: { status: "SUBMITTED", submittedAt: now },
    });
  });
  it("codeCandidateQueryArgs lowercases + scopes to ultra script rows", () => {
    const args = codeCandidateQueryArgs("u1", "AB12CD");
    expect(args.where).toEqual({ userId: "u1", id: { startsWith: "ab12cd" }, ultraScriptDroppedAt: { not: null } });
  });
  it("isUniqueConstraintViolation detects P2002 only", () => {
    expect(isUniqueConstraintViolation({ code: "P2002" })).toBe(true);
    expect(isUniqueConstraintViolation({ code: "P2025" })).toBe(false);
    expect(isUniqueConstraintViolation(null)).toBe(false);
  });
});
