import { describe, it, expect } from "vitest";
import {
  SEND_CLIPS_FALLBACK_LABEL,
  sendClipsToEditorLabel,
} from "@/lib/editor/send-clips-copy";

describe("sendClipsToEditorLabel", () => {
  it("uses the assigned editor's name", () => {
    expect(sendClipsToEditorLabel("Sam")).toBe("Send clips to Sam");
  });

  it("falls back when the name is missing", () => {
    expect(sendClipsToEditorLabel(null)).toBe(SEND_CLIPS_FALLBACK_LABEL);
    expect(sendClipsToEditorLabel("  ")).toBe(SEND_CLIPS_FALLBACK_LABEL);
    expect(sendClipsToEditorLabel(undefined)).toBe(SEND_CLIPS_FALLBACK_LABEL);
  });

  it("trims the name", () => {
    expect(sendClipsToEditorLabel("  Jordan  ")).toBe("Send clips to Jordan");
  });
});
