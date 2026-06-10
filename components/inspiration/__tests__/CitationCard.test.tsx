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
