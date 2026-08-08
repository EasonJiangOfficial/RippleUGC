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

// ─── Out-of-window labelling (owner report, 2026-08) ────────────────────────
// *"What are the trending formats this week?"* rendered cards reading
// "trending 2mo ago". Retrieval now filters on a real window
// (lib/inspiration/ask-time.ts) and, when the corpus has nothing inside it,
// keeps the nearest OLDER material rather than returning empty — which is
// exactly why the card has to say so. A card is read on its own; a stale date
// sitting silently under a this-week answer is the product lying.

describe("CitationCard — out-of-window labelling", () => {
  // 62 days back, computed from the render clock rather than hard-coded, so
  // `formatRelativeDays` deterministically yields "2mo ago" — the exact string
  // from the owner's screenshot — on any machine and any day.
  const TWO_MONTHS_AGO = new Date(
    Date.now() - 62 * 86_400_000,
  ).toISOString();

  const staleFormat: AskFormatCitation = {
    kind: "format",
    index: 4,
    formatId: "f-stale",
    name: "Old Format",
    description: "d",
    nicheNames: [],
    exampleCount: 0,
    exampleVideos: [],
    trendingSince: TWO_MONTHS_AGO,
  };

  it("renders NO chip when the citation is in window (or no window was asked for)", () => {
    const { queryByText } = render(<CitationCard citation={staleFormat} />);
    expect(queryByText(/outside/i)).toBeNull();
  });

  it("labels a FORMAT card that falls outside the asked-for window", () => {
    const { getByText } = render(
      <CitationCard
        citation={{
          ...staleFormat,
          outsideRequestedWindow: true,
          requestedWindowLabel: "this week",
        }}
      />,
    );
    // The contradiction the report was about — "trending 2mo ago" — is still
    // on the card (it is the truth), but it is no longer unqualified.
    expect(getByText("trending 2mo ago")).toBeInTheDocument();
    expect(getByText("Outside this week")).toBeInTheDocument();
  });

  it("labels a VIDEO card too", () => {
    const { getByText } = render(
      <CitationCard
        citation={videoCitation({
          outsideRequestedWindow: true,
          requestedWindowLabel: "this week",
        })}
      />,
    );
    expect(getByText("Outside this week")).toBeInTheDocument();
  });

  it("labels a CREATOR card too", () => {
    const { getByText } = render(
      <CitationCard
        citation={{
          ...creatorCitation,
          outsideRequestedWindow: true,
          requestedWindowLabel: "last month",
        }}
      />,
    );
    expect(getByText("Outside last month")).toBeInTheDocument();
  });

  it("falls back to generic wording when the label did not survive the wire", () => {
    const { getByText } = render(
      <CitationCard
        citation={{ ...staleFormat, outsideRequestedWindow: true }}
      />,
    );
    expect(getByText(/Outside the period you asked about/i)).toBeInTheDocument();
  });
});
