// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  CreatorTopVideosGrid,
  type CreatorDetailTopVideo,
} from "@/components/creator/CreatorTopVideosGrid";

function video(
  over: Partial<CreatorDetailTopVideo> = {},
): CreatorDetailTopVideo {
  return {
    postId: "db-post-1",
    platformPostId: "ig-post-1",
    platform: "INSTAGRAM",
    thumbnail: "https://cdn.example/thumb.jpg",
    views: 12_500,
    publishedAt: "2026-01-01T00:00:00.000Z",
    permalinkUrl: null,
    username: "casey",
    ...over,
  };
}

describe("CreatorTopVideosGrid", () => {
  it("renders an empty state when there are no videos", () => {
    render(<CreatorTopVideosGrid videos={[]} />);
    expect(screen.getByText("No videos synced yet.")).toBeInTheDocument();
  });

  it("links an Instagram tile to the reel URL in a new tab", () => {
    render(<CreatorTopVideosGrid videos={[video()]} />);
    const link = screen.getByRole("link", {
      name: "Open this Instagram post (12.5K views)",
    });
    expect(link).toHaveAttribute(
      "href",
      "https://www.instagram.com/reel/ig-post-1/",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("links a TikTok tile through the @handle video URL", () => {
    render(
      <CreatorTopVideosGrid
        videos={[
          video({
            platformPostId: "tt-post-9",
            platform: "TIKTOK",
            username: "alice_tt",
          }),
        ]}
      />,
    );
    expect(
      screen.getByRole("link", { name: /Open this TikTok post/i }),
    ).toHaveAttribute(
      "href",
      "https://www.tiktok.com/@alice_tt/video/tt-post-9",
    );
  });

  it("prefers a stored permalink over constructed URLs", () => {
    render(
      <CreatorTopVideosGrid
        videos={[
          video({
            platform: "INSTAGRAM",
            platformPostId: "18354684430209500",
            permalinkUrl: "https://www.instagram.com/reel/DAbCd123-_z/",
          }),
        ]}
      />,
    );
    expect(
      screen.getByRole("link", { name: /Open this Instagram post/i }),
    ).toHaveAttribute("href", "https://www.instagram.com/reel/DAbCd123-_z/");
  });

  it("renders a non-link tile when no working post URL resolves", () => {
    render(
      <CreatorTopVideosGrid
        videos={[
          video({
            platform: "TIKTOK",
            platformPostId: "tt-legacy",
            username: null,
          }),
        ]}
      />,
    );
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("12.5K")).toBeInTheDocument();
  });
});
