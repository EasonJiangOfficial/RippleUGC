// @vitest-environment jsdom
/**
 * PlannerViewerBoard — the reused planner in RESTRICTED (read-mostly) mode.
 *
 * Money-safety is enforced by NEGATIVE assertions: even when the wire payload
 * is deliberately poisoned with a `hashtags` field and a `targets` array
 * carrying an account @handle, NONE of it may reach the DOM — the board never
 * reads those fields.
 *
 * Pinned (parity — requirements A/B/E):
 *  - SHOWS reference video + caption (read-only) ON THE ROW.
 *  - The SCRIPT is REMOVED from the row (req A) and only appears inside the
 *    read-only detail opened by clicking the row (req B).
 *  - HIDES hashtags + connected-account handles + every posting control.
 *  - EDITOR: gets the video link + Start action; clicking Start PATCHes
 *    /api/editor/videos/[id] and advances the row to the "Move to Feedback"
 *    finish affordance (req E — same FINISH transition as the button).
 *  - VA: read-only — NO Start/Finish, NO raw-video link.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";

// VideoThumbnail fetches a signed URL — stub it out.
vi.mock("@/components/posts/VideoThumbnail", () => ({
  VideoThumbnail: () => null,
}));

function plannerPayload(overrideVideoUrl: string | null) {
  return {
    campaigns: [
      { id: "camp-1", name: "Summer Campaign", color: "#ff0000", brandId: null, brand: null },
    ],
    posts: [
      {
        id: "post-1",
        status: "SCHEDULED",
        creativePhase: "EDITING",
        description: "Buy our SUMMER sale now",
        script: "Open with a hook about the heat",
        scheduledAt: "2026-07-03T09:00:00.000Z",
        campaignId: "camp-1",
        sortOrder: 1,
        editorState: "NOT_STARTED",
        video: {
          id: "vid-1",
          filename: "clip.mp4",
          durationSec: 30,
          thumbnailUrl: null,
          url: overrideVideoUrl,
        },
        referenceVideoType: "TREND_VIDEO",
        referenceVideoId: "ref-1",
        referenceVideoSnapshot: {
          title: "Viral dance clip",
          thumbnailUrl: null,
          videoUrl: null,
          postUrl: "https://www.tiktok.com/@x/video/123",
          platform: "tiktok",
          createdAt: "2026-07-01T00:00:00.000Z",
        },
        // ── POISON — must NEVER render: hashtags + connected-account handle ──
        hashtags: "#leaktag #secret",
        targets: [
          { connectedAccount: { username: "secret_handle", platform: "instagram" } },
        ],
      },
    ],
  };
}

function mockFetchOnceWith(payload: unknown) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    // Editor Start/Finish PATCH resolves ok.
    if (typeof url === "string" && url.startsWith("/api/editor/videos/")) {
      return Promise.resolve({ ok: true, json: async () => ({}) } as Response);
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => payload,
    } as Response);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("PlannerViewerBoard — EDITOR", () => {
  it("shows reference + caption on the row, KEEPS the script OFF the row, and HIDES hashtags + account handle", async () => {
    mockFetchOnceWith(plannerPayload("https://cdn.example.com/clip.mp4"));
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    // Shown on the row (read-only)
    expect(await screen.findByTestId("viewer-caption")).toHaveTextContent(
      "Buy our SUMMER sale now",
    );
    const ref = screen.getByTestId("viewer-reference");
    expect(ref).toHaveTextContent("Viral dance clip");
    expect(ref).toHaveAttribute("href", "https://www.tiktok.com/@x/video/123");

    // Req A: the SCRIPT is removed from the row — it must NOT be in the DOM
    // until the read-only detail is opened.
    expect(screen.queryByText("Open with a hook about the heat")).toBeNull();

    // HIDDEN — the poisoned hashtag + account handle never reach the DOM.
    expect(screen.queryByText(/leaktag/i)).toBeNull();
    expect(screen.queryByText(/secret_handle/)).toBeNull();
    expect(screen.queryByText(/#secret/)).toBeNull();

    // No posting controls at all.
    expect(
      screen.queryByRole("button", { name: /publish|schedule|post now|submit for/i }),
    ).toBeNull();
  });

  it("req B: clicking the row opens the read-only detail with the script (still no posting controls)", async () => {
    mockFetchOnceWith(plannerPayload("https://cdn.example.com/clip.mp4"));
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    const row = await screen.findByTestId("planner-viewer-row");
    fireEvent.click(row);

    // The detail (Modal) surfaces the script that the row deliberately omits.
    expect(
      await screen.findByText("Open with a hook about the heat"),
    ).toBeInTheDocument();
    // Read-only: still no posting controls leaked into the detail.
    expect(
      screen.queryByRole("button", { name: /publish|schedule|post now|submit for/i }),
    ).toBeNull();
    // Money-safety holds in the detail too.
    expect(screen.queryByText(/secret_handle/)).toBeNull();
    expect(screen.queryByText(/leaktag/i)).toBeNull();
  });

  it("gives editors the raw video link + a Start action that advances to the Feedback move (req E)", async () => {
    const fetchMock = mockFetchOnceWith(plannerPayload("https://cdn.example.com/clip.mp4"));
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    const link = await screen.findByTestId("viewer-video-link");
    expect(link).toHaveAttribute("href", "https://cdn.example.com/clip.mp4");

    const start = screen.getByTestId("viewer-start-editing");
    fireEvent.click(start);

    // PATCHes the editor workflow route with START.
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/editor/videos/post-1",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ action: "START" }),
        }),
      );
    });
    // Row advances to the "Move to Feedback" finish affordance (req E: this
    // button IS the move action — same FINISH transition as the creator board).
    const moveBtn = await screen.findByTestId("viewer-move-feedback");
    expect(moveBtn).toHaveTextContent(/move to feedback/i);
  });
});

describe("PlannerViewerBoard — VA", () => {
  it("is fully read-only: caption on the row, NO script on the row, no Start/Finish, no raw-video link", async () => {
    mockFetchOnceWith(plannerPayload(null));
    render(<PlannerViewerBoard dataEndpoint="/api/va/planner" viewerRole="VA" />);

    // Still shows the read field on the row.
    expect(await screen.findByTestId("viewer-caption")).toHaveTextContent(
      "Buy our SUMMER sale now",
    );
    // Req A: no script on the row for VAs either.
    expect(screen.queryByText("Open with a hook about the heat")).toBeNull();

    // No edit actions, no video file access, no posting.
    expect(screen.queryByRole("button", { name: /start editing/i })).toBeNull();
    expect(screen.queryByTestId("viewer-move-feedback")).toBeNull();
    expect(screen.queryByTestId("viewer-video-link")).toBeNull();
    expect(screen.queryByText(/secret_handle/)).toBeNull();
    expect(screen.queryByText(/leaktag/i)).toBeNull();
  });
});

// ── Durable revision note (owner directive 2026-07-10) — non-Ultra gap fix ──
describe("PlannerViewerBoard — latestRevisionNote (EDITOR only)", () => {
  function payloadWithNote(latestRevisionNote: string | null | undefined) {
    const payload = plannerPayload(null);
    return {
      ...payload,
      posts: [{ ...payload.posts[0], latestRevisionNote }],
    };
  }

  it("EDITOR sees the 'Changes requested' note when the post carries one", async () => {
    mockFetchOnceWith(payloadWithNote("Tighten the hook"));
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    const note = await screen.findByTestId("viewer-revision-note");
    expect(note).toHaveTextContent("Changes requested:");
    expect(note).toHaveTextContent("Tighten the hook");
  });

  it("EDITOR sees NOTHING when latestRevisionNote is null (never renders an empty box)", async () => {
    mockFetchOnceWith(payloadWithNote(null));
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    await screen.findByTestId("viewer-caption");
    expect(screen.queryByTestId("viewer-revision-note")).toBeNull();
  });

  it("EDITOR sees NOTHING when latestRevisionNote is undefined (field absent — VA/creator posts never carry it)", async () => {
    mockFetchOnceWith(plannerPayload(null)); // no latestRevisionNote key at all
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    await screen.findByTestId("viewer-caption");
    expect(screen.queryByTestId("viewer-revision-note")).toBeNull();
  });

  it("VA NEVER renders the revision note even if the payload carried one (defense in depth — role-gated)", async () => {
    mockFetchOnceWith(payloadWithNote("Should never show for a VA"));
    render(<PlannerViewerBoard dataEndpoint="/api/va/planner" viewerRole="VA" />);

    await screen.findByTestId("viewer-caption");
    expect(screen.queryByTestId("viewer-revision-note")).toBeNull();
    expect(screen.queryByText("Should never show for a VA")).toBeNull();
  });
});
