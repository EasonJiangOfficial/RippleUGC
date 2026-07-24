// @vitest-environment jsdom
/**
 * CitationCard — VIDEO citations must use the SELF-HEALING /api/thumbnail
 * route keyed by the citation's `source` (the DTO field threaded through
 * lib/inspiration/ask.ts), NOT the byte-forwarding proxy that 410s on expired
 * signed CDN URLs. Creator citations keep their profile pic on the proxy
 * (profile pics have no self-healing row type).
 */
import { describe, it, expect } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { CitationCard } from "@/components/inspiration/CitationCard";
import type {
  AskVideoCitation,
  AskCreatorCitation,
  AskFormatCitation,
} from "@/lib/inspiration/ask";

function videoCitation(
  over: Partial<AskVideoCitation> = {},
): AskVideoCitation {
  return {
    kind: "video",
    index: 1,
    trendVideoId: "row1",
    postUrl: "https://www.instagram.com/p/abc/",
    platform: "INSTAGRAM",
    creatorHandle: "creator",
    hook: "the hook",
    format: null,
    thumbnailUrl: "https://scontent.cdninstagram.com/v/t.jpg?sig=x",
    viewCount: 1000,
    likeCount: 100,
    source: "TREND_VIDEO",
    ...over,
  };
}

const creatorCitation: AskCreatorCitation = {
  kind: "creator",
  index: 2,
  creatorId: "c1",
  platform: "INSTAGRAM",
  username: "creator",
  displayName: "Creator",
  profilePicUrl: "https://scontent.cdninstagram.com/v/pic.jpg?sig=y",
  followerCount: 5000,
  videoCount: 12,
  nicheName: null,
};

describe("CitationCard — video citations", () => {
  it.each([
    ["TREND_VIDEO"],
    ["PUBLIC_CREATOR_VIDEO"],
    ["TRENDING_FORMAT_EXAMPLE"],
  ] as const)(
    "renders the self-healing /api/thumbnail URL for source=%s",
    (source) => {
      const { container } = render(
        <CitationCard
          citation={videoCitation({ trendVideoId: "row1", source })}
        />,
      );
      const img = container.querySelector("img");
      expect(img).not.toBeNull();
      expect(img!.getAttribute("src")).toBe(
        `/api/thumbnail?id=row1&type=${source}`,
      );
    },
  );

  it("swaps to the placeholder when the image errors (onError fallback kept)", () => {
    const { container } = render(
      <CitationCard citation={videoCitation()} />,
    );
    const img = container.querySelector("img");
    fireEvent.error(img!);
    expect(container.querySelector("img")).toBeNull();
  });

  it("renders the placeholder (no <img>) when thumbnailUrl is null", () => {
    const { container } = render(
      <CitationCard citation={videoCitation({ thumbnailUrl: null })} />,
    );
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("CitationCard — creator citations", () => {
  it("keeps the profile pic on the byte-forwarding proxy (no self-healing row type)", () => {
    const { container } = render(<CitationCard citation={creatorCitation} />);
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img!.getAttribute("src")).toBe(
      `/api/proxy/thumbnail?url=${encodeURIComponent(creatorCitation.profilePicUrl!)}`,
    );
  });
});

// ─── Click-target regression coverage (owner screenshot: "some cards do
// nothing on click") ────────────────────────────────────────────────────────

describe("CitationCard — click targets", () => {
  it("VIDEO card opens the post URL in a new tab", () => {
    const { container } = render(<CitationCard citation={videoCitation()} />);
    const link = container.querySelector("a");
    expect(link).not.toBeNull();
    expect(link!.getAttribute("href")).toBe(videoCitation().postUrl);
    expect(link!.getAttribute("target")).toBe("_blank");
    expect(link!.getAttribute("rel")).toContain("noopener");
  });

  it("CREATOR card opens the platform profile URL in a new tab", () => {
    const { container } = render(<CitationCard citation={creatorCitation} />);
    const link = container.querySelector("a");
    expect(link).not.toBeNull();
    expect(link!.getAttribute("href")).toBe(
      `https://www.instagram.com/${creatorCitation.username}`,
    );
    expect(link!.getAttribute("target")).toBe("_blank");
  });
});

describe("CitationCard — format citations", () => {
  function formatCitation(
    over: Partial<AskFormatCitation> = {},
  ): AskFormatCitation {
    return {
      kind: "format",
      index: 3,
      formatId: "f1",
      name: "Acceptance Rate Myth",
      description: "Debunks a common misconception with a hook + payoff.",
      nicheNames: ["Study"],
      exampleCount: 3,
      exampleVideos: [
        {
          id: "ex1",
          platform: "TIKTOK",
          postUrl: "https://www.tiktok.com/@a/video/1",
          thumbnailUrl: "https://cdn.example.com/ex1.jpg",
          viewCount: 5000,
        },
        {
          id: "ex2",
          platform: "INSTAGRAM",
          postUrl: "https://www.instagram.com/reel/ex2/",
          thumbnailUrl: null,
          viewCount: 200,
        },
      ],
      ...over,
    };
  }

  it("is not itself a link — there is no in-app format detail page to send the whole card to", () => {
    const { container } = render(<CitationCard citation={formatCitation()} />);
    // No outer <a> wrapping the card content anymore.
    const outer = container.querySelector(`#cite-3`);
    expect(outer?.tagName).toBe("DIV");
  });

  it("renders each example video as its OWN clickable link to its post (fills the former dead space)", () => {
    const { container } = render(<CitationCard citation={formatCitation()} />);
    const links = Array.from(container.querySelectorAll("a"));
    expect(links).toHaveLength(2);
    expect(links[0].getAttribute("href")).toBe(
      "https://www.tiktok.com/@a/video/1",
    );
    expect(links[0].getAttribute("target")).toBe("_blank");
    expect(links[1].getAttribute("href")).toBe(
      "https://www.instagram.com/reel/ex2/",
    );
  });

  it("renders nothing extra when a format has no fetched example videos yet", () => {
    const { container } = render(
      <CitationCard citation={formatCitation({ exampleVideos: [] })} />,
    );
    expect(container.querySelectorAll("a")).toHaveLength(0);
  });

  it("uses the self-healing thumbnail route for each example (matches TrendingFormatCard's own pattern)", () => {
    const { container } = render(<CitationCard citation={formatCitation()} />);
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img!.getAttribute("src")).toBe(
      "/api/thumbnail?id=ex1&type=TRENDING_FORMAT_EXAMPLE",
    );
  });
});
