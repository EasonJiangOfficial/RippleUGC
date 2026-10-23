// @vitest-environment jsdom
/**
 * HIDING THE ENTRY POINT MUST NEVER STRAND AN IN-FLIGHT HAND-OFF.
 *
 * Owner, 2026-08-21: *"make sure if theres no editors assigned to creators htey
 * dont see a place to submit clips for videos to be edited across all surfaces
 * and also dont see the editing page"*. A creator whose assignment is taken
 * away WHILE a post is out at the editor is the case that instruction cannot be
 * applied to literally: `lib/posts/editor-hold.ts` HOLDS that post from
 * publishing, and every way out of the hold is reached from this page.
 *
 * So the split is: the page STAYS (`resolveEditingPageAccess.hasInFlightEditing`
 * keeps it open), the job stays visible and actionable, and every SUBMIT
 * affordance is gone.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EditingQueueView } from "@/components/creator-editing/EditingQueueView";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({ impersonating: false }),
}));
// The REAL RawClipsArea and SendClipsToEditorButton would need their own
// access fetch; their absence in this state is pinned by their own tests
// (components/posts/__tests__/send-clips-assigned-editor-gate.test.tsx). Here
// they are rendered as visible markers, so a submit affordance leaking back
// into this page FAILS rather than passing silently.
vi.mock("@/components/posts/SendClipsAccess", () => ({
  SendClipsAccessProvider: ({ children }: { children: React.ReactNode }) => children,
  useSendClipsAccess: () => ({ status: "ready", autoEditingEnabled: true }),
}));
vi.mock("@/components/posts/RawClipsArea", () => ({
  RawClipsArea: () => <div data-testid="raw-clips-area" />,
}));
vi.mock("@/components/posts/SendClipsToEditorButton", () => ({
  SendClipsToEditorButton: () => <div data-testid="send-clips-to-editor" />,
}));
vi.mock("@/components/posts/EditorDeliveryCard", () => ({
  EditorDeliveryCard: () => <div data-testid="delivery-card" />,
}));

const row = (over: Record<string, unknown>) => ({
  id: "p1",
  description: "A video",
  scheduledAt: "2026-09-01T10:00:00.000Z",
  campaignName: null,
  editorName: "Sam",
  editorState: "NOT_STARTED",
  status: "SCHEDULED",
  withdrawable: true,
  editRevisionCount: 0,
  editAssetCount: 0,
  editStartedAt: null,
  editorDeliveredAt: null,
  videoId: "raw",
  editedVideo: null,
  editedVideoUrl: null,
  ...over,
});

/** The page payload for a creator whose editor was UNASSIGNED mid job. */
function stubUnassignedWithInFlight(rows: unknown[], orgs: unknown[] = []) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        // `visible` is true because of `hasInFlightEditing`, not an assignment.
        visible: true,
        editorName: null,
        hasAssignedEditor: false,
        orgs,
        rows,
      }),
    })),
  );
}

const draw = () =>
  render(
    <ToastProvider>
      <EditingQueueView />
    </ToastProvider>,
  );

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("editor unassigned while a post is still with them", () => {
  it("the in-flight job stays VISIBLE on the page", async () => {
    stubUnassignedWithInFlight([row({ id: "out", state: "AWAITING_EDITOR" })]);
    draw();
    expect(await screen.findByTestId("editing-page")).toBeTruthy();
    expect(await screen.findByTestId("editing-job-row")).toBeTruthy();
  });

  it("the job stays ACTIONABLE — 'Pull it back' is still there", async () => {
    stubUnassignedWithInFlight([row({ id: "out", state: "AWAITING_EDITOR" })]);
    draw();
    expect(await screen.findByTestId("editing-withdraw")).toBeTruthy();
  });

  it("hides pull-back after a pool editor has claimed the job", async () => {
    stubUnassignedWithInFlight([
      row({ id: "claimed", state: "AWAITING_EDITOR", withdrawable: false }),
    ]);
    draw();
    await screen.findByTestId("editing-job-row");
    expect(screen.queryByTestId("editing-withdraw")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel post" })).toBeNull();
  });

  it("cancels a staged post through the post route", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url) === "/api/posts/p1") {
        return { ok: true, json: async () => ({ status: "CANCELLED" }) };
      }
      return { ok: true, json: async () => ({
        visible: true, editorName: null, hasAssignedEditor: false, orgs: [],
        rows: [row({ state: "READY_TO_SEND", withdrawable: false, editAssetCount: 2 })],
      }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("confirm", vi.fn(() => true));
    draw();

    fireEvent.click(await screen.findByRole("button", { name: "Cancel post" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/posts/p1",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ status: "CANCELLED" }) }),
    ));
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/withdraw"))).toBe(false);
  });

  it("uses one atomic post request when an unclaimed editing request also needs withdrawal", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === "/api/posts/p1") {
        return { ok: true, json: async () => ({ status: "CANCELLED", editingCreditsRefunded: 4 }) };
      }
      return { ok: true, json: async () => ({
        visible: true, editorName: null, hasAssignedEditor: false, orgs: [],
        rows: [row({ state: "AWAITING_EDITOR" })],
      }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("confirm", vi.fn(() => true));
    draw();

    fireEvent.click(await screen.findByRole("button", { name: "Cancel post" }));

    await waitFor(() => {
      const mutations = fetchMock.mock.calls
        .filter(([, init]) => init?.method === "POST" || init?.method === "PATCH")
        .map(([url]) => String(url));
      expect(mutations).toEqual(["/api/posts/p1"]);
    });
  });

  it.each(["DELIVERED", "IN_USE", "EDITOR_FINISHED"])(
    "offers cancellation after editor work is no longer active: %s",
    async (state) => {
      stubUnassignedWithInFlight([row({
        state,
        withdrawable: false,
        editedVideo: state === "DELIVERED" ? { id: "cut", filename: "cut.mp4" } : null,
        editedVideoUrl: state === "DELIVERED" ? "https://cdn/cut.mp4" : null,
      })]);
      draw();
      expect(await screen.findByRole("button", { name: "Cancel post" })).toBeTruthy();
    },
  );

  it.each(["EDITOR_WORKING", "REVISING"])(
    "hides cancellation while editor work is active: %s",
    async (state) => {
      stubUnassignedWithInFlight([row({ state, withdrawable: false, editorState: "IN_PROGRESS" })]);
      draw();
      await screen.findByTestId("editing-job-row");
      expect(screen.queryByRole("button", { name: "Cancel post" })).toBeNull();
    },
  );

  it("a delivered cut can still be accepted or refused", async () => {
    stubUnassignedWithInFlight([
      row({
        id: "back",
        state: "DELIVERED",
        editedVideo: { id: "cut", filename: "cut.mp4" },
        editedVideoUrl: "https://cdn/cut.mp4",
      }),
    ]);
    draw();
    expect(await screen.findByTestId("delivery-card")).toBeTruthy();
  });

  it("but NO submit surface: no send control and no raw-clips card", async () => {
    stubUnassignedWithInFlight([row({ id: "out", state: "AWAITING_EDITOR" })]);
    draw();
    await screen.findByTestId("editing-job-row");
    expect(screen.queryByTestId("editing-submit")).toBeNull();
    expect(screen.queryByTestId("editing-submit-open")).toBeNull();
    expect(screen.queryByTestId("send-clips-to-editor")).toBeNull();
    expect(screen.queryByTestId("raw-clips-area")).toBeNull();
  });

  it("offers the ask for a new editor when an org could actually assign one", async () => {
    stubUnassignedWithInFlight(
      [row({ id: "out", state: "AWAITING_EDITOR" })],
      [{ id: "b1", name: "Acme" }],
    );
    draw();
    expect(await screen.findByTestId("editing-no-editor")).toBeTruthy();
  });

  it("hides the ask when no org could assign — the route would only 409", async () => {
    stubUnassignedWithInFlight([row({ id: "out", state: "AWAITING_EDITOR" })], []);
    draw();
    await screen.findByTestId("editing-job-row");
    await waitFor(() => {
      expect(screen.queryByTestId("editing-no-editor")).toBeNull();
    });
  });
});

describe("a creator WITH an editor is unaffected", () => {
  it("still gets the submit panel above the queue", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          visible: true,
          editorName: "Sam",
          hasAssignedEditor: true,
          orgs: [],
          rows: [row({ id: "out", state: "AWAITING_EDITOR" })],
        }),
      })),
    );
    draw();
    // ⛳ THE PANEL ITSELF, NOT THE COLLAPSED OPENER THAT USED TO STAND IN
    // FRONT OF IT. Owner, 2026-08-28: *"It should just be expanded in the first
    // place and then ask for a single video or batch videos"*. Asserting the
    // open panel (and both answers to its one question) is strictly more than
    // the old assertion, which only proved a button existed.
    expect(await screen.findByTestId("editing-submit")).toBeTruthy();
    expect(screen.getByTestId("editing-submit-single")).toBeTruthy();
    expect(screen.getByTestId("editing-submit-batch")).toBeTruthy();
    expect(screen.queryByTestId("editing-no-editor")).toBeNull();
  });
});
