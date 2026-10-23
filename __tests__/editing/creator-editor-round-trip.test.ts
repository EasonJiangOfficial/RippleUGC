/**
 * THE CREATOR ↔ EDITOR ROUND TRIP, walked as the product walks it.
 *
 * One file so a later change cannot make HAND_OFF green while retrieval lies,
 * or make FINISH green while a revision still shows the rejected cut. The
 * route tests beside each hop stay the authority on I/O; this file pins the
 * STATE CONTRACT those routes must keep.
 *
 * Path:
 *   send (one video, and clips-only) → editor START → FINISH with a cut
 *   → creator sees DELIVERED → REQUEST_REVISION (unhook) → editor START
 *   → FINISH a new cut → creator sees the NEW cut → one more round.
 */
import { describe, it, expect } from "vitest";
import { planFootageTransition } from "@/lib/footage/workflow";
import { planEditorTransition } from "@/lib/editor/workflow";
import { revisionEventCreateData } from "@/lib/editor/revisions";
import {
  resolveEditingState,
  editingTab,
} from "@/components/creator-editing/editing-queue-format";
import {
  editorHoldReason,
  hasUnacceptedEdit,
  isOutAtEditor,
} from "@/lib/posts/editor-hold";
import {
  EDITOR_VIDEO_UPLOAD_BASE,
  VIDEO_UPLOAD_BASE,
} from "@/lib/upload/video-upload";
import { CREATOR_SELF_SCOPED_API_ROUTES } from "@/lib/creator/api-prefixes";

const NOW = new Date("2026-08-25T16:00:00.000Z");
const EDITOR = "editor-1";
import { startDeadlinePatch, finishDeadlinePatch } from "@/lib/editor/deadlines";

const RAW = "vid-raw";
const CUT_1 = "vid-cut-1";
const CUT_2 = "vid-cut-2";
const CUT_3 = "vid-cut-3";

interface Row {
  creativePhase: string;
  editorState: string;
  hasVideo: boolean;
  videoId: string | null;
  editedVideoId: string | null;
  editorDeliveredAt: string | Date | null;
  editRevisionCount: number;
  editStartedAt: Date | null;
  editDoneAt: Date | null;
  editedByUserId: string | null;
  editNetMs: number;
  editBreakCount: number;
  footageApprovedAt: Date | null;
  editAssetCount: number;
  status: string;
}

function filming(over: Partial<Row> = {}): Row {
  return {
    creativePhase: "FILMING",
    editorState: "NOT_STARTED",
    hasVideo: true,
    videoId: RAW,
    editedVideoId: null,
    editorDeliveredAt: null,
    editRevisionCount: 0,
    editStartedAt: null,
    editDoneAt: null,
    editedByUserId: null,
    editNetMs: 0,
    editBreakCount: 0,
    footageApprovedAt: null,
    editAssetCount: 0,
    status: "SCHEDULED",
    ...over,
  };
}

function applyFootage(row: Row, action: "HAND_OFF" | "REQUEST_REVISION"): Row {
  const plan = planFootageTransition(row, action, NOW);
  if (!plan.ok) throw new Error(plan.message);
  const next: Row = { ...row, ...plan.patch };
  if (plan.clearFootageApproved) next.footageApprovedAt = null;
  if (action === "REQUEST_REVISION" && row.editedVideoId) {
    // THE REMAKE UNHOOK. planFootageTransition is pure and must not write
    // video pointers (lib/footage/__tests__/workflow.test.ts). The PATCH
    // route clears them so the next round cannot publish the rejected cut,
    // and so resolveEditingState cannot keep filing the job as DELIVERED.
    next.editedVideoId = null;
    next.editorDeliveredAt = null;
    if (row.videoId === row.editedVideoId) next.videoId = null;
  }
  return next;
}

function applyEditor(
  row: Row,
  action: "START" | "FINISH",
  deliveredVideoId?: string,
): Row {
  const plan = planEditorTransition(row, action, {
    now: NOW,
    editorUserId: EDITOR,
  });
  if (!plan.ok) throw new Error(plan.message);
  if (plan.idempotent) return row;
  const next: Row = { ...row, ...plan.patch };
  Object.assign(next, action === "FINISH" ? finishDeadlinePatch() : startDeadlinePatch(NOW));
  if (action === "FINISH" && deliveredVideoId) {
    next.editedVideoId = deliveredVideoId;
    next.editorDeliveredAt = NOW;
  }
  return next;
}

describe("creator ↔ editor round trip", () => {
  it("one video: send → start → deliver → retrieve → revise → deliver again → revise again", () => {
    let row = filming({ videoId: RAW, hasVideo: true, editAssetCount: 0 });

    row = applyFootage(row, "HAND_OFF");
    expect(row.creativePhase).toBe("EDITING");
    expect(row.editorState).toBe("NOT_STARTED");
    expect(row.editRevisionCount).toBe(0);
    expect(resolveEditingState(row)).toBe("AWAITING_EDITOR");
    expect(isOutAtEditor(row)).toBe(true);
    expect(editorHoldReason(row)).not.toBeNull();

    row = applyEditor(row, "START");
    expect(resolveEditingState(row)).toBe("EDITOR_WORKING");

    row = applyEditor(row, "FINISH", CUT_1);
    expect(row.creativePhase).toBe("FEEDBACK");
    expect(row.editedVideoId).toBe(CUT_1);
    expect(resolveEditingState(row)).toBe("DELIVERED");
    expect(editingTab("DELIVERED")).toBe("IN_PROGRESS");
    expect(hasUnacceptedEdit(row)).toBe(true);

    const round1 = revisionEventCreateData({
      scheduledPostId: "post-1",
      source: "CREATOR",
      requestedByUserId: "creator-1",
      brandId: null,
      currentEditRevisionCount: row.editRevisionCount,
      supersededVideoId: row.editedVideoId,
    });
    expect(round1.revisionNumber).toBe(1);
    expect(round1.supersededVideoId).toBe(CUT_1);

    row = applyFootage(row, "REQUEST_REVISION");
    expect(row.creativePhase).toBe("EDITING");
    expect(row.editorState).toBe("NOT_STARTED");
    expect(row.editRevisionCount).toBe(1);
    expect(row.editedVideoId).toBeNull();
    expect(resolveEditingState(row)).toBe("REVISING");
    expect(hasUnacceptedEdit(row)).toBe(false);
    expect(isOutAtEditor(row)).toBe(true);

    row = applyEditor(row, "START");
    row = applyEditor(row, "FINISH", CUT_2);
    expect(row.editedVideoId).toBe(CUT_2);
    expect(resolveEditingState(row)).toBe("DELIVERED");
    expect(row.editedVideoId).not.toBe(CUT_1);

    const round2 = revisionEventCreateData({
      scheduledPostId: "post-1",
      source: "CREATOR",
      requestedByUserId: "creator-1",
      brandId: null,
      currentEditRevisionCount: row.editRevisionCount,
      supersededVideoId: row.editedVideoId,
    });
    expect(round2.revisionNumber).toBe(2);
    expect(round2.supersededVideoId).toBe(CUT_2);

    row = applyFootage(row, "REQUEST_REVISION");
    expect(resolveEditingState(row)).toBe("REVISING");
    expect(row.editRevisionCount).toBe(2);

    row = applyEditor(row, "START");
    row = applyEditor(row, "FINISH", CUT_3);
    expect(row.editedVideoId).toBe(CUT_3);
    expect(resolveEditingState(row)).toBe("DELIVERED");
  });

  it("clips-only send (no videoId) is the same job as a single-video send", () => {
    const clipsOnly = filming({
      videoId: null,
      hasVideo: true,
      editAssetCount: 4,
    });
    const sent = applyFootage(clipsOnly, "HAND_OFF");
    expect(sent.creativePhase).toBe("EDITING");
    expect(resolveEditingState(sent)).toBe("AWAITING_EDITOR");
  });

  it("empty media cannot be handed off", () => {
    const empty = filming({ videoId: null, hasVideo: false, editAssetCount: 0 });
    const plan = planFootageTransition(empty, "HAND_OFF", NOW);
    expect(plan.ok).toBe(false);
    if (!plan.ok) {
      expect(plan.status).toBe(409);
      expect(plan.message).toMatch(/clips/i);
    }
  });

  it("leaving the rejected cut on the row would LIE as DELIVERED during a revision", () => {
    const delivered = filming({
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      videoId: RAW,
      editedVideoId: CUT_1,
      editorDeliveredAt: NOW,
      editRevisionCount: 0,
    });
    const plan = planFootageTransition(delivered, "REQUEST_REVISION", NOW);
    expect(plan.ok).toBe(true);
    const lying: Row = { ...delivered, ...(plan.ok ? plan.patch : {}) };
    expect(lying.editedVideoId).toBe(CUT_1);
    expect(resolveEditingState(lying)).toBe("DELIVERED");
    const honest = applyFootage(delivered, "REQUEST_REVISION");
    expect(honest.editedVideoId).toBeNull();
    expect(resolveEditingState(honest)).toBe("REVISING");
  });

  it("a file-less FINISH is not a retrieved cut — Drive path stays EDITOR_FINISHED", () => {
    let row = applyFootage(filming(), "HAND_OFF");
    row = applyEditor(row, "START");
    row = applyEditor(row, "FINISH");
    expect(row.editedVideoId).toBeNull();
    expect(resolveEditingState(row)).toBe("EDITOR_FINISHED");
    expect(hasUnacceptedEdit(row)).toBe(false);
  });

  it("two jobs cannot share a state machine — each post is its own row", () => {
    const a = applyEditor(
      applyFootage(filming({ videoId: "raw-a" }), "HAND_OFF"),
      "START",
    );
    const b = applyFootage(filming({ videoId: "raw-b" }), "HAND_OFF");
    const aDone = applyEditor(a, "FINISH", "cut-a");
    expect(aDone.editedVideoId).toBe("cut-a");
    expect(b.editedVideoId).toBeNull();
    expect(resolveEditingState(aDone)).toBe("DELIVERED");
    expect(resolveEditingState(b)).toBe("AWAITING_EDITOR");
  });

  it("the editor upload mount is not the creator multipart path", () => {
    expect(EDITOR_VIDEO_UPLOAD_BASE).toBe("/api/editor/videos");
    expect(VIDEO_UPLOAD_BASE).toBe("/api/videos");
    expect(EDITOR_VIDEO_UPLOAD_BASE).not.toBe(VIDEO_UPLOAD_BASE);
    // Dual-account staff uploading as a creator use the creator multipart
    // allowlist; editors delivering a cut stay on /api/editor/videos.
    expect(CREATOR_SELF_SCOPED_API_ROUTES).toEqual(
      expect.arrayContaining([
        "/api/videos/multipart/create",
        "/api/videos/multipart/complete",
        "/api/videos/multipart/abort",
      ]),
    );
  });
});
