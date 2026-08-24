/**
 * Whose name goes in the greeting during a preview.
 *
 * `rc_preview_role` caps the owner's `teamRole` but never swaps the session
 * user, so a workspace dashboard rendered under a preview shows the previewed
 * seat's DATA next to the owner's NAME — "Good evening, Ripple" over an
 * editor's queue. An org leader reported that page as wrong. One person's work
 * must never appear under another person's name.
 */
import { describe, it, expect } from "vitest";
import {
  greetingNameForPreview,
  type PreviewRoleStatus,
} from "@/lib/org/use-preview-role-status";

const OFF: PreviewRoleStatus = {
  previewing: false,
  role: null,
  name: null,
  home: null,
};

describe("greetingNameForPreview", () => {
  it("names the PREVIEWED member while a preview is live", () => {
    expect(
      greetingNameForPreview(
        { previewing: true, role: "EDITOR", name: "Jomar", home: null },
        "Ripple",
        "Editor",
      ),
    ).toBe("Jomar");
  });

  it("names the signed-in user when no preview is running", () => {
    expect(greetingNameForPreview(OFF, "Ripple", "Editor")).toBe("Ripple");
  });

  it("does not swap in a nameless preview", () => {
    expect(
      greetingNameForPreview(
        { previewing: true, role: "VA", name: null, home: null },
        "Ripple",
        "VA",
      ),
    ).toBe("Ripple");
  });

  it("falls back to the role label rather than rendering empty", () => {
    expect(greetingNameForPreview(OFF, null, "Editor")).toBe("Editor");
  });
});
