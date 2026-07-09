// @vitest-environment jsdom
/**
 * WorkspaceActivityFeed — ADVERSARIAL coverage (Ultra Inc 8, requirement H).
 *
 * The editor "Recent activity" feed must be IN-DEPTH and CLICK-TO-OPEN:
 *  - renders the enriched message + subtitle (campaign/creator) + duration label
 *    + a video thumbnail,
 *  - a row carrying a money-free `post` becomes a BUTTON that opens the shared
 *    read-only detail for the RIGHT post (onSelect receives that exact item),
 *  - a row WITHOUT a post falls back to its `href` Link (no bogus button),
 *  - NO money field (payout / earnings / $) ever reaches the feed DOM.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { WorkspaceActivityFeed } from "@/components/workspace/dashboard/WorkspaceActivityFeed";
import type {
  WorkspaceActivityItem,
} from "@/components/workspace/dashboard/types";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";

vi.mock("@/components/posts/VideoThumbnail", () => ({
  VideoThumbnail: ({ videoId }: { videoId: string }) => (
    <div data-testid="video-thumb" data-video-id={videoId} />
  ),
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

function post(id: string, script: string): ViewerPlannerPost {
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

describe("WorkspaceActivityFeed — requirement H depth + click-to-open", () => {
  it("renders the enriched message, subtitle, duration label and video thumbnail", () => {
    const items: WorkspaceActivityItem[] = [
      {
        id: "a1",
        message: "Eason Jiang finished “Summer haul” edit",
        timestamp: "2026-07-08T14:00:00.000Z",
        subtitle: "Acme · Jane Doe",
        durationLabel: "took 42m · 2 breaks",
        thumbnailVideoId: "vid-77",
        post: post("p-1", "ALPHA"),
      },
    ];
    render(<WorkspaceActivityFeed items={items} onSelect={vi.fn()} />);

    expect(screen.getByText("Eason Jiang finished “Summer haul” edit")).toBeInTheDocument();
    expect(screen.getByText("Acme · Jane Doe")).toBeInTheDocument();
    expect(screen.getByText("took 42m · 2 breaks")).toBeInTheDocument();
    const thumb = screen.getByTestId("video-thumb");
    expect(thumb).toHaveAttribute("data-video-id", "vid-77");
  });

  it("opens the detail for the RIGHT post — onSelect receives the exact clicked item", () => {
    const itemA: WorkspaceActivityItem = {
      id: "a1",
      message: "finished ALPHA post",
      timestamp: "2026-07-08T14:00:00.000Z",
      post: post("p-A", "ALPHA"),
    };
    const itemB: WorkspaceActivityItem = {
      id: "a2",
      message: "finished BRAVO post",
      timestamp: "2026-07-08T13:00:00.000Z",
      post: post("p-B", "BRAVO"),
    };
    const onSelect = vi.fn();
    render(<WorkspaceActivityFeed items={[itemA, itemB]} onSelect={onSelect} />);

    // Both enriched rows are buttons (they carry a post).
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(2);

    fireEvent.click(screen.getByText("finished BRAVO post"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(itemB);
    // Never the wrong item.
    expect(onSelect).not.toHaveBeenCalledWith(itemA);
  });

  it("falls back to an href Link (NOT a button) when a row has no post payload", () => {
    const items: WorkspaceActivityItem[] = [
      {
        id: "a1",
        message: "plain activity line",
        timestamp: "2026-07-08T14:00:00.000Z",
        href: "/editor/some-post",
        // no `post` → not click-to-open
      },
    ];
    render(<WorkspaceActivityFeed items={items} onSelect={vi.fn()} />);

    // No button rendered for a post-less row even though onSelect is provided.
    expect(screen.queryByRole("button")).toBeNull();
    const link = screen.getByRole("link");
    expect(link).toHaveAttribute("href", "/editor/some-post");
  });

  it("leaks NO money field into the feed DOM (no $, payout, or earnings)", () => {
    const items: WorkspaceActivityItem[] = [
      {
        id: "a1",
        message: "Eason Jiang finished “Summer haul” edit",
        timestamp: "2026-07-08T14:00:00.000Z",
        subtitle: "Acme · Jane Doe",
        durationLabel: "took 42m · 2 breaks",
        thumbnailVideoId: "vid-77",
        post: post("p-1", "ALPHA"),
      },
    ];
    const { container } = render(
      <WorkspaceActivityFeed items={items} onSelect={vi.fn()} />,
    );
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/\$\d/);
    expect(text).not.toMatch(/payout|earnings|earned/i);
  });
});
