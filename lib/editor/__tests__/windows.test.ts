import { describe, expect, it } from "vitest";
import { EDITOR_CLAIM_WINDOW_NOTE, EDITOR_DELIVERY_PROMISE } from "@/lib/editor/windows";

describe("editor window sentences", () => {
  it("the claim-window note carries no credit clause (2026-10-23)", () => {
    expect(EDITOR_CLAIM_WINDOW_NOTE).toBe("If no editor takes it within 24 hours, it is cancelled.");
    expect(EDITOR_CLAIM_WINDOW_NOTE).not.toMatch(/credit|refund/i);
  });

  it("the delivery promise is unchanged", () => {
    expect(EDITOR_DELIVERY_PROMISE).toBe(
      "Once an editor takes your job, the finished video comes back within 24 hours.",
    );
  });
});
