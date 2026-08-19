// @vitest-environment jsdom
/**
 * The page itself: three tabs over ONE fetch.
 *
 * ⚠️ NOT PORTED: V2's `auto-edit-page-lite-refusal.test.tsx`. There is no LITE
 * plan on main and no credit gate on this page - access is decided server-side
 * in app/editing/require-assigned-editor.ts, which has its own tests.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditingPageView } from "@/components/editing/EditingPageView";
import { ToastProvider } from "@/lib/toast-context";
import type { EditingRequestDto } from "@/components/editing/editing-contract";

/** Flipped per test. Read-only "View as" is a whole second rendering. */
let impersonating = false;

vi.mock("@/lib/community/use-impersonation", () => ({
  useImpersonationStatus: () => ({
    impersonating,
    creatorId: impersonating ? "c1" : null,
    name: impersonating ? "Ana" : null,
    image: null,
    loading: false,
  }),
}));

// The reference video drags the whole inspiration player in. This page's job is
// tabs and transport; the player has its own tests.
vi.mock("@/components/editing/EditingReferenceVideo", () => ({
  EditingReferenceVideo: () => <div data-testid="editing-reference-video" />,
}));

function request(over: Partial<EditingRequestDto> = {}): EditingRequestDto {
  return {
    id: "r1",
    state: "DELIVERED",
    title: "Gym hook v2",
    caption: null,
    notes: null,
    campaignId: null,
    referenceVideoId: "ref-1",
    referenceVideoType: "TREND_VIDEO",
    referenceVideoSnapshot: null,
    assets: [{ id: "a1", kind: "VIDEO", filename: "clip.mp4", sizeBytes: 10 }],
    claimDeadlineAt: "2026-08-20T12:00:00.000Z",
    deliveryDeadlineAt: null,
    claimedAt: "2026-08-18T12:00:00.000Z",
    deliveredAt: "2026-08-18T18:00:00.000Z",
    deliveryNote: null,
    hasDelivery: true,
    scheduledPostId: null,
    reclaimCount: 0,
    createdAt: "2026-08-18T12:00:00.000Z",
    editor: { id: "e1", name: "Sam" },
    ...over,
  };
}

/** What `GET /api/editing/requests` answers. The page's only input. */
function stubApi(body: unknown, ok = true) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok,
      text: async () => JSON.stringify(body),
    })),
  );
}

function renderPage() {
  return render(
    <ToastProvider>
      <EditingPageView />
    </ToastProvider>,
  );
}

describe("EditingPageView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    impersonating = false;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lands on the queue, because the queue is what was asked for", async () => {
    stubApi({ requests: [request()], campaigns: [] });
    renderPage();
    expect(await screen.findByTestId("editing-queue")).toBeTruthy();
    expect(screen.getByTestId("editing-tab-queue").getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  /**
   * ⚠️ THE ROUTES DO NOT EXIST YET. A 404 must render the empty state, never
   * throw and never sit on the loader forever.
   */
  it("renders the empty state when the API is not there yet", async () => {
    stubApi({ error: "Not found" }, false);
    renderPage();
    expect(await screen.findByTestId("editing-queue-empty")).toBeTruthy();
  });

  it("shows one job with its status and its editor", async () => {
    stubApi({ requests: [request()], campaigns: [] });
    renderPage();
    const block = await screen.findByTestId("editing-queue-block");
    expect(block.textContent).toContain("Gym hook v2");
    expect(block.textContent).toContain("Delivered");
    expect(block.textContent).toContain("Sam");
    // A delivered cut nobody filed is the one thing waiting on the creator.
    expect(block.getAttribute("data-attention")).toBe("NEEDS_YOU");
  });

  it("switches to the deliveries library and back", async () => {
    const user = userEvent.setup();
    stubApi({ requests: [request()], campaigns: [] });
    renderPage();
    await screen.findByTestId("editing-queue");

    await user.click(screen.getByTestId("editing-tab-deliveries"));
    expect(await screen.findByTestId("editing-delivery-folders")).toBeTruthy();

    await user.click(screen.getByTestId("editing-tab-queue"));
    expect(await screen.findByTestId("editing-queue")).toBeTruthy();
  });

  it("offers the send form on its own tab", async () => {
    const user = userEvent.setup();
    stubApi({ requests: [], campaigns: [] });
    renderPage();
    await screen.findByTestId("editing-queue-empty");

    await user.click(screen.getByTestId("editing-tab-send"));
    expect(await screen.findByTestId("editing-send-form")).toBeTruthy();
  });

  it("the empty state's button takes you to the send form", async () => {
    const user = userEvent.setup();
    stubApi({ requests: [], campaigns: [] });
    renderPage();

    await user.click(await screen.findByTestId("editing-queue-empty-cta"));
    expect(await screen.findByTestId("editing-send-form")).toBeTruthy();
  });

  /**
   * ONE FETCH, TWO RENDERINGS. If the deliveries tab ever fetched for itself,
   * the two tabs could disagree about a job.
   */
  it("does not refetch when the tab changes", async () => {
    const user = userEvent.setup();
    stubApi({ requests: [request()], campaigns: [] });
    renderPage();
    await screen.findByTestId("editing-queue");
    const calls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.length;

    await user.click(screen.getByTestId("editing-tab-deliveries"));
    await screen.findByTestId("editing-delivery-folders");

    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls);
  });

  it("opens a job's detail with its brief and its finished cut", async () => {
    const user = userEvent.setup();
    stubApi({
      requests: [request({ notes: "Keep it under 30 seconds." })],
      campaigns: [],
    });
    renderPage();

    await user.click(await screen.findByTestId("editing-queue-block"));
    const detail = await screen.findByTestId("editing-detail");
    expect(detail.textContent).toContain("Keep it under 30 seconds.");
    expect(detail.textContent).toContain("The finished cut");
  });

  /**
   * A cut already on the planner offers no second filing — AND names the step
   * that is still outstanding.
   *
   * THE DEFECT: the row this creates carries the cut on `editedVideoId` with
   * `videoId` still null, so `hasUnacceptedEdit` holds it and it NEVER
   * publishes until the creator opens the post and presses "Use this video".
   * The copy said only "Added to your planner.", so someone who added three
   * deliveries believed three posts were scheduled and got none.
   */
  it("says so when a cut is already on the planner, and names the step that is left", async () => {
    const user = userEvent.setup();
    stubApi({
      requests: [request({ scheduledPostId: "post-1" })],
      campaigns: [{ id: "c1", name: "Main", color: null, brandId: null }],
    });
    renderPage();

    await user.click(await screen.findByTestId("editing-queue-block"));
    const added = await screen.findByTestId("editing-already-added");
    expect(added.textContent).toContain("Added to your planner.");
    expect(added.textContent).toContain("Use this video");
    expect(added.textContent).toContain("will not publish");
    // And the post is one click away rather than something to go hunting for.
    const link = screen.getByTestId("editing-added-post-link");
    expect(link.getAttribute("href")).toBe("/posts/post-1");
    // House style.
    expect(added.textContent).not.toContain("\u2014");
    expect(screen.queryByTestId("editing-add-to-planner")).toBeNull();
  });

  it("never renders a credit, refund or upgrade line", async () => {
    stubApi({
      requests: [
        request(),
        request({ id: "r2", state: "TIMED_OUT_UNCLAIMED", hasDelivery: false }),
        request({ id: "r3", state: "WITHDRAWN", hasDelivery: false }),
      ],
      campaigns: [],
    });
    const { container } = renderPage();
    await screen.findByTestId("editing-queue");
    const text = (container.textContent ?? "").toLowerCase();
    for (const banned of ["credit", "refund", "balance", "lite", "upgrade"]) {
      expect(text).not.toContain(banned);
    }
  });
});

describe("EditingPageView while viewing another account", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    impersonating = true;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    impersonating = false;
  });

  /**
   * The middleware refuses every non-GET during read-only "View as", so a
   * mutation has to be an EXPLANATION here, not a button that 403s on click.
   */
  it("explains instead of offering the send form", async () => {
    const user = userEvent.setup();
    stubApi({ requests: [], campaigns: [] });
    renderPage();
    await screen.findByTestId("editing-queue-empty");

    await user.click(screen.getByTestId("editing-tab-send"));
    await waitFor(() =>
      expect(screen.getByTestId("editing-send-readonly")).toBeTruthy(),
    );
    expect(screen.queryByTestId("editing-send-submit")).toBeNull();
  });

  it("explains instead of offering add-to-planner", async () => {
    const user = userEvent.setup();
    stubApi({
      requests: [request()],
      campaigns: [{ id: "c1", name: "Main", color: null, brandId: null }],
    });
    renderPage();

    await user.click(await screen.findByTestId("editing-queue-block"));
    expect(await screen.findByTestId("editing-add-readonly")).toBeTruthy();
    expect(screen.queryByTestId("editing-add-to-planner")).toBeNull();
    expect(screen.queryByTestId("editing-open-remake")).toBeNull();
  });
});
