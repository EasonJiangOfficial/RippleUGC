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

const startCreditTopup = vi.fn(async () => ({ ok: true as const }));
vi.mock("@/components/credits/start-topup", () => ({
  startCreditTopup: (...a: unknown[]) => (startCreditTopup as (...x: unknown[]) => unknown)(...a),
}));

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
          referenceVideoId="ref-1"
          postId="p1"
          creativePhase="FILMING"
          hasVideo
        />,
      ),
    );
    expect(await screen.findByRole("button", { name: "Send clips to Sam" })).toBeTruthy();
  });

  it("asks for no output count on the single rail — several videos is the Several tab", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL) => String(url).includes("/api/creator/editors")
      ? { ok: true, json: async () => ({ orgs: [], sendClips: { allowed: true, hasAssignedEditor: false, editorName: null, label: "Send to Ripple editors", poolEligible: true } }) }
      : { ok: true, json: async () => ({ metered: true, editCostCredits: 4, balanceCredits: 48 }) }));
    render(wrap(<SendClipsToEditorButton referenceVideoId="ref-1" postId="p1" creativePhase="FILMING" hasVideo size="panel" />));
    expect(await screen.findByTestId("send-clips-to-editor")).toBeTruthy();
    expect(screen.queryByLabelText("Finished videos requested")).toBeNull();
    expect(screen.queryByTestId("send-clips-output-warning")).toBeNull();
  });

  it("POSTs HAND_OFF on the existing footage path", async () => {
    render(
      wrap(
        <SendClipsToEditorButton
          referenceVideoId="ref-1"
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

  it.each([undefined, null, "", "  "])("blocks missing reference %s even with a pre-send callback", async (referenceVideoId) => {
    const beforeHandOff = vi.fn(async () => null);
    const ensurePostId = vi.fn(async () => "p1");
    render(wrap(<SendClipsToEditorButton postId={null} referenceVideoId={referenceVideoId} ensurePostId={ensurePostId} beforeHandOff={beforeHandOff} hasVideo size="panel" />));
    const button = await screen.findByTestId("send-clips-to-editor");
    expect(button).toBeDisabled();
    expect(screen.getByTestId("send-clips-reference-missing")).toBeVisible();
    await userEvent.click(button);
    expect(ensurePostId).not.toHaveBeenCalled();
    expect(beforeHandOff).not.toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(0);
  });

  it("opens the reference picker while Send remains disabled", async () => {
    const onChooseReference = vi.fn();
    render(wrap(<SendClipsToEditorButton postId="p1" hasVideo size="panel" onChooseReference={onChooseReference} />));
    await screen.findByTestId("send-clips-to-editor");
    await userEvent.click(screen.getByRole("button", { name: "Choose a reference video" }));
    expect(onChooseReference).toHaveBeenCalledOnce();
    expect(screen.getByTestId("send-clips-to-editor")).toBeDisabled();
  });

  describe("pool send (2026-10-23): editing is included, so no standing price", () => {
    const POOL_ACCESS = {
      orgs: [],
      sendClips: { allowed: true, hasAssignedEditor: false, editorName: null, label: "Send to Ripple editors", poolEligible: true },
    };

    function serve(handOff: { ok: boolean; status?: number; body: unknown }) {
      vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        if (u.includes("/api/creator/editors")) return { ok: true, json: async () => POOL_ACCESS };
        if (u.includes("/api/posts/") && init?.method === "PATCH") {
          return { ok: handOff.ok, status: handOff.status ?? 200, json: async () => handOff.body };
        }
        // A metered balance on the wire must NOT leak a price onto the button.
        return { ok: true, json: async () => ({ metered: true, editCostCredits: 4, balanceCredits: 48 }) };
      }));
    }

    it("the pool button carries no credit suffix and there is no cost note", async () => {
      serve({ ok: true, body: { creativePhase: "NOT_STARTED" } });
      render(wrap(<SendClipsToEditorButton referenceVideoId="ref-1" postId="p1" creativePhase="FILMING" hasVideo size="panel" />));
      const button = await screen.findByTestId("send-clips-to-editor");
      expect(button.textContent).toBe("Send clips to Ripple editors");
      expect(screen.queryByTestId("send-clips-cost")).toBeNull();
      expect(screen.queryByTestId("send-clips-buy-credits")).toBeNull();
    });

    it("a MONTHLY_EDIT_LIMIT refusal shows the server's sentence and the buy button", async () => {
      serve({
        ok: false,
        status: 402,
        body: { reason: "MONTHLY_EDIT_LIMIT", error: "This month's edits are used. Buy a credit pack for more." },
      });
      render(wrap(<SendClipsToEditorButton referenceVideoId="ref-1" postId="p1" creativePhase="FILMING" hasVideo size="panel" />));
      await userEvent.click(await screen.findByTestId("send-clips-to-editor"));
      expect(await screen.findByText("This month's edits are used. Buy a credit pack for more.")).toBeTruthy();
      startCreditTopup.mockClear();
      await userEvent.click(screen.getByTestId("send-clips-buy-credits"));
      expect(startCreditTopup).toHaveBeenCalledWith("create");
    });

    it("any other refusal has no buy button", async () => {
      serve({ ok: false, status: 400, body: { error: "Couldn't send clips." } });
      render(wrap(<SendClipsToEditorButton referenceVideoId="ref-1" postId="p1" creativePhase="FILMING" hasVideo size="panel" />));
      await userEvent.click(await screen.findByTestId("send-clips-to-editor"));
      expect(await screen.findByText("Couldn't send clips.")).toBeTruthy();
      expect(screen.queryByTestId("send-clips-buy-credits")).toBeNull();
    });
  });
});
