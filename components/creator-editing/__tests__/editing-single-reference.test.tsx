// @vitest-environment jsdom
/**
 * THE SINGLE-VIDEO PATH ON /editing, REBUILT — 2026-08-28.
 *
 * Owner, five complaints in ten minutes, all about this one page:
 *   *"It should just be expanded in the first place and then ask for a single
 *   video or batch videos"*
 *   *"On the single option there's not even a reference video selector."*
 *   *"it should use the reference video slide out selector not like forcing
 *   someone to paste in the Instagram or Tik Tok link"*
 *   *"why is there 'Choose video to edit' when you're supposed to edit, like,
 *   upload the clips? Those should be combined not like two separate things.
 *   Clips include the video"*
 *
 * What this file pins is the half of that a screenshot cannot: the panel is
 * OPEN on arrival, the second upload box is GONE, and the reference the creator
 * picked is attached to the row BEFORE the hand-off that charges for it.
 *
 * ⚠️ THE ORDER IS THE WHOLE POINT ON THE POOL RAIL. `createEditRequest` refuses
 * `NO_REFERENCE_VIDEO` (Q12.3, the column is NOT NULL) BEFORE it debits, so a
 * hand-off sent first comes back a 400 the creator cannot act on. The same rule
 * the batch rail runs through `poolBatchSendDeps`.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act } from "@testing-library/react";

import {
  EditingQueueView,
  replayReferenceBeforeHandOff,
} from "@/components/creator-editing/EditingQueueView";
import { ToastProvider } from "@/lib/toast-context";
import { RIPPLE_POOL_TARGET } from "@/lib/editor/send-clips-copy";

vi.mock("@/lib/upload/edit-asset-upload", () => ({
  uploadEditAssetFile: vi.fn(async (_postId: string, file: File) => ({
    id: `asset-${file.name}`,
    filename: file.name,
    kind: "VIDEO",
    sizeBytes: 10,
  })),
  deleteEditAsset: vi.fn(async () => ({})),
  isUploadCancelled: () => false,
}));

vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({ impersonating: false }),
}));
vi.mock("@/components/posts/ReadOnlyPostDetail", () => ({
  ReadOnlyPostDetail: () => null,
}));

/**
 * ⛳ A FUNCTIONAL STUB, NOT `() => null`. The real slide-out fetches three
 * catalogues and has its own tests; what this file needs is its CONTRACT —
 * pick-only mode hands back a `PendingReference` for the caller to replay.
 */
vi.mock("@/components/posts/InspirationPickerPanel", () => ({
  InspirationPickerPanel: ({
    open,
    onPickOnly,
  }: {
    open: boolean;
    onPickOnly?: (p: unknown) => void;
  }) =>
    open ? (
      <button
        type="button"
        data-testid="stub-pick-reference"
        onClick={() =>
          onPickOnly?.({
            kind: "catalogue",
            type: "TREND_VIDEO",
            referenceVideoId: "ref-77",
            snapshot: { title: "POV: the gym bag" },
          })
        }
      >
        Pick this reference
      </button>
    ) : null,
}));

/** A pool-only creator: no assignment, a plan that reaches Ripple's editors. */
const ACCESS = {
  sendClips: {
    allowed: true,
    hasAssignedEditor: false,
    poolEligible: true,
    editors: [],
    editorName: null,
    defaultEditorUserId: null,
  },
  autoEditing: { enabled: true },
  remainingPostsToday: null,
};

const BALANCE = {
  metered: true,
  plan: "PRO",
  balanceCredits: 200,
  monthlyAllotmentCredits: 200,
  postCostCredits: 0.5,
  editCostCredits: 4,
  accountStatus: "ACTIVE" as const,
  currentCycleKey: null,
  lowBalance: false,
};

/** Every request the page makes, in order, so the ORDER can be asserted. */
function serve() {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      const json = url.startsWith("/api/credits/balance")
        ? BALANCE
        : url.startsWith("/api/creator/editors")
          ? ACCESS
          : url.startsWith("/api/creator/editing-queue")
            ? {
                visible: true,
                rows: [],
                hasAssignedEditor: false,
                poolEligible: true,
                orgs: [],
                editorName: null,
              }
            : url.startsWith("/api/posts/draft")
              ? { id: "post_new" }
              : {};
      return { ok: true, status: 200, json: async () => json } as unknown as Response;
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const draw = () =>
  render(
    <ToastProvider>
      <EditingQueueView />
    </ToastProvider>,
  );

describe("the send panel a creator lands on", () => {
  it("is already open, and the one question it asks is one video or several", async () => {
    serve();
    draw();
    // ⛳ NO COLLAPSED OPENER AND NO SECOND CHOOSER SCREEN. Both answers are on
    // screen without a press.
    expect(await screen.findByTestId("editing-submit")).toBeTruthy();
    expect(screen.getByTestId("editing-submit-single")).toBeTruthy();
    expect(screen.getByTestId("editing-submit-batch")).toBeTruthy();
  });

  it("offers ONE footage area, not a video box and a clips box", async () => {
    serve();
    draw();
    await screen.findByTestId("editing-submit");
    // ⛔ The second box is gone. `PATCH /api/posts/[id]` accepts a clips-only
    // hand-off (`hasStagedClips`), so asking for a distinguished "video to
    // edit" as well was asking the same question twice.
    expect(screen.queryByTestId("editing-submit-video-input")).toBeNull();
    expect(screen.queryByText("Choose a video")).toBeNull();
    expect(await screen.findByTestId("raw-clips-area")).toBeTruthy();
    const input = (await screen.findByLabelText(
      "Choose multiple files",
    )) as HTMLInputElement;
    expect(input.multiple).toBe(true);
  });

  it("has a reference video SELECTOR, and it is the inspiration slide-out", async () => {
    serve();
    draw();
    const open = await screen.findByTestId("editing-pick-reference");
    expect(open.textContent).toContain("Choose a reference video");
    // ⛔ NOT A URL BOX. The owner rejected pasting a link as the primary way in.
    expect(screen.queryByPlaceholderText(/Paste a TikTok/i)).toBeNull();

    await act(async () => {
      open.click();
    });
    const choose = await screen.findByTestId("stub-pick-reference");
    await act(async () => {
      choose.click();
    });
    expect(
      (await screen.findByTestId("editing-pick-reference")).textContent,
    ).toContain("POV: the gym bag");
  });
});

describe("what reaches the server when the creator presses send", () => {
  /**
   * ⚠️ AT THE SEAM, NOT THROUGH THE DOM, AND THAT IS DELIBERATE. The press is
   * gated on footage (`sendClipsRefusalReason`), so a DOM-level version of this
   * has to get a `File` past jsdom's file-input handling FIRST — which tests
   * jsdom, not this rule. `replayReferenceBeforeHandOff` IS the rule, and it is
   * mounted as `SendClipsToEditorButton`'s `beforeHandOff` one screen up. The
   * three tests above already pin that the control and the picker are on screen.
   */
  const call = (
    reference: unknown,
    editorUserId: string | null,
  ) =>
    replayReferenceBeforeHandOff(
      reference as never,
      "post_new",
      editorUserId,
    );

  const PICKED = {
    kind: "catalogue",
    type: "TREND_VIDEO",
    referenceVideoId: "ref-77",
    snapshot: { title: "POV: the gym bag" },
  };

  it("attaches the picked reference through the catalogue route", async () => {
    const calls: Array<{ url: string; method?: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
      }),
    );

    expect(await call(PICKED, RIPPLE_POOL_TARGET)).toBeNull();
    // ⛔ THE ATTACH, AND ONLY THE ATTACH. The hand-off itself is the caller's
    // next step, which is what makes the order safe.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("/api/posts/post_new/reference-video");
    expect(calls[0]!.method).toBe("PATCH");
    expect(calls[0]!.body).toEqual({
      type: "TREND_VIDEO",
      referenceVideoId: "ref-77",
    });
  });

  it("carries the server's own words when the attach is refused", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 403,
        json: async () => ({ error: "Reference videos are a Pro feature." }),
      }) as unknown as Response),
    );
    // A non-null answer ABORTS the send, so nothing is charged for a post whose
    // reference never landed.
    expect(await call(PICKED, RIPPLE_POOL_TARGET)).toBe(
      "Reference videos are a Pro feature.",
    );
  });

  it("refuses a POOL send with no reference, before anything is charged", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const refusal = await call(null, RIPPLE_POOL_TARGET);
    expect(refusal).toContain("Pick a reference video first");
    // ⛔ Not even a request. `createEditRequest` is the only door that debits
    // and it is never reached.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lets a NAMED editor through with no reference, because that rail is free", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    // A hand-off to the org's own editor raises no EditRequest at all, so
    // demanding a reference here would refuse a send the server accepts.
    expect(await call(null, "editor-1")).toBeNull();
    expect(await call(null, null)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
