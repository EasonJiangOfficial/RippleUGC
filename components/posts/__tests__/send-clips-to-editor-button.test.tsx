// @vitest-environment jsdom
/**
 * SendClipsToEditorButton — HAND_OFF control copy + gate.
 * Surfaces: planner rows, New video upload, post slideout.
 * Owner: "Send clips to {Name}" or "Upload clips to your editor".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

function wrap(ui: ReactNode) {
  return (
    <ToastProvider>
      <SendClipsAccessProvider>{ui}</SendClipsAccessProvider>
    </ToastProvider>
  );
}

describe("SendClipsToEditorButton", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        if (u.includes("/api/creator/editors")) {
          return {
            ok: true,
            json: async () => ({
              orgs: [],
              sendClips: {
                allowed: true,
                hasAssignedEditor: true,
                editorName: "Sam",
                label: "Send clips to Sam",
              },
            }),
          };
        }
        if (u.includes("/api/posts/") && init?.method === "PATCH") {
          return {
            ok: true,
            json: async () => ({
              creativePhase: "EDITING",
              editorState: "NOT_STARTED",
            }),
          };
        }
        return { ok: true, json: async () => ({}) };
      }),
    );
  });

  it("names the assigned editor", async () => {
    render(
      wrap(
        <SendClipsToEditorButton
          postId="p1"
          creativePhase="FILMING"
          hasVideo
        />,
      ),
    );
    expect(await screen.findByRole("button", { name: "Send clips to Sam" })).toBeTruthy();
  });

  it("warns beside the pool output count that separate finished videos need separate outputs", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL) => String(url).includes("/api/creator/editors")
      ? { ok: true, json: async () => ({ orgs: [], sendClips: { allowed: true, hasAssignedEditor: false, editorName: null, label: "Send to Ripple editors", poolEligible: true } }) }
      : { ok: true, json: async () => ({ metered: true, editCostCredits: 4, balanceCredits: 48 }) }));
    render(wrap(<SendClipsToEditorButton postId="p1" creativePhase="FILMING" hasVideo size="panel" />));
    expect(await screen.findByLabelText("Finished videos requested")).toBeTruthy();
    expect(screen.getByTestId("send-clips-output-warning").textContent).toContain("do not request them as one output");
  });

  it("POSTs HAND_OFF on the existing footage path", async () => {
    render(
      wrap(
        <SendClipsToEditorButton
          postId="p1"
          creativePhase="FILMING"
          hasVideo
        />,
      ),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Send clips to Sam" }),
    );
    await waitFor(() => {
      const calls = vi.mocked(fetch).mock.calls.filter(
        ([url, init]) =>
          String(url).includes("/api/posts/p1") &&
          (init as RequestInit | undefined)?.method === "PATCH",
      );
      expect(calls.length).toBeGreaterThan(0);
      const body = JSON.parse(String((calls[0][1] as RequestInit).body));
      expect(body.footageAction).toBe("HAND_OFF");
    });
  });
});
