// @vitest-environment jsdom
/**
 * CompletedVideosSection — ADVERSARIAL coverage (Ultra Inc 8, requirement G).
 *
 * The community/admin editor drill-down lists EVERY finished edit with its NET
 * editing time + closed-break count + revision rounds, each row click-to-open on
 * the SHARED read-only detail. These tests FAIL if the code is wrong:
 *  - the net-time / break / rounds / campaign+creator line renders correctly,
 *  - "—" shows when there is no net time (never a phantom "took 0s"),
 *  - clicking a row opens the detail for the RIGHT post,
 *  - a row without a money-free post payload is NOT clickable (no bogus button),
 *  - NO money field ($/payout/earnings) reaches the drill-down DOM,
 *  - the empty state is honest.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  CompletedVideosSection,
  type CompletedPost,
} from "@/components/team/CompletedVideosSection";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";

vi.mock("@/components/posts/VideoThumbnail", () => ({
  VideoThumbnail: () => null,
}));

function viewerPost(id: string, script: string): ViewerPlannerPost {
  return {
    id,
    status: "SCHEDULED",
    creativePhase: "FEEDBACK",
    description: `Caption ${id}`,
    script,
    scheduledAt: "2026-07-03T09:00:00.000Z",
    campaignId: "camp-1",
    sortOrder: 1,
    editorState: "DONE",
    video: { id: `vid-${id}`, filename: null, durationSec: null, thumbnailUrl: null, url: null },
    referenceVideoType: null,
    referenceVideoId: null,
    referenceVideoSnapshot: null,
  };
}

function completed(o: Partial<CompletedPost> & { id: string }): CompletedPost {
  return {
    id: o.id,
    description: o.description ?? `Finished ${o.id}`,
    editNetMs: o.editNetMs ?? null,
    editBreakCount: o.editBreakCount ?? null,
    editDoneAt: o.editDoneAt ?? "2026-07-08T14:00:00.000Z",
    editRevisionCount: o.editRevisionCount ?? null,
    campaign: o.campaign ?? { id: "camp-1", name: "Summer Campaign" },
    studentName: o.studentName ?? "Jane Doe",
    video: o.video ?? { id: `vid-${o.id}`, thumbnailUrl: null },
    post: o.post,
  };
}

describe("CompletedVideosSection — requirement G drill-down", () => {
  it("renders net-time + break count + rounds + campaign/creator on a completed row", () => {
    render(
      <CompletedVideosSection
        posts={[
          completed({
            id: "c1",
            description: "Summer haul edit",
            editNetMs: 2_520_000, // 42m
            editBreakCount: 2,
            editRevisionCount: 3,
            campaign: { id: "camp-1", name: "Acme Summer" },
            studentName: "Jane Doe",
            post: viewerPost("p-1", "ALPHA"),
          }),
        ]}
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByText("Summer haul edit")).toBeInTheDocument();
    // NET time + closed-break count (money-free label).
    expect(screen.getByText("took 42m · 2 breaks")).toBeInTheDocument();
    // Campaign · creator · date · rounds meta line.
    expect(
      screen.getByText(/Acme Summer · Jane Doe · Jul 8 · 3 rounds/),
    ).toBeInTheDocument();
  });

  it("shows '—' (not a phantom duration) when a finished post has no net time", () => {
    render(
      <CompletedVideosSection
        posts={[completed({ id: "c1", editNetMs: null, editBreakCount: null, post: viewerPost("p-1", "X") })]}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.queryByText(/took/)).toBeNull();
  });

  it("opens the read-only detail for the RIGHT post when a row is clicked", () => {
    const postA = viewerPost("p-A", "ALPHA");
    const postB = viewerPost("p-B", "BRAVO");
    const onSelect = vi.fn();
    render(
      <CompletedVideosSection
        posts={[
          completed({ id: "c1", description: "Alpha edit", post: postA }),
          completed({ id: "c2", description: "Bravo edit", post: postB }),
        ]}
        onSelect={onSelect}
      />,
    );

    const rows = screen.getAllByTestId("completed-post-row");
    expect(rows).toHaveLength(2);
    fireEvent.click(rows[1]);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(postB);
    expect(onSelect).not.toHaveBeenCalledWith(postA);
  });

  it("does NOT make a row clickable when it carries no money-free post payload", () => {
    render(
      <CompletedVideosSection
        posts={[completed({ id: "c1", description: "No-payload edit", post: null })]}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("completed-post-row")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    // The content still renders (just not click-to-open).
    expect(screen.getByText("No-payload edit")).toBeInTheDocument();
  });

  it("leaks NO money field into the drill-down DOM", () => {
    const { container } = render(
      <CompletedVideosSection
        posts={[
          completed({
            id: "c1",
            editNetMs: 2_520_000,
            editBreakCount: 1,
            post: viewerPost("p-1", "ALPHA"),
          }),
        ]}
        onSelect={vi.fn()}
      />,
    );
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/\$\d/);
    expect(text).not.toMatch(/payout|earnings|earned/i);
  });

  it("shows an honest empty state when the editor has no completed videos", () => {
    render(<CompletedVideosSection posts={[]} onSelect={vi.fn()} />);
    expect(
      screen.getByText("No completed videos in this period yet."),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("completed-post-row")).toBeNull();
  });
});
