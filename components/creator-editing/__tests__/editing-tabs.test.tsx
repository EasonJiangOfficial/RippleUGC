// @vitest-environment jsdom
/**
 * The two tabs on `/editing`.
 *
 * Owner, 2026-08-20: *"there should be a tab for in progress jobs vs done
 * jobs"*. The boundary is the publish hold (see `editingTab`), so these pin
 * WHICH rows land under each heading rather than re-testing the pure function:
 * a job out at the editor is In progress, a job whose cut the creator accepted
 * is Done, and a creator with an editor and no jobs still gets the empty state
 * instead of a bare page with two empty tabs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditingQueueView } from "@/components/creator-editing/EditingQueueView";
import { ToastProvider } from "@/lib/toast-context";

vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({ impersonating: false }),
}));
vi.mock("@/components/posts/SendClipsAccess", () => ({
  SendClipsAccessProvider: ({ children }: { children: React.ReactNode }) => children,
  useSendClipsAccess: () => ({ status: "ready", autoEditingEnabled: true }),
}));
vi.mock("@/components/posts/RawClipsArea", () => ({
  RawClipsArea: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/posts/SendClipsToEditorButton", () => ({
  SendClipsToEditorButton: () => null,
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
  editRevisionCount: 0,
  editAssetCount: 0,
  editStartedAt: null,
  editorDeliveredAt: null,
  videoId: "raw",
  editedVideo: null,
  editedVideoUrl: null,
  ...over,
});

function stubQueue(rows: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        visible: true,
        editorName: "Sam",
        hasAssignedEditor: true,
        orgs: [],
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

describe("/editing tabs", () => {
  it("files a post out at the editor under In progress, not Done", async () => {
    stubQueue([row({ id: "out", state: "AWAITING_EDITOR" })]);
    draw();

    const inProgress = await screen.findByTestId("editing-tab-IN_PROGRESS");
    expect(inProgress).toHaveAttribute("aria-selected", "true");
    expect(inProgress).toHaveTextContent("In progress (1)");
    expect(screen.getByTestId("editing-tab-DONE")).toHaveTextContent("Done (0)");
    expect(screen.getByTestId("editing-block")).toHaveAttribute(
      "data-post-id",
      "out",
    );

    await userEvent.click(screen.getByTestId("editing-tab-DONE"));
    expect(screen.queryByTestId("editing-block")).toBeNull();
    expect(screen.getByTestId("editing-tab-empty")).toBeInTheDocument();
  });

  it("files a delivered-and-accepted post under Done", async () => {
    stubQueue([
      row({ id: "done", state: "IN_USE", videoId: "cut", editorState: "DONE" }),
    ]);
    draw();

    // Nothing is in progress, so the page opens on the tab that has the work.
    const done = await screen.findByTestId("editing-tab-DONE");
    expect(done).toHaveAttribute("aria-selected", "true");
    expect(done).toHaveTextContent("Done (1)");
    const finished = screen.getByTestId("editing-finished");
    expect(within(finished).getByTestId("editing-block")).toHaveAttribute(
      "data-post-id",
      "done",
    );

    await userEvent.click(screen.getByTestId("editing-tab-IN_PROGRESS"));
    expect(screen.queryByTestId("editing-finished")).toBeNull();
  });

  it("keeps a delivered cut In progress, because the post is still held", async () => {
    stubQueue([row({ id: "back", state: "DELIVERED", editedVideoId: "cut" })]);
    draw();

    await waitFor(() =>
      expect(screen.getByTestId("editing-tab-IN_PROGRESS")).toHaveTextContent(
        "In progress (1)",
      ),
    );
    expect(screen.getByTestId("editing-waiting-on-you")).toBeInTheDocument();
  });

  it("shows the empty state, and no tabs, when a creator has no jobs", async () => {
    stubQueue([]);
    draw();

    expect(await screen.findByTestId("editing-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("editing-tabs")).toBeNull();
  });
});
