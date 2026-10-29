/**
 * The submit refusal maps the server's MONTHLY_EDIT_LIMIT 402 to the one buy
 * action (2026-10-23). Nothing else gets a buy button.
 */
import { describe, expect, it } from "vitest";
import { editorSubmitRefusal } from "@/lib/editor/submit-refusal";

const MESSAGE = "This month's edits are used. Buy a credit pack for more.";

describe("editorSubmitRefusal", () => {
  it("MONTHLY_EDIT_LIMIT: keeps the server's sentence, offers the buy action, discards the staged upload", () => {
    const r = editorSubmitRefusal({ reason: "MONTHLY_EDIT_LIMIT", error: MESSAGE });
    expect(r.message).toBe(MESSAGE);
    expect(r.buyCredits).toBe(true);
    expect(r.discarded).toBe(true);
    expect(r.action).toBeNull();
  });

  it("INSUFFICIENT_CREDITS keeps its buy action", () => {
    const r = editorSubmitRefusal({ reason: "INSUFFICIENT_CREDITS", error: "Not enough credits." });
    expect(r.buyCredits).toBe(true);
  });

  it("a plan refusal is an upgrade, never a buy", () => {
    const r = editorSubmitRefusal({ reason: "PLAN_NOT_ELIGIBLE", error: "Pro and Max." });
    expect(r.buyCredits).toBe(false);
    expect(r.action).not.toBeNull();
  });

  it("an unknown failure offers no buy action", () => {
    expect(editorSubmitRefusal(null).buyCredits).toBe(false);
    expect(editorSubmitRefusal({ reason: "FILE_TOO_LARGE" }).buyCredits).toBe(false);
  });
});
