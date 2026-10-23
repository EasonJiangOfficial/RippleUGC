// @vitest-environment jsdom
/**
 * The One video rail: a NAMED editor gets the creator's note too. It used to
 * render and send only for Ripple's pool.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

const NAMED = {
  orgs: [],
  sendClips: {
    allowed: true,
    hasAssignedEditor: true,
    poolEligible: false,
    editors: [{ userId: "u-sam", name: "Sam" }],
    editorName: "Sam",
    defaultEditorUserId: "u-sam",
    label: "Send clips to Sam",
  },
  autoEditing: { enabled: true },
};

const wrap = (ui: ReactNode) => (
  <ToastProvider>
    <SendClipsAccessProvider>{ui}</SendClipsAccessProvider>
  </ToastProvider>
);

const patchBody = () => {
  const call = vi.mocked(fetch).mock.calls.find(
    ([url, init]) => String(url) === "/api/posts/p1" && init?.method === "PATCH",
  );
  return call ? (JSON.parse(String(call[1]?.body)) as Record<string, unknown>) : null;
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/api/creator/editors")) return { ok: true, json: async () => NAMED };
      if (u.includes("/api/posts/") && init?.method === "PATCH") {
        return { ok: true, json: async () => ({ creativePhase: "EDITING" }) };
      }
      return { ok: true, json: async () => ({ metered: false }) };
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("One video, named editor", () => {
  it("renders the note, and sends it trimmed as handOffNotes", async () => {
    render(wrap(<SendClipsToEditorButton postId="p1" referenceVideoId="reference-1" creativePhase="FILMING" hasVideo size="panel" />));
    const note = await screen.findByLabelText("Notes for your editor (optional)");
    expect(note).toHaveAttribute("maxLength", "5000");
    expect(note).toHaveAttribute(
      "placeholder",
      "Anything your editor should know: the hook, pacing, music, what to cut.",
    );
    await userEvent.type(note, "  Keep the first shot.  ");
    await userEvent.click(screen.getByRole("button", { name: "Send clips to Sam" }));
    await waitFor(() => expect(patchBody()).not.toBeNull());
    expect(patchBody()).toEqual({
      footageAction: "HAND_OFF",
      handOffNotes: "Keep the first shot.",
      handOffEditorUserId: "u-sam",
    });
  });

  it("sends no handOffNotes key when the note is blank", async () => {
    render(wrap(<SendClipsToEditorButton postId="p1" referenceVideoId="reference-1" creativePhase="FILMING" hasVideo size="panel" />));
    await userEvent.type(await screen.findByLabelText("Notes for your editor (optional)"), "   ");
    await userEvent.click(screen.getByRole("button", { name: "Send clips to Sam" }));
    await waitFor(() => expect(patchBody()).not.toBeNull());
    expect(patchBody()).toEqual({ footageAction: "HAND_OFF", handOffEditorUserId: "u-sam" });
  });

  it("shows the counter only near the limit", async () => {
    render(wrap(<SendClipsToEditorButton postId="p1" referenceVideoId="reference-1" creativePhase="FILMING" hasVideo size="panel" />));
    const note = await screen.findByLabelText("Notes for your editor (optional)");
    expect(screen.queryByTestId("send-clips-note-count")).toBeNull();
    await userEvent.click(note);
    await userEvent.paste("x".repeat(4600));
    expect(screen.getByTestId("send-clips-note-count")).toHaveTextContent("4600/5000");
  });
});
