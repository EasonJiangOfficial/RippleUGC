// @vitest-environment jsdom
/**
 * PlannerViewerBoard — ADVERSARIAL parity coverage (Ultra Inc 8, area=frontend).
 *
 * Complements PlannerViewerBoard.test.tsx. These tests exercise the REAL failure
 * modes of the read-mostly board and FAIL loudly if the code is wrong:
 *
 *  - Req A: reference THUMBNAIL renders (an <img> with the snapshot src) when a
 *    reference is attached; a CLEAN "No reference" placeholder (no broken img)
 *    when it is not.
 *  - Req C: BOTH the EDITING and FEEDBACK sections render — a finished post
 *    lands in the amber Feedback section, not vanished, not still in Editing.
 *  - Req E, REWRITTEN 2026-08-28: SENDING THE FINISHED VIDEO **IS** the FINISH
 *    transition. The owner removed the separate "Move to Feedback" button —
 *    *"why is there a move to feedback button if the editor submits the video
 *    it should move to feedback automatically"*. So these cases now pin that
 *    the button is ABSENT, that the delivery upload fires FINISH EXACTLY ONCE
 *    carrying the cut's id (never a stray START, never a double-submit) and
 *    re-homes the row into Feedback, and that a FAILED upload advances
 *    NOTHING — no PATCH at all, the row stays in Editing.
 *  - Req F (display): the accumulated net-edit-time pill renders on a finished
 *    row ("took 42m · 2 breaks").
 *  - Req D, REVERSED 2026-08-26: there must be NO pause/resume affordance. The
 *    owner removed it — *"there should be no pause button what does pause even
 *    mean"*. These two cases used to assert the buttons EXISTED; they now pin
 *    their ABSENCE, including on a row that still carries an open break, so the
 *    control cannot quietly return. The EditBreak model / route / net-time
 *    maths stay (historic `editNetMs` + `editBreakCount` feed the editor
 *    dashboard) — only the UI is gone.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";
import type {
  ViewerEditorState,
  ViewerPlannerPost,
} from "@/lib/planner/viewer-post";

// The uploaded-video thumbnail fetches a signed URL — stub it. (The REFERENCE
// thumbnail is a plain <img>, NOT this component, so it is unaffected.)
vi.mock("@/components/posts/VideoThumbnail", () => ({
  VideoThumbnail: () => null,
}));

// The delivery upload is the thing that now drives FINISH, so it is the seam
// these tests control. Keep the real constants — the base URL an editor uploads
// through is load-bearing (middleware confines them to /api/editor).
const uploadVideoFileMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/upload/video-upload", async () => {
  const real = await vi.importActual<typeof import("@/lib/upload/video-upload")>(
    "@/lib/upload/video-upload",
  );
  return { ...real, uploadVideoFile: (...a: unknown[]) => uploadVideoFileMock(...a) };
});

/** The hidden <input type="file"> behind "Send finished video". */
function deliveryInput(): HTMLInputElement {
  const el = document.querySelector('input[type="file"]') as HTMLInputElement | null;
  expect(el).not.toBeNull();
  return el!;
}

function dropFile(input: HTMLInputElement, name = "final-cut.mp4") {
  const file = new File(["x"], name, { type: "video/mp4" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  fireEvent.change(input);
}

function finishCalls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter(
    ([url, init]) =>
      url === "/api/editor/videos/post-1" &&
      (init as RequestInit | undefined)?.method === "PATCH" &&
      typeof (init as RequestInit).body === "string" &&
      ((init as RequestInit).body as string).includes("FINISH"),
  );
}

type PostOverride = Partial<ViewerPlannerPost> & { id: string };

function makePost(o: PostOverride): ViewerPlannerPost {
  return {
    id: o.id,
    status: o.status ?? "SCHEDULED",
    creativePhase: o.creativePhase ?? "EDITING",
    description: o.description ?? `Caption for ${o.id}`,
    script: o.script ?? `Script for ${o.id}`,
    scheduledAt: o.scheduledAt ?? "2026-07-03T09:00:00.000Z",
    campaignId: o.campaignId ?? "camp-1",
    sortOrder: o.sortOrder ?? 1,
    editorState: o.editorState ?? "NOT_STARTED",
    video: o.video ?? { id: `vid-${o.id}`, filename: "clip.mp4", durationSec: 30, thumbnailUrl: null, url: null },
    referenceVideoType: o.referenceVideoType ?? null,
    referenceVideoId: o.referenceVideoId ?? null,
    referenceVideoSnapshot: o.referenceVideoSnapshot ?? null,
    editNetMs: o.editNetMs,
    editBreakCount: o.editBreakCount,
    openBreak: o.openBreak,
  };
}

function payload(posts: ViewerPlannerPost[]) {
  return {
    campaigns: [
      { id: "camp-1", name: "Summer Campaign", color: "#ff0000", brandId: null, brand: null },
    ],
    posts,
  };
}

function mockFetch(payloadObj: unknown, finished = { creativePhase: "FEEDBACK", editorState: "DONE" }) {
  const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
    if (typeof url === "string" && url.startsWith("/api/editor/videos/")) {
      return Promise.resolve({ ok: true, json: async () => finished } as Response);
    }
    return Promise.resolve({ ok: true, status: 200, json: async () => payloadObj } as Response);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const REF_SNAPSHOT = {
  title: "Viral dance clip",
  thumbnailUrl: "https://cdn.example.com/ref-thumb.jpg",
  videoUrl: null,
  postUrl: "https://www.tiktok.com/@x/video/123",
  platform: "tiktok",
  createdAt: "2026-07-01T00:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("Req A — reference thumbnail vs clean placeholder", () => {
  it("renders the reference THUMBNAIL (an <img> with the snapshot src) when a reference is attached", async () => {
    mockFetch(
      payload([
        makePost({
          id: "post-1",
          referenceVideoType: "TREND_VIDEO",
          referenceVideoId: "ref-1",
          referenceVideoSnapshot: REF_SNAPSHOT,
        }),
      ]),
    );
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    const ref = await screen.findByTestId("viewer-reference");
    // The bare "No reference" placeholder must NOT be present when linked.
    expect(screen.queryByTestId("viewer-reference-empty")).toBeNull();
    // A real <img> affordance with the snapshot thumbnail src.
    const img = ref.querySelector("img");
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute("src", "https://cdn.example.com/ref-thumb.jpg");
    expect(ref).toHaveAttribute("href", "https://www.tiktok.com/@x/video/123");
  });

  it("renders a CLEAN 'No reference' placeholder (no broken <img>) when no reference is attached", async () => {
    mockFetch(
      payload([
        makePost({
          id: "post-1",
          referenceVideoType: null,
          referenceVideoId: null,
          referenceVideoSnapshot: null,
        }),
      ]),
    );
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    const empty = await screen.findByTestId("viewer-reference-empty");
    expect(empty).toHaveTextContent("No reference");
    // No linked reference chip and no dangling <img> in the placeholder.
    expect(screen.queryByTestId("viewer-reference")).toBeNull();
    expect(empty.querySelector("img")).toBeNull();
  });
});

describe("Req C — both EDITING and FEEDBACK sections render", () => {
  it("puts a finished post in the amber Feedback section, keeps an in-progress post in Editing, and shows both", async () => {
    mockFetch(
      payload([
        makePost({ id: "edit-1", creativePhase: "EDITING", editorState: "NOT_STARTED", description: "Still editing this one" }),
        makePost({
          id: "done-1",
          creativePhase: "FEEDBACK",
          editorState: "DONE",
          description: "Finished awaiting review",
          editNetMs: 2_520_000, // 42m
          editBreakCount: 2,
        }),
      ]),
    );
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    // Both phase section headers present (req C).
    const editingHeader = await screen.findByRole("button", { name: /^Editing/ });
    const feedbackHeader = screen.getByRole("button", { name: /^Feedback/ });
    expect(editingHeader).toBeInTheDocument();
    expect(feedbackHeader).toBeInTheDocument();

    // The finished post is present with the Done badge (req C: not vanished).
    expect(screen.getByText("Finished awaiting review")).toBeInTheDocument();
    expect(screen.getByText("Done")).toBeInTheDocument();

    // Req F display: the accumulated net-time pill on the finished row.
    const editTime = screen.getByTestId("viewer-edit-time");
    expect(editTime).toHaveTextContent("took 42m · 2 breaks");

    // Sanity: the finished post is NOT sitting in the EDITING phase group. Its
    // section (aria-labelledby viewer-phase-FEEDBACK) owns the finished caption.
    const feedbackSection = document.querySelector(
      'section[aria-labelledby="viewer-phase-FEEDBACK"]',
    ) as HTMLElement;
    expect(feedbackSection).not.toBeNull();
    expect(within(feedbackSection).getByText("Finished awaiting review")).toBeInTheDocument();
  });
});

/**
 * Req E, REWRITTEN 2026-08-28 — the owner deleted the manual advance.
 *
 * *"why is there a move to feedback button if the editor submits the video it
 * should move to feedback automatically"* / *"there shouldnt need to be a
 * button for it"*. Sending the finished video IS the hand-off; a second,
 * separate click was a step an editor could forget, which stranded the post in
 * EDITING with the creator waiting.
 *
 * ⛔ These cases are NOT deleted. They are inverted: what used to assert the
 * button EXISTS and works now asserts it is GONE and that the delivery does the
 * same transition on its own.
 */
describe("Req E — sending the finished video IS the Finish transition", () => {
  it("has NO 'Move to Feedback' button on an in-progress row — the delivery control is the only hand-off", async () => {
    mockFetch(
      payload([
        makePost({ id: "post-1", creativePhase: "EDITING", editorState: "IN_PROGRESS" }),
      ]),
    );
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    expect(await screen.findByTestId("viewer-deliver-edit")).toBeInTheDocument();
    expect(screen.queryByTestId("viewer-move-feedback")).toBeNull();
    expect(screen.queryByRole("button", { name: /move to feedback/i })).toBeNull();
  });

  it("uploading the cut PATCHes FINISH exactly once CARRYING the video id (no stray START, no double-submit) and re-homes the row into Feedback", async () => {
    uploadVideoFileMock.mockResolvedValue({ videoId: "vid-delivered-1" });
    const fetchMock = mockFetch(
      payload([
        makePost({
          id: "post-1",
          creativePhase: "EDITING",
          editorState: "IN_PROGRESS",
          description: "Move me to feedback",
        }),
      ]),
    );
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    await screen.findByTestId("viewer-deliver-edit");
    dropFile(deliveryInput());

    // The cut rides the SAME request as the transition — one PATCH, not two.
    await waitFor(() => {
      const calls = finishCalls(fetchMock);
      expect(calls).toHaveLength(1);
      expect(JSON.parse((calls[0][1] as RequestInit).body as string)).toEqual({
        action: "FINISH",
        deliveredVideoId: "vid-delivered-1",
      });
    });
    // The delivery must NOT masquerade as a START.
    const startCalls = fetchMock.mock.calls.filter(
      ([url, init]) =>
        url === "/api/editor/videos/post-1" &&
        typeof (init as RequestInit | undefined)?.body === "string" &&
        ((init as RequestInit).body as string).includes("START"),
    );
    expect(startCalls).toHaveLength(0);

    // Row moves to Feedback on its own: the delivery control is gone, the
    // Feedback section owns the row.
    await waitFor(() => expect(screen.queryByTestId("viewer-deliver-edit")).toBeNull());
    const feedbackSection = document.querySelector(
      'section[aria-labelledby="viewer-phase-FEEDBACK"]',
    ) as HTMLElement;
    expect(feedbackSection).not.toBeNull();
    expect(within(feedbackSection).getByText("Move me to feedback")).toBeInTheDocument();
  });

  it("a FAILED upload advances NOTHING — no PATCH at all, and no half-moved row", async () => {
    uploadVideoFileMock.mockRejectedValue(new Error("Couldn't upload that video."));
    const fetchMock = mockFetch(
      payload([
        makePost({ id: "post-1", creativePhase: "EDITING", editorState: "IN_PROGRESS" }),
      ]),
    );
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    await screen.findByTestId("viewer-deliver-edit");
    dropFile(deliveryInput());

    await screen.findByText("Couldn't upload that video.");
    // No FINISH was ever sent, so the server row cannot be FEEDBACK-with-no-cut.
    expect(finishCalls(fetchMock)).toHaveLength(0);
    // ...and there is no manual escape hatch on this board that could half-move it.
    expect(screen.queryByTestId("viewer-move-feedback")).toBeNull();
  });

  it("a FINISH the server refuses leaves the row in Editing — it does not optimistically claim Feedback", async () => {
    uploadVideoFileMock.mockResolvedValue({ videoId: "vid-delivered-1" });
    const payloadObj = payload([
      makePost({
        id: "post-1",
        creativePhase: "EDITING",
        editorState: "IN_PROGRESS",
        description: "Stays in editing",
      }),
    ]);
    const fetchMock = vi.fn((url: string) => {
      if (typeof url === "string" && url.startsWith("/api/editor/videos/")) {
        return Promise.resolve({ ok: false, status: 409, json: async () => ({ error: "Job changed" }) } as Response);
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => payloadObj } as Response);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    await screen.findByTestId("viewer-deliver-edit");
    dropFile(deliveryInput());

    await waitFor(() => expect(finishCalls(fetchMock)).toHaveLength(1));
    // Still actionable, still in Editing — the editor can retry.
    await waitFor(() =>
      expect(screen.getByTestId("viewer-deliver-edit")).not.toBeDisabled(),
    );
    const editingSection = document.querySelector(
      'section[aria-labelledby="viewer-phase-EDITING"]',
    ) as HTMLElement;
    expect(editingSection).not.toBeNull();
    expect(within(editingSection).getByText("Stays in editing")).toBeInTheDocument();
  });
});

describe("Req D REVERSED — no pause/resume affordance (owner removed it)", () => {
  const inProgress: PostOverride = {
    id: "post-1",
    creativePhase: "EDITING",
    editorState: "IN_PROGRESS" as ViewerEditorState,
  };

  it("shows NO 'Pause editing' control on an in-progress row", async () => {
    mockFetch(payload([makePost(inProgress)]));
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);
    await screen.findByTestId("planner-viewer-row");
    expect(screen.queryByTestId("viewer-pause-editing")).toBeNull();
    expect(screen.queryByRole("button", { name: /pause editing/i })).toBeNull();
    // ...and the row is still actionable, so removing the control did not
    // remove the workflow. (The hand-off is the delivery now — "Move to
    // Feedback" was removed too, 2026-08-28.)
    expect(screen.getByTestId("viewer-deliver-edit")).toBeInTheDocument();
    expect(screen.queryByTestId("viewer-move-feedback")).toBeNull();
  });

  it("shows NO 'Resume editing' control and no Paused chip while a break is open — a paused row renders as plain in-progress, and FINISH closes the break server-side", async () => {
    mockFetch(
      payload([
        makePost({
          ...inProgress,
          openBreak: { id: "brk-1", startedAt: "2026-07-03T10:00:00.000Z" },
        }),
      ]),
    );
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);
    await screen.findByTestId("planner-viewer-row");
    expect(screen.queryByTestId("viewer-resume-editing")).toBeNull();
    expect(screen.queryByRole("button", { name: /resume editing/i })).toBeNull();
    expect(screen.queryByTestId("viewer-paused-chip")).toBeNull();
    expect(screen.getByTestId("viewer-deliver-edit")).toBeInTheDocument();
    expect(screen.queryByTestId("viewer-move-feedback")).toBeNull();
  });
});

/**
 * A FAILED ACTION IS SAID, AND SAID ON THE ROW.
 *
 * Two defects, one shape. `finishEditing` and `startEditing` used to `return`
 * on `!res.ok`, so an editor whose delivery was refused (403 "another editor
 * owns this session" — a supported two-editors-on-one-creator config) uploaded
 * an entire cut and was told NOTHING; the only feedback loop left was to upload
 * it again. And a failed UPLOAD called `setError`, the LOAD error state, which
 * replaces the entire board with one red line recoverable only by reloading.
 */
describe("action failures are visible, and do not delete the board", () => {
  it("names a refused FINISH on the row, instead of failing silently", async () => {
    uploadVideoFileMock.mockResolvedValue({ videoId: "vid-delivered-1" });
    const payloadObj = payload([
      makePost({
        id: "post-1",
        creativePhase: "EDITING",
        editorState: "IN_PROGRESS",
        description: "Two editors, one creator",
      }),
    ]);
    const fetchMock = vi.fn((url: string) => {
      if (typeof url === "string" && url.startsWith("/api/editor/videos/")) {
        return Promise.resolve({
          ok: false,
          status: 403,
          json: async () => ({ error: "Not your job" }),
        } as Response);
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => payloadObj,
      } as Response);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    await screen.findByTestId("viewer-deliver-edit");
    dropFile(deliveryInput());

    await waitFor(() => expect(finishCalls(fetchMock)).toHaveLength(1));
    const said = await screen.findByTestId("viewer-action-error");
    // 403 is the one status with a cause the editor can act on, so it is named.
    expect(said.textContent).toContain("Another editor owns this session");
    // The row — and the retry — are still there.
    expect(screen.getByTestId("planner-viewer-row")).toBeInTheDocument();
    expect(screen.getByTestId("viewer-deliver-edit")).not.toBeDisabled();
  });

  it("keeps the whole board on a failed upload, showing the reason on the row", async () => {
    uploadVideoFileMock.mockRejectedValue(new Error("Couldn't upload that video."));
    mockFetch(
      payload([
        makePost({
          id: "post-1",
          creativePhase: "EDITING",
          editorState: "IN_PROGRESS",
          description: "Still here after the failure",
        }),
        makePost({
          id: "post-2",
          creativePhase: "EDITING",
          editorState: "NOT_STARTED",
          description: "And so is this one",
        }),
      ]),
    );
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    await screen.findByTestId("viewer-deliver-edit");
    dropFile(deliveryInput());

    const said = await screen.findByTestId("viewer-action-error");
    expect(said.textContent).toContain("Couldn't upload that video.");
    // ⛔ THE POINT: both rows survive. `setError` used to replace all of this
    // with a single line, so recovery meant reloading the page.
    expect(screen.getAllByTestId("planner-viewer-row")).toHaveLength(2);
    expect(screen.getByText("And so is this one")).toBeInTheDocument();
    // And the failure is attached to the row it happened on, not the other one.
    expect(screen.getAllByTestId("viewer-action-error")).toHaveLength(1);
  });
});


it("keeps the creator's chosen column from the authoritative FINISH response", async () => {
  uploadVideoFileMock.mockResolvedValue({ videoId: "vid-delivered-1" });
  mockFetch(payload([makePost({ id: "post-1", creativePhase: "FILMING", editorState: "IN_PROGRESS", description: "Keep my column" })]), { creativePhase: "FILMING", editorState: "DONE" });
  render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);
  await screen.findByTestId("viewer-deliver-edit");
  dropFile(deliveryInput());
  await waitFor(() => expect(screen.queryByTestId("viewer-deliver-edit")).toBeNull());
  expect(document.querySelector('section[aria-labelledby="viewer-phase-FILMING"]')).toHaveTextContent("Keep my column");
  expect(document.querySelector('section[aria-labelledby="viewer-phase-FEEDBACK"]')).toBeNull();
});
