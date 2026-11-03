// @vitest-environment jsdom
/**
 * The filter chips on `/editing`.
 *
 * ═══ THESE ARE THE OWNER'S TWO TABS, WIDENED, NOT REPLACED ═════════════════
 * Owner, 2026-08-20: *"there should be a tab for in progress jobs vs done
 * jobs"*. Owner, 2026-08-23, with a mock: filter chips reading all / active /
 * ready to review / done, and a "needs you first" default order.
 *
 * The second directive CONTAINS the first: `ACTIVE` and `DONE` delegate to
 * `editingTab`, the SAME publish-hold boundary the tabs used, so the two rules
 * cannot disagree. These cases therefore still pin exactly what the tab cases
 * pinned — a job out at the editor is active, an accepted cut is done, a
 * DELIVERED cut stays ACTIVE because the post is still held, and a creator with
 * an editor and no jobs gets the empty state rather than a bare page — plus the
 * two things the chips added.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { pickOption, selectedText } from "@/__tests__/helpers/select-field";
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
  campaignLogo: null,
  editorName: "Sam",
  editorState: "NOT_STARTED",
  editRevisionCount: 0,
  editAssetCount: 0,
  clipCount: 0,
  refCount: 0,
  editStartedAt: null,
  editorDeliveredAt: null,
  editClaimDueAt: null,
  editDeliveryDueAt: null,
  paused: false,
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

const ids = () =>
  screen
    .queryAllByTestId("editing-job-row")
    .map((el) => el.getAttribute("data-post-id"));

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("/editing filter chips", () => {
  it("files a post out at the editor under Active, not Done", async () => {
    stubQueue([row({ id: "out", state: "AWAITING_EDITOR" })]);
    draw();

    expect(
      await screen.findByTestId("editing-jobs-filter-ACTIVE"),
    ).toHaveTextContent("Active1");
    expect(screen.getByTestId("editing-jobs-filter-DONE")).toHaveTextContent(
      "Done0",
    );
    expect(ids()).toEqual(["out"]);

    await userEvent.click(screen.getByTestId("editing-jobs-filter-DONE"));
    expect(screen.queryByTestId("editing-job-row")).toBeNull();
    expect(screen.getByTestId("editing-jobs-filter-empty")).toBeInTheDocument();
  });

  it("files a delivered-and-accepted post under Done", async () => {
    stubQueue([
      row({ id: "done", state: "IN_USE", videoId: "cut", editorState: "DONE" }),
    ]);
    draw();

    expect(await screen.findByTestId("editing-jobs-filter-DONE")).toHaveTextContent(
      "Done1",
    );
    expect(screen.getByTestId("editing-jobs-filter-ACTIVE")).toHaveTextContent(
      "Active0",
    );
    // The list opens on ALL, so a finished job is on screen without a click.
    // That is the fix for the old landing-tab guess, not a loss of the
    // boundary: the Done chip above still counts it and Active still does not.
    expect(ids()).toEqual(["done"]);

    await userEvent.click(screen.getByTestId("editing-jobs-filter-ACTIVE"));
    expect(screen.queryByTestId("editing-job-row")).toBeNull();
  });

  it("keeps a delivered cut Active, because the post is still held", async () => {
    stubQueue([row({ id: "back", state: "DELIVERED", editedVideoId: "cut" })]);
    draw();

    await waitFor(() =>
      expect(screen.getByTestId("editing-jobs-filter-ACTIVE")).toHaveTextContent(
        "Active1",
      ),
    );
    // And it is ALSO the "ready to review" shortcut, the one chip that is not
    // one of the two original tabs.
    expect(screen.getByTestId("editing-jobs-filter-REVIEW")).toHaveTextContent(
      "Ready to review1",
    );
    expect(screen.getByTestId("editing-job-row")).toHaveAttribute(
      "data-needs-viewer",
      "true",
    );
  });

  it("shows the empty state, and no chips, when a creator has no jobs", async () => {
    stubQueue([]);
    draw();

    expect(await screen.findByTestId("editing-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("editing-jobs-filters")).toBeNull();
  });

  it("uses the planner list width, not a skinny centered column", async () => {
    stubQueue([]);
    draw();
    const page = await screen.findByTestId("editing-page");
    expect(page.className).toContain("max-w-7xl");
    expect(page.className).not.toContain("max-w-3xl");
  });

  it("puts the job that needs the creator first, whatever the dates say", async () => {
    // The NEWEST row needs nobody; the OLDEST needs the creator. A date sort
    // buries the one thing this page exists to surface, which is why the
    // default order is "needs you first".
    stubQueue([
      row({
        id: "newest-idle",
        state: "EDITOR_WORKING",
        scheduledAt: "2026-09-30T10:00:00.000Z",
      }),
      row({
        id: "oldest-yours",
        state: "DELIVERED",
        editedVideoId: "cut",
        scheduledAt: "2026-01-01T10:00:00.000Z",
      }),
    ]);
    draw();

    await screen.findByTestId("editing-jobs");
    expect(ids()).toEqual(["oldest-yours", "newest-idle"]);
    expect(screen.getByTestId("editing-jobs-summary")).toHaveTextContent(
      "1 of 2 jobs is waiting on you.",
    );

    // The standard dropdown (owner 2026-10-29): open it, then pick.
    await pickOption(screen.getByTestId("editing-jobs-sort"), "Newest");
    expect(selectedText(screen.getByTestId("editing-jobs-sort"))).toBe("Newest");
    expect(ids()).toEqual(["newest-idle", "oldest-yours"]);
  });
});
