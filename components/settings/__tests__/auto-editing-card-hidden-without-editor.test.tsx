// @vitest-environment jsdom
/**
 * The Auto editing settings card is HIDDEN without an assigned editor.
 *
 * Owner, 2026-08-21: *"make sure if theres no editors assigned to creators htey
 * dont see a place to submit clips for videos to be edited across all
 * surfaces"*. This card used to render a live toggle plus the note *"You have
 * no editor assigned yet, so there is nothing to hand off either way"* — a
 * settings row for a feature with no surface left, which is exactly the hollow
 * shell "dont see" rules out.
 *
 * A creator WITH an editor must be unaffected, which is the other half of this.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { AutoEditingCard } from "@/components/settings/AutoEditingCard";
import { ToastProvider } from "@/lib/toast-context";

function stubServer(hasAssignedEditor: boolean) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.includes("/api/creator/editors")) {
        return {
          ok: true,
          json: async () => ({
            orgs: [],
            sendClips: {
              // `canUseEditing` reads the assignment and nothing else since
              // 2026-08-21, so these two can no longer disagree.
              allowed: hasAssignedEditor,
              hasAssignedEditor,
              editorName: hasAssignedEditor ? "Sam" : null,
              label: hasAssignedEditor
                ? "Send clips to Sam"
                : "Upload clips to your editor",
              editors: [],
              defaultEditorUserId: null,
            },
            autoEditing: { enabled: true },
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    }),
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("AutoEditingCard", () => {
  it("renders NOTHING for a creator with no assigned editor (2026-08-21)", async () => {
    stubServer(false);
    render(
      <ToastProvider>
        <AutoEditingCard autoEditingEnabled />
      </ToastProvider>,
    );
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await waitFor(() => {
      expect(screen.queryByTestId("auto-editing-card")).toBeNull();
    });
    expect(screen.queryByTestId("auto-editing-toggle")).toBeNull();
    // The note that used to stand in for the missing feature is gone too.
    expect(screen.queryByTestId("auto-editing-no-editor-note")).toBeNull();
    expect(screen.queryByText(/no editor assigned yet/i)).toBeNull();
  });

  it("is unchanged for a creator WITH an assigned editor", async () => {
    stubServer(true);
    render(
      <ToastProvider>
        <AutoEditingCard autoEditingEnabled />
      </ToastProvider>,
    );
    expect(await screen.findByTestId("auto-editing-card")).toBeTruthy();
    expect(await screen.findByTestId("auto-editing-toggle")).toBeTruthy();
  });
});
