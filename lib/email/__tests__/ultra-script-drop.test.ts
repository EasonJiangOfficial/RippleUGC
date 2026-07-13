import { describe, it, expect } from "vitest";
import {
  buildUltraScriptDropEmail,
  ultraScriptDropMessageKey,
} from "@/lib/email/ultra-script-drop";

describe("ultra script-drop email", () => {
  it("builds a plural subject and stable message key", () => {
    const { subject, html } = buildUltraScriptDropEmail({
      creatorName: "Alex Creator",
      campaignName: "Frase",
      scriptCount: 2,
    });
    expect(subject).toContain("2 new scripts");
    expect(subject).toContain("Frase");
    expect(html).toContain("Open your planner");
    expect(ultraScriptDropMessageKey("u1", "c1", "20260706")).toBe(
      "ultra-script-drop:u1:c1:20260706",
    );
  });

  // Ultra viral-script P3 — "today's format" copy line.
  describe("format copy (P3)", () => {
    it("adds a \"today's format\" line when formatName is provided", () => {
      const { html } = buildUltraScriptDropEmail({
        creatorName: "Alex Creator",
        campaignName: "Frase",
        scriptCount: 1,
        formatName: "POV Hook",
      });
      expect(html).toContain("Today's format:");
      expect(html).toContain("POV Hook");
    });

    it("omits the format line entirely when formatName is null", () => {
      const { html } = buildUltraScriptDropEmail({
        creatorName: "Alex Creator",
        campaignName: "Frase",
        scriptCount: 1,
        formatName: null,
      });
      expect(html).not.toContain("Today's format:");
    });

    it("omits the format line entirely when formatName is omitted (unchanged from pre-P3 callers)", () => {
      const { html, subject } = buildUltraScriptDropEmail({
        creatorName: "Alex Creator",
        campaignName: "Frase",
        scriptCount: 3,
      });
      expect(html).not.toContain("Today's format:");
      // Byte-identical to the pre-P3 template otherwise.
      expect(subject).toBe("3 new scripts ready — Frase");
      expect(html).toContain("Open your planner");
    });

    it("escapes the format name (no raw HTML injection from an admin-authored format name)", () => {
      const { html } = buildUltraScriptDropEmail({
        creatorName: "Alex Creator",
        campaignName: "Frase",
        scriptCount: 1,
        formatName: "<script>alert(1)</script>",
      });
      expect(html).not.toContain("<script>alert(1)</script>");
      expect(html).toContain("&lt;script&gt;");
    });

    it("MUTATION SMOKE: an empty-string formatName does not render the line (falsy gate)", () => {
      const { html } = buildUltraScriptDropEmail({
        creatorName: "Alex Creator",
        campaignName: "Frase",
        scriptCount: 1,
        formatName: "",
      });
      expect(html).not.toContain("Today's format:");
    });
  });
});
