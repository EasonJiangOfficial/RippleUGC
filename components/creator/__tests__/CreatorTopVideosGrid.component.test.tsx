// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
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

  describe("thumbnailHealUrl (B4 second rung)", () => {
    // The tile's thumbnail <img alt=""> is decorative (empty alt -> role
    // "presentation", not "img"), and the platform glyph is a SEPARATE
    // role="img" span — so query the native <img> tag directly rather than
    // by role.
    function thumbImg(container: HTMLElement): HTMLImageElement {
      const img = container.querySelector("img");
      if (!img) throw new Error("thumbnail <img> not found");
      return img;
    }

    it("wires the built healUrl through PostThumbnail — an onError swaps to it, keyed by postId", () => {
      const { container } = render(
        <CreatorTopVideosGrid
          videos={[video({ postId: "row-abc" })]}
          thumbnailHealUrl={(postId) => `/api/brand/posts/${postId}/thumbnail`}
        />,
      );
      const img = thumbImg(container);
      expect(img).toHaveAttribute("src", "https://cdn.example/thumb.jpg");

      fireEvent.error(img);
      expect(thumbImg(container)).toHaveAttribute(
        "src",
        "/api/brand/posts/row-abc/thumbnail",
      );
    });

    it("without the prop, one error goes straight to the placeholder (no heal rung — unchanged default)", () => {
      const { container } = render(<CreatorTopVideosGrid videos={[video()]} />);
      fireEvent.error(thumbImg(container));
      expect(container.querySelector("img")).toBeNull();
    });

    it("a null-thumbnail row starts at the heal rung directly when thumbnailHealUrl is wired", () => {
      // Mirrors PostThumbnail's own contract: no stored src + a healUrl ->
      // the row self-heals on view instead of showing the placeholder
      // immediately (a legacy row synced with no thumbnail).
      const { container } = render(
        <CreatorTopVideosGrid
          videos={[video({ postId: "row-null", thumbnail: null })]}
          thumbnailHealUrl={(postId) => `/api/brand/posts/${postId}/thumbnail`}
        />,
      );
      expect(thumbImg(container)).toHaveAttribute(
        "src",
        "/api/brand/posts/row-null/thumbnail",
      );
    });
  });
});
