// @vitest-environment jsdom
/**
 * PostCard's per-platform handle row renders exactly ONE "@".
 *
 * YouTube's own handle format INCLUDES the "@", so a YOUTUBE
 * ConnectedAccount row stores "@name" while INSTAGRAM / TIKTOK / FACEBOOK
 * store bare names. The card prepended "@" unconditionally, so a published
 * YouTube post read "@@writingwitheason" on the planner board, the dashboard
 * and the post list — the most-rendered surface in the app.
 *
 * All four platform branches are covered because the card has four separate
 * copies of the same row, and the YouTube one exists TWICE (an <a> when the
 * post is PUBLISHED with a platformPostId, a <span> otherwise) — the kind of
 * duplication a one-line sweep misses.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { PostCard } from "@/components/posts/PostCard";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), replace: vi.fn() }),
}));

function target(
  platform: string,
  username: string,
  platformPostId: string | null = null,
) {
  return {
    id: `t-${platform}`,
    connectedAccount: { platform, username },
    viewCount: null,
    platformPostId,
  };
}

describe("PostCard handle rows", () => {
  it("renders a stored YouTube handle with one @ (non-linked branch)", () => {
    const { container } = render(
      <PostCard
        id="p1"
        description="Ready"
        status="SCHEDULED"
        video={{ id: "v1", filename: "clip.mp4" }}
        targets={[target("youtube", "@writingwitheason")]}
      />,
    );
    expect(screen.getByText("@writingwitheason")).toBeInTheDocument();
    expect(container.textContent ?? "").not.toContain("@@");
  });

  it("renders a stored YouTube handle with one @ inside the published link", () => {
    const { container } = render(
      <PostCard
        id="p2"
        description="Live"
        status="PUBLISHED"
        video={{ id: "v1", filename: "clip.mp4" }}
        targets={[target("youtube", "@writingwitheason", "abc123")]}
      />,
    );
    const link = screen.getByRole("link", { name: "@writingwitheason" });
    expect(link.getAttribute("href")).toBe("https://youtu.be/abc123");
    expect(container.textContent ?? "").not.toContain("@@");
  });

  it("still adds the @ to the bare handles the other platforms store", () => {
    const { container } = render(
      <PostCard
        id="p3"
        description="Multi"
        status="PUBLISHED"
        video={{ id: "v1", filename: "clip.mp4" }}
        targets={[
          target("instagram", "jake.eats"),
          target("tiktok", "jakeeats"),
          target("facebook", "JakeEatsPage"),
        ]}
      />,
    );
    expect(screen.getByText("@jake.eats")).toBeInTheDocument();
    expect(screen.getByText("@jakeeats")).toBeInTheDocument();
    expect(screen.getByText("@JakeEatsPage")).toBeInTheDocument();
    expect(container.textContent ?? "").not.toContain("@@");
  });

  it("normalizes every row when one post spans all four platforms", () => {
    const { container } = render(
      <PostCard
        id="p4"
        description="Everywhere"
        status="PUBLISHED"
        video={{ id: "v1", filename: "clip.mp4" }}
        targets={[
          target("instagram", "jake.eats"),
          target("tiktok", "jakeeats"),
          target("youtube", "@writingwitheason", "abc123"),
          target("facebook", "@JakeEatsPage"),
        ]}
      />,
    );
    expect(container.textContent ?? "").not.toContain("@@");
    expect(screen.getByText("@JakeEatsPage")).toBeInTheDocument();
  });
});
