// @vitest-environment jsdom
/**
 * CINEMA candidate for /review/[token] — the three defect fixes, pinned.
 *
 * These are not style assertions. Each one is a behaviour the live page gets
 * wrong today, measured against the local copy of production:
 *
 *   1. HASHTAGS ARE SHOWN. What publishes is `description + "\n\n" + hashtags`
 *      (lib/posts/final-caption.ts), but the page renders `description` alone.
 *      729 of 925 reviewable posts carry hashtags, including partner / ad
 *      disclosure tags, and the reviewer signing off has never seen them.
 *   2. AN EMPTY CAPTION SAYS SO. The live page hides the caption card entirely
 *      when the caption is blank, so "this post has no caption" and "we forgot
 *      to show you the caption" look identical to a brand.
 *   3. AN UNPLAYABLE VIDEO CANNOT BE DECIDED ON. The live page renders the
 *      "unavailable" placeholder with Approve and Deny fully enabled beside it.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { CinemaReview } from "@/components/public-review/CinemaReview";
import type { CinemaReviewData } from "@/components/public-review/cinema-types";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

const base: CinemaReviewData = {
  status: "PENDING",
  availableActions: ["APPROVE", "DENY", "FEEDBACK"],
  campaignName: "Launchpoint",
  caption: "yooo",
  creatorName: "Raden Ali",
  videoUrl: "https://media.rippleugc.com/a/b.mp4",
  thumbnailUrl: "https://media.rippleugc.com/t/b.jpg",
  submittedFeedback: null,
  expiresAt: "2026-08-30T01:08:18.156Z",
  hashtags: ["#ugc", "#ugccreator", "#aiugc"],
  platforms: ["YOUTUBE"],
  publishesAt: "Sat, Aug 22, 7:07 PM",
  expiresOn: "Aug 29, 2026",
  reference: null,
};

describe("CinemaReview", () => {
  it("shows the hashtags that publish with the caption", () => {
    render(<CinemaReview token="t" review={base} />);
    expect(screen.getByText("#ugc #ugccreator #aiugc")).toBeTruthy();
    expect(screen.getByText("yooo")).toBeTruthy();
  });

  it("says so when the post has no caption, instead of hiding the block", () => {
    render(<CinemaReview token="t" review={{ ...base, caption: "   " }} />);
    expect(
      screen.getByText(/No caption\. This post publishes with hashtags only\./),
    ).toBeTruthy();
  });

  it("distinguishes no caption AND no hashtags from no caption alone", () => {
    render(
      <CinemaReview token="t" review={{ ...base, caption: "", hashtags: [] }} />,
    );
    expect(
      screen.getByText(/No caption\. This post publishes with no text at all\./),
    ).toBeTruthy();
  });

  it("blocks BOTH decisions when the video will not play", () => {
    render(<CinemaReview token="t" review={{ ...base, videoUrl: null }} />);
    expect(
      (screen.getByTestId("review-approve") as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId("review-deny") as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("renders reference stats when they exist and omits the zeroes", () => {
    render(
      <CinemaReview
        token="t"
        review={{
          ...base,
          reference: {
            title: "WE all getting bread like this",
            thumbnailUrl: null,
            postUrl: "https://www.instagram.com/reel/DcPfoArAYQ4/",
            platform: "INSTAGRAM",
            creatorHandle: "steveknowsfr",
            viewCount: 15012,
            likeCount: 416,
            commentCount: 0,
          },
        }}
      />,
    );
    expect(screen.getByText("15K")).toBeTruthy();
    expect(screen.getByText("416")).toBeTruthy();
    // commentCount 0 formats to null, so the stat is absent rather than "0".
    expect(screen.queryByText("Comments")).toBeNull();
    expect(screen.getByText("@steveknowsfr on Instagram")).toBeTruthy();
  });

  it("offers no decision once the post is already live", () => {
    render(
      <CinemaReview
        token="t"
        review={{ ...base, status: "ALREADY_PUBLISHED", availableActions: [] }}
      />,
    );
    expect(screen.queryByTestId("review-approve")).toBeNull();
    expect(screen.getByText(/already live on the creator's account/)).toBeTruthy();
  });
});
