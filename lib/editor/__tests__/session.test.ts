import { describe, it, expect } from "vitest";
import {
  hasEditorMembership,
  hasHeadEditorMembership,
  sessionIsEditor,
  sessionIsHeadEditor,
} from "@/lib/editor/session";

describe("editor session helpers", () => {
  it("treats EDITOR and HEAD_EDITOR as editor staff", () => {
    expect(hasEditorMembership([{ role: "EDITOR" }])).toBe(true);
    expect(hasEditorMembership([{ role: "HEAD_EDITOR" }])).toBe(true);
    expect(hasEditorMembership([{ role: "VA" }])).toBe(false);
  });

  it("detects head editor separately", () => {
    expect(hasHeadEditorMembership([{ role: "HEAD_EDITOR" }])).toBe(true);
    expect(hasHeadEditorMembership([{ role: "EDITOR" }])).toBe(false);
  });

  it("sessionIsEditor includes head editor", () => {
    expect(sessionIsEditor({ teamMemberships: [{ role: "HEAD_EDITOR" }] })).toBe(true);
    expect(sessionIsHeadEditor({ teamMemberships: [{ role: "HEAD_EDITOR" }] })).toBe(true);
    expect(sessionIsHeadEditor({ teamMemberships: [{ role: "EDITOR" }] })).toBe(false);
  });

  it("brand org accounts are never editors", () => {
    expect(sessionIsEditor({ role: "BRAND", teamMemberships: [{ role: "EDITOR" }] })).toBe(false);
  });
});
