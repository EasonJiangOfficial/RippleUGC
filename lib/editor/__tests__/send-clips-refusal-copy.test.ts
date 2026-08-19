/**
 * The refusal is a SENTENCE, not an absence.
 *
 * "Renders nothing" has shipped twice in this area — #1337 (the loading
 * sentinel blanked every surface outside the provider) and the plan-flow
 * slide-out (`hasVideo` blanked it for every planned row). Both looked like
 * "the feature is missing" to the owner. These pin that every refusal has
 * words a creator can act on, and that the label keeps its spaces.
 */
import { describe, it, expect } from "vitest";
import {
  SEND_CLIPS_FALLBACK_LABEL,
  SEND_CLIPS_NO_EDITOR_REASON,
  SEND_CLIPS_NO_VIDEO_REASON,
  sendClipsRefusalReason,
  sendClipsToEditorLabel,
} from "@/lib/editor/send-clips-copy";

describe("sendClipsRefusalReason", () => {
  it("no editor assigned wins over no video — it is the blocker to act on", () => {
    expect(
      sendClipsRefusalReason({ hasAssignedEditor: false, hasVideo: false }),
    ).toBe(SEND_CLIPS_NO_EDITOR_REASON);
    expect(
      sendClipsRefusalReason({ hasAssignedEditor: false, hasVideo: true }),
    ).toBe(SEND_CLIPS_NO_EDITOR_REASON);
  });

  it("an editor but no clips: says attach them first (the plan-flow state)", () => {
    expect(
      sendClipsRefusalReason({ hasAssignedEditor: true, hasVideo: false }),
    ).toBe(SEND_CLIPS_NO_VIDEO_REASON);
  });

  it("editor + clips: no refusal at all", () => {
    expect(
      sendClipsRefusalReason({ hasAssignedEditor: true, hasVideo: true }),
    ).toBeNull();
  });

  it("every refusal is an actionable sentence, never a bare word", () => {
    for (const reason of [
      SEND_CLIPS_NO_EDITOR_REASON,
      SEND_CLIPS_NO_VIDEO_REASON,
    ]) {
      expect(reason.length).toBeGreaterThan(20);
      // Tells the creator what to DO, not just that they cannot.
      expect(reason).toMatch(/ask|attach/i);
    }
  });
});

describe("the label keeps its spaces", () => {
  it('names the editor as "Send clips to Priya", never "clips toPriya"', () => {
    const label = sendClipsToEditorLabel("Priya");
    expect(label).toBe("Send clips to Priya");
    expect(label).not.toMatch(/to\S/);
  });

  it("falls back without an editor name", () => {
    expect(sendClipsToEditorLabel(null)).toBe(SEND_CLIPS_FALLBACK_LABEL);
    expect(sendClipsToEditorLabel("   ")).toBe(SEND_CLIPS_FALLBACK_LABEL);
  });
});
