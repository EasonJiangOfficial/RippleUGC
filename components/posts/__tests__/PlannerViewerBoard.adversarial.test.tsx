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
 *  - Req E: "Move to Feedback" fires the FINISH transition EXACTLY ONCE (never a
 *    stray START, never a double-submit) and re-homes the row into Feedback.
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

function mockFetch(payloadObj: unknown) {
  const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
    if (typeof url === "string" && url.startsWith("/api/editor/videos/")) {
      return Promise.resolve({ ok: true, json: async () => ({}) } as Response);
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

describe("Req E — Move to Feedback IS the Finish transition, fired exactly once", () => {
  it("PATCHes FINISH exactly once (no stray START, no double-submit) and re-homes the row into Feedback", async () => {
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

    const move = await screen.findByTestId("viewer-move-feedback");
    expect(move).toHaveTextContent(/move to feedback/i);
    fireEvent.click(move);

    // Exactly one FINISH PATCH to the editor workflow route.
    await waitFor(() => {
      const finishCalls = fetchMock.mock.calls.filter(
        ([url, init]) =>
          url === "/api/editor/videos/post-1" &&
          (init as RequestInit | undefined)?.method === "PATCH" &&
          typeof (init as RequestInit).body === "string" &&
          ((init as RequestInit).body as string).includes("FINISH"),
      );
      expect(finishCalls).toHaveLength(1);
    });
    // The move must NOT masquerade as a START.
    const startCalls = fetchMock.mock.calls.filter(
      ([url, init]) =>
        url === "/api/editor/videos/post-1" &&
        typeof (init as RequestInit | undefined)?.body === "string" &&
        ((init as RequestInit).body as string).includes("START"),
    );
    expect(startCalls).toHaveLength(0);

    // Row moves to Feedback: the move button is gone, the Feedback section owns it.
    await waitFor(() => expect(screen.queryByTestId("viewer-move-feedback")).toBeNull());
    const feedbackSection = document.querySelector(
      'section[aria-labelledby="viewer-phase-FEEDBACK"]',
    ) as HTMLElement;
    expect(feedbackSection).not.toBeNull();
    expect(within(feedbackSection).getByText("Move me to feedback")).toBeInTheDocument();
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
    // remove the workflow.
    expect(screen.getByTestId("viewer-move-feedback")).toBeInTheDocument();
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
    expect(screen.getByTestId("viewer-move-feedback")).toBeInTheDocument();
  });
});
