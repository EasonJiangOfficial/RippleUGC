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
});
