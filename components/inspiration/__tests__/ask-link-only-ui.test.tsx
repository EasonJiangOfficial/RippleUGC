// @vitest-environment jsdom
/**
 * The UI half of the link-only ask (owner report 2026-08-20).
 *
 * Skipping retrieval fixes the wrong sources, but it also makes two pieces of
 * shipped copy false, and a wrong-but-confident UI is the same class of bug as
 * a wrong-but-confident answer:
 *
 *  - The wait bubble said "Researching your question…" and "Deep research can
 *    take several minutes". On the link-only path nothing is researched, and a
 *    cached transcript returns in seconds.
 *  - The Sources strip renders NOTHING for an empty citation array. Left
 *    alone, the one ask whose source the creator is surest of — the video they
 *    just pasted — would be the one ask that showed no source at all.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { AskWaitingBubble, SourcesRail } from "@/components/inspiration/ask-shared";
import type { AskCitation } from "@/lib/inspiration/ask";

/** What the worker writes for a link-only ask — see userVideoCitations. */
const pastedVideo: AskCitation = {
  kind: "video",
  index: 1,
  trendVideoId: "pcv_1",
  postUrl: "https://www.instagram.com/p/DcUI7_MSZJ0/",
  platform: "INSTAGRAM",
  creatorHandle: "alice",
  hook: null,
  format: null,
  thumbnailUrl: null,
  viewCount: 10,
  likeCount: 2,
  source: "PUBLIC_CREATOR_VIDEO",
};

describe("AskWaitingBubble", () => {
  it("does not claim deep research while it is only reading a pasted video", () => {
    render(<AskWaitingBubble elapsedMs={3000} linkOnly />);

    expect(screen.getByText(/Reading the video you pasted/)).toBeTruthy();
    expect(screen.queryByText(/Researching your question/)).toBeNull();
    expect(screen.queryByText(/Deep research can take several minutes/)).toBeNull();
    expect(screen.getByText(/the trend corpus is not searched/)).toBeTruthy();
  });

  it("is completely unchanged for a normal research ask", () => {
    render(<AskWaitingBubble elapsedMs={3000} />);

    expect(screen.getByText(/Researching your question/)).toBeTruthy();
    expect(screen.getByText(/Deep research can take several minutes/)).toBeTruthy();
  });
});

describe("SourcesRail on the link-only path", () => {
  it("shows the pasted video, and only the pasted video", () => {
    render(<SourcesRail citations={[pastedVideo]} />);

    // The count next to the "Sources" label — one, not eight.
    expect(screen.getByText("Sources").nextElementSibling?.textContent).toBe("1");
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe(
      "https://www.instagram.com/p/DcUI7_MSZJ0/",
    );
  });

  it("renders nothing rather than an empty SOURCES 0 strip", () => {
    // The state between "retrieval was skipped" and "the worker resolved the
    // link". An empty header with a zero next to it reads as a failure.
    const { container } = render(<SourcesRail citations={[]} />);
    expect(container.textContent).toBe("");
  });
});
