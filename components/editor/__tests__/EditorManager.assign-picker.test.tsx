// @vitest-environment jsdom
/**
 * EditorManager's "Assign a student…" action picker, the app's standard
 * dropdown since the owner's 2026-10-29 ruling ("the ui need to match").
 * Controlled at "", so it snaps back after every pick. The server keeps
 * listing the same student, and a SECOND pick of that student must still fire:
 * a trigger left on the picked value would swallow it (Radix reports changes
 * only).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { pickOption, selectedText } from "@/__tests__/helpers/select-field";
import { EditorManager } from "@/components/editor/EditorManager";

const ASSIGN = "/api/brand/team/editor-assignments";
const DATA = {
  editors: [{ userId: "ed-1", name: "Eddie Editor", email: "ed@example.com" }],
  students: [
    { userId: "s-1", name: "Jo Student", email: "jo@example.com", preferredEditorUserId: null },
    { userId: "s-2", name: "Kim Student", email: "kim@example.com", preferredEditorUserId: null },
  ],
  assignments: [],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("EditorManager assign picker", () => {
  it("assigns on pick, snaps back to the placeholder, and fires again for the same student", async () => {
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = init?.method === "POST" ? { ok: true } : DATA;
      return { ok: true, status: 200, json: async () => body } as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<EditorManager hideInvite hidePreferences />);
    const posts = () =>
      fetchMock.mock.calls.filter(
        ([u, init]) => String(u) === ASSIGN && (init as RequestInit | undefined)?.method === "POST",
      );

    for (const n of [1, 2]) {
      const picker = await screen.findByRole("combobox", { name: "Assign a student…" });
      await waitFor(() => expect(picker).not.toBeDisabled());
      expect(selectedText(picker)).toBe("Assign a student…");
      await pickOption(picker, "Jo Student");
      await waitFor(() => expect(posts()).toHaveLength(n));
      expect(JSON.parse(String((posts()[n - 1][1] as RequestInit).body))).toEqual({
        editorUserId: "ed-1",
        creatorUserId: "s-1",
      });
      await waitFor(() =>
        expect(
          selectedText(screen.getByRole("combobox", { name: "Assign a student…" })),
        ).toBe("Assign a student…"),
      );
    }
  });
});
