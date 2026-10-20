// @vitest-environment jsdom
/**
 * "I hit send to editors and I can still hit it again."
 *
 * Owner, twice: *"when I hit send to editors the ui should chagne so I cant
 * send the clips again, it should just say that it was sent"*. A fix shipped
 * for the first report and did not fire on the surface they actually use, so
 * these tests drive the REAL `RawClipsArea` with the REAL send control inside
 * it, over a fake `fetch` — the exact composition the app mounts.
 *
 * ⚠️ THAT COMPOSITION IS THE BUG. `SendClipsToEditorButton` is passed in as
 * CHILDREN, so it had no path back to the card's `useAwaitingEditor().refresh`
 * and nothing re-read after a send: the uploader and the button simply stayed
 * on screen. A test that rendered the button alone, or that called `refresh`
 * by hand, would have stayed green through the whole outage. So every
 * assertion below is on what is IN THE DOM after a real click.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { RawClipsArea } from "@/components/posts/RawClipsArea";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { RIPPLE_POOL_LABEL } from "@/lib/editor/send-clips-copy";

const upload = vi.hoisted(() => vi.fn());
vi.mock("@/lib/upload/edit-asset-upload", () => ({
  uploadEditAssetFile: (...args: unknown[]) => upload(...args),
  deleteEditAsset: vi.fn(),
  isUploadCancelled: () => false,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: false }),
}));

/**
 * ⚠️ THE TOAST IS SPIED, NOT READ OFF THE SCREEN. `ToastProvider` holds the
 * list; the VIEWPORT that paints it is mounted in the app layout and is not in
 * this tree. So `expect(document.body.textContent).not.toMatch(/Clips sent/)`
 * is vacuously true here no matter what the component says, and the whole
 * point of these two tests is WHICH sentence it chose. Asserting on the call
 * is the only non-vacuous way to ask.
 */
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => toast,
  ToastProvider: ({ children }: { children: ReactNode }) => children,
}));

/** What `GET /api/posts/[id]/edit-request` answers, changed between reads. */
let requestState: string | null = null;
/** What the HAND_OFF PATCH answers. */
let patchResponse: { ok: boolean; body: Record<string, unknown> } = {
  ok: true,
  body: { poolRequest: true, duplicate: false, creativePhase: "NOT_STARTED" },
};

function liveRequest(state: string) {
  return {
    id: "er_1",
    state,
    creditsCharged: 4,
    claimDeadlineAt: new Date(Date.now() + 3600_000).toISOString(),
    deliveryDeadlineAt: new Date(Date.now() + 86_400_000).toISOString(),
    editor: null,
  };
}

function wrap(ui: ReactNode) {
  return <SendClipsAccessProvider>{ui}</SendClipsAccessProvider>;
}

/** The planner slide-out's and post slide-out's exact composition. */
function section() {
  return wrap(
    <RawClipsArea postId="p1">
      <SendClipsToEditorButton
          referenceVideoId="ref-1"
        postId="p1"
        status="SCHEDULED"
        creativePhase="NOT_STARTED"
        hasVideo
        size="panel"
      />
    </RawClipsArea>,
  );
}

const SEND_LABEL = new RegExp(`Send clips to ${RIPPLE_POOL_LABEL}`);

describe("the raw-clips section locks itself after a send", () => {
  beforeEach(() => {
    requestState = null;
    toast.success.mockClear();
    toast.info.mockClear();
    patchResponse = {
      ok: true,
      body: { poolRequest: true, duplicate: false, creativePhase: "NOT_STARTED" },
    };
    upload.mockReset();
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
                hasAssignedEditor: false,
                poolEligible: true,
                editors: [],
                editorName: null,
                label: `Send clips to ${RIPPLE_POOL_LABEL}`,
              },
            }),
          };
        }
        if (u.includes("/edit-request")) {
          return {
            ok: true,
            json: async () => ({
              request: requestState ? liveRequest(requestState) : null,
            }),
          };
        }
        if (u.includes("/edit-assets")) {
          return { ok: true, json: async () => ({ assets: [] }) };
        }
        if (u.includes("/api/credits/balance")) {
          return {
            ok: true,
            json: async () => ({ metered: true, editCostCredits: 4 }),
          };
        }
        if (init?.method === "PATCH") {
          // The send itself. Whatever the server did, the NEXT read of
          // `/edit-request` is what the card must believe.
          if (patchResponse.ok) requestState = requestState ?? "AVAILABLE";
          return {
            ok: patchResponse.ok,
            json: async () => patchResponse.body,
          };
        }
        // GET /api/posts/[id] — the row, which the POOL rail never moves.
        return {
          ok: true,
          json: async () => ({
            creativePhase: "NOT_STARTED",
            videoId: null,
            editedVideoId: null,
          }),
        };
      }),
    );
  });

  it("does not let an existing final video bypass a pending multi-file selection", async () => {
    const first = deferred<Record<string, unknown>>();
    const second = deferred<Record<string, unknown>>();
    upload.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(section());

    const send = await screen.findByRole("button", { name: SEND_LABEL });
    expect(send).not.toBeDisabled();
    fireEvent.change(await screen.findByTestId("clips-file-input"), {
      target: {
        files: [
          new File(["one"], "one.mp4", { type: "video/mp4" }),
          new File(["two"], "two.mp4", { type: "video/mp4" }),
        ],
      },
    });

    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(send).toBeDisabled();
    expect(screen.getByTestId("clips-handoff-panel")).toBeTruthy();

    await act(async () => first.resolve({
      assetId: "asset-one",
      filename: "one.mp4",
      kind: "VIDEO",
      sizeBytes: 3,
    }));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    expect(send).toBeDisabled();
    expect(screen.getByTestId("clips-handoff-panel")).toBeTruthy();

    await act(async () => second.resolve({
      assetId: "asset-two",
      filename: "two.mp4",
      kind: "VIDEO",
      sizeBytes: 3,
    }));
    await waitFor(() => expect(send).not.toBeDisabled());
  });

  it("keeps unsent notes when a draft gains its id, but never carries them to another post", async () => {
    const control = (postId: string | null) => wrap(<SendClipsToEditorButton referenceVideoId="ref-1" postId={postId} creativePhase="NOT_STARTED" hasVideo size="panel" />);
    const view = render(control(null));
    const notes = await screen.findByLabelText("Notes for your editor (optional)");
    await userEvent.type(notes, "Keep this draft's opening.");
    view.rerender(control("draft-one"));
    expect(screen.getByLabelText("Notes for your editor (optional)")).toHaveValue("Keep this draft's opening.");
    view.rerender(control("other-post"));
    expect(screen.getByLabelText("Notes for your editor (optional)")).toHaveValue("");
  });

  it("retains the brief after a refused send so the retry carries the same notes", async () => {
    patchResponse = { ok: false, body: { error: "Try again" } };
    render(section());
    const notes = await screen.findByLabelText("Notes for your editor (optional)");
    await userEvent.type(notes, "Keep my original words.");
    await userEvent.click(await screen.findByRole("button", { name: SEND_LABEL }));
    await screen.findByText("Try again");
    expect(notes).toHaveValue("Keep my original words.");
    patchResponse = { ok: true, body: { poolRequest: true, duplicate: false } };
    await userEvent.click(screen.getByRole("button", { name: SEND_LABEL }));
    const sends = vi.mocked(fetch).mock.calls.filter(([, options]) => options?.method === "PATCH");
    expect(sends).toHaveLength(2);
    for (const [, options] of sends) expect(JSON.parse(String(options?.body)).handOffNotes).toBe("Keep my original words.");
  });

  it("replaces the uploader and the send button with the awaiting card", async () => {
    render(section());

    const button = await screen.findByRole("button", { name: SEND_LABEL });
    await userEvent.type(screen.getByLabelText("Notes for your editor (optional)"), "Keep the first shot.");
    await userEvent.click(button);
    const sent = vi.mocked(fetch).mock.calls.find(([, options]) => options?.method === "PATCH");
    expect(JSON.parse(String(sent?.[1]?.body))).toMatchObject({ handOffNotes: "Keep the first shot." });

    // THE WHOLE SECTION CHANGED, not just the button's disabled attribute.
    expect(await screen.findByTestId("awaiting-final-video")).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByTestId("raw-clips-area")).toBeNull();
    });
    // And there is no second press available: the control is not in the DOM.
    expect(screen.queryByTestId("send-clips-to-editor")).toBeNull();
  });

  it("says it was SENT, in words, without a reload", async () => {
    render(section());
    await userEvent.click(await screen.findByRole("button", { name: SEND_LABEL }));

    const card = await screen.findByTestId("awaiting-final-video");
    // The owner's words: *"it should just say that it was sent"*.
    expect(card.textContent).toMatch(/awaiting final video/i);
    expect(card.textContent).toContain(RIPPLE_POOL_LABEL);
    // A REAL send is still reported as one (the positive control for the two
    // toast tests below, which assert the opposite).
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success.mock.calls[0][0]).toMatch(/Clips sent/i);
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // A press that changed NOTHING must never read as "sent".
  // ═══════════════════════════════════════════════════════════════════════════
  it("shows the server's refusal, and NO success toast, when the edit is already delivered", async () => {
    // The state the owner was standing in: the request came back hours ago.
    requestState = "DELIVERED";
    patchResponse = {
      ok: false,
      body: {
        error:
          "These clips have already been edited and the cut is back. Ask for changes on the delivered video instead of sending them again.",
        reason: "REQUEST_ALREADY_FINISHED",
      },
    };

    render(section());

    // The control is not even offered: a DELIVERED request takes the whole
    // section off screen, because the decision left is accept-or-reject in the
    // final-video section below.
    await waitFor(() => {
      expect(screen.queryByTestId("raw-clips-area")).toBeNull();
    });
    expect(screen.queryByTestId("send-clips-to-editor")).toBeNull();
    expect(screen.queryByTestId("awaiting-final-video")).toBeNull();
    // Nothing claimed a send happened.
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("does not toast 'Clips sent' when the server reports a duplicate", async () => {
    patchResponse = {
      ok: true,
      body: { poolRequest: true, duplicate: true, creativePhase: "NOT_STARTED" },
    };

    render(section());
    await userEvent.click(await screen.findByRole("button", { name: SEND_LABEL }));

    await screen.findByTestId("awaiting-final-video");
    // It is truthful about which of the two things happened: nothing was
    // created and nothing was charged, so it is not a send.
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledTimes(1);
    expect(toast.info.mock.calls[0][0]).toMatch(/already with/i);
  });
});
