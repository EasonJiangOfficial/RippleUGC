import { describe, it, expect } from "vitest";
import { isUndoDeleteShortcut } from "@/lib/planner/undo-shortcut";

function keyEvent(overrides: Partial<Parameters<typeof isUndoDeleteShortcut>[0]> = {}) {
  return {
    key: "z",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    target: null,
    ...overrides,
  };
}

describe("isUndoDeleteShortcut", () => {
  it.each([undefined, null, 90])("ignores an event with invalid key %s", (key) => {
    expect(isUndoDeleteShortcut(keyEvent({ key: key as unknown as string, metaKey: true }))).toBe(false);
  });

  it("Cmd+Z (metaKey) with no target is the undo shortcut", () => {
    expect(isUndoDeleteShortcut(keyEvent({ metaKey: true }))).toBe(true);
  });

  it("Ctrl+Z (ctrlKey) is also the undo shortcut (non-Mac)", () => {
    expect(isUndoDeleteShortcut(keyEvent({ ctrlKey: true }))).toBe(true);
  });

  it("is case-insensitive on the key", () => {
    expect(isUndoDeleteShortcut(keyEvent({ key: "Z", metaKey: true }))).toBe(
      true,
    );
  });

  it("a bare Z with no modifier is not the shortcut", () => {
    expect(isUndoDeleteShortcut(keyEvent())).toBe(false);
  });

  it("a different key with Cmd held is not the shortcut", () => {
    expect(
      isUndoDeleteShortcut(keyEvent({ key: "x", metaKey: true })),
    ).toBe(false);
  });

  it("Cmd+Shift+Z is left alone (reserved for a future redo)", () => {
    expect(
      isUndoDeleteShortcut(keyEvent({ metaKey: true, shiftKey: true })),
    ).toBe(false);
  });

  it("does NOT fire when the event target is an <input>", () => {
    expect(
      isUndoDeleteShortcut(
        keyEvent({ metaKey: true, target: { tagName: "INPUT" } }),
      ),
    ).toBe(false);
  });

  it("does NOT fire when the event target is a <textarea>", () => {
    expect(
      isUndoDeleteShortcut(
        keyEvent({ metaKey: true, target: { tagName: "TEXTAREA" } }),
      ),
    ).toBe(false);
  });

  it("does NOT fire when the event target is contenteditable", () => {
    expect(
      isUndoDeleteShortcut(
        keyEvent({
          metaKey: true,
          target: { tagName: "DIV", isContentEditable: true },
        }),
      ),
    ).toBe(false);
  });

  it("still fires for a non-text-editing target, e.g. the document body", () => {
    expect(
      isUndoDeleteShortcut(
        keyEvent({ metaKey: true, target: { tagName: "BODY" } }),
      ),
    ).toBe(true);
  });
});
