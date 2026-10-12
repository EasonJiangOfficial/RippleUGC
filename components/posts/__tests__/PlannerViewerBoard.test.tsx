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
 *    /api/editor/videos/[id] and advances the row to the "Send finished video"
 *    delivery control — which IS the FINISH transition (req E).
 *    ⛔ There is deliberately NO "Move to Feedback" button any more. Owner,
 *    2026-08-28: *"why is there a move to feedback button if the editor submits
 *    the video it should move to feedback automatically"*. This case was NOT
 *    deleted, it was inverted: it pins the delivery control's presence and the
 *    manual button's absence.
 *  - VA: read-only — NO Start/Finish, NO raw-video link.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";
import { ROW_LIMIT_PER_BRAND } from "@/lib/planner/collapse-state";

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

  it("gives editors the raw video link + a Start action that advances to the delivery control, with NO manual 'Move to Feedback' (req E)", async () => {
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
    // Row advances to the "Send finished video" affordance (req E: sending the
    // cut IS the move — the FINISH request carries the video id, so the phase
    // flip and the delivery land together and cannot disagree).
    const deliverBtn = await screen.findByTestId("viewer-deliver-edit");
    expect(deliverBtn).toHaveTextContent(/send finished video/i);
    // The owner removed the second, manual click (2026-08-28) — an editor who
    // uploaded and forgot it left the post stranded in EDITING.
    expect(screen.queryByTestId("viewer-move-feedback")).toBeNull();
    expect(screen.queryByRole("button", { name: /move to feedback/i })).toBeNull();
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
    expect(screen.queryByTestId("viewer-deliver-edit")).toBeNull();
    expect(screen.queryByTestId("viewer-video-link")).toBeNull();
    expect(screen.queryByText(/secret_handle/)).toBeNull();
    expect(screen.queryByText(/leaktag/i)).toBeNull();
  });
});

describe("PlannerViewerBoard — creator hand-off note (EDITOR only)", () => {
  function payloadWithHandOff(handOffNote: string | null) {
    const payload = plannerPayload(null);
    return { ...payload, posts: [{ ...payload.posts[0], handOffNote }] };
  }

  it("EDITOR sees a two-line preview of the creator's note", async () => {
    mockFetchOnceWith(payloadWithHandOff("Open on the reveal. Keep it under 20 seconds."));
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);
    const note = await screen.findByTestId("viewer-handoff-note-preview");
    expect(note).toHaveTextContent("Notes from the creator:");
    expect(note).toHaveTextContent("Open on the reveal.");
    expect(note.className).toContain("line-clamp-2");
  });

  it("EDITOR sees nothing when the note is null", async () => {
    mockFetchOnceWith(payloadWithHandOff(null));
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);
    await screen.findByTestId("viewer-caption");
    expect(screen.queryByTestId("viewer-handoff-note-preview")).toBeNull();
  });

  it("VA never sees it, even if the payload carried one", async () => {
    mockFetchOnceWith(payloadWithHandOff("Should never show for a VA"));
    render(<PlannerViewerBoard dataEndpoint="/api/va/planner" viewerRole="VA" />);
    await screen.findByTestId("viewer-caption");
    expect(screen.queryByTestId("viewer-handoff-note-preview")).toBeNull();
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

/**
 * THE LOAD LIMIT — owner, 2026-08-26: *"there should be a load limit on these
 * like whats on the creator post planner"*. Expanding FEEDBACK rendered all 57
 * rows at once.
 *
 * The cap is NOT a new number: it is `ROW_LIMIT_PER_BRAND` from
 * `lib/planner/collapse-state.ts`, sliced by the very `sliceBrandPosts` the
 * creator planner uses, with the same "Show all (N)" / "Show less" copy. This
 * test imports the constant rather than writing 10, so raising it in one place
 * cannot leave the two planners disagreeing.
 */
describe("PlannerViewerBoard — per-brand row cap (parity with the creator planner)", () => {
  const many = (n: number) => ({
    campaigns: [
      { id: "camp-1", name: "Summer Campaign", color: "#ff0000", brandId: null, brand: null },
    ],
    posts: Array.from({ length: n }, (_, i) => ({
      id: `post-${i}`,
      status: "SCHEDULED",
      creativePhase: "FEEDBACK",
      description: `Row number ${i}`,
      script: null,
      scheduledAt: "2026-07-03T09:00:00.000Z",
      campaignId: "camp-1",
      sortOrder: n - i,
      editorState: "DONE",
      video: null,
      referenceVideoType: null,
      referenceVideoId: null,
      referenceVideoSnapshot: null,
    })),
  });

  it(`renders only the first ROW_LIMIT_PER_BRAND rows and offers "Show all (N)"`, async () => {
    mockFetchOnceWith(many(57));
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    await screen.findAllByTestId("planner-viewer-row");
    expect(screen.getAllByTestId("planner-viewer-row")).toHaveLength(
      ROW_LIMIT_PER_BRAND,
    );
    expect(screen.getByTestId("viewer-show-all")).toHaveTextContent("Show all (57)");
  });

  it("expands to every row on click, and collapses back", async () => {
    mockFetchOnceWith(many(57));
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    await screen.findAllByTestId("planner-viewer-row");
    fireEvent.click(screen.getByTestId("viewer-show-all"));
    await waitFor(() =>
      expect(screen.getAllByTestId("planner-viewer-row")).toHaveLength(57),
    );
    expect(screen.getByTestId("viewer-show-all")).toHaveTextContent("Show less");

    fireEvent.click(screen.getByTestId("viewer-show-all"));
    await waitFor(() =>
      expect(screen.getAllByTestId("planner-viewer-row")).toHaveLength(
        ROW_LIMIT_PER_BRAND,
      ),
    );
  });

  it("draws no control at all when the brand fits inside the cap", async () => {
    mockFetchOnceWith(many(3));
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    await screen.findAllByTestId("planner-viewer-row");
    expect(screen.queryByTestId("viewer-show-all")).toBeNull();
  });

  /**
   * CLICK-TO-OPEN CANNOT DESYNC. PostPlannerTable carries a warning
   * (`PostPlannerTable.tsx` ~L1083) that rows hidden behind "Show all" must not
   * diverge from its dnd id list — that board sorts by INDEX. This board has no
   * DnD at all and opens a row by handing the POST OBJECT to `onOpen`, never an
   * index, so a hidden row cannot mis-target. Pinned: the row that opens after
   * expanding is the row that was clicked, not the one at that position before.
   */
  it("opens the clicked row's detail after expanding — no index drift", async () => {
    mockFetchOnceWith(many(57));
    render(<PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />);

    await screen.findAllByTestId("planner-viewer-row");
    fireEvent.click(screen.getByTestId("viewer-show-all"));
    await waitFor(() =>
      expect(screen.getAllByTestId("planner-viewer-row")).toHaveLength(57),
    );
    // Row 42 was HIDDEN before the expansion — clicking it must open row 42.
    fireEvent.click(screen.getAllByTestId("planner-viewer-row")[42]);
    expect(await screen.findByRole("dialog")).toHaveTextContent("Row number 42");
  });
});
