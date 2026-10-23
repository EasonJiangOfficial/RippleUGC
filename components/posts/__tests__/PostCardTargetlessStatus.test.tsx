// @vitest-environment jsdom
/**
 * Task #129 — a SCHEDULED PostCard with zero targets must not read
 * "SCHEDULED" (a promise the publish path will never keep — the worker's
 * `targets.length > 0` precondition skips it outright). It must read as an
 * actionable "Incomplete" pill instead, UNLESS the row is genuinely
 * mid-pipeline (videoless + an active-production marker) per
 * lib/posts/recover-scheduled.ts's own predicate.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { PostCard } from "@/components/posts/PostCard";
import { TARGETLESS_INCOMPLETE_LABEL } from "@/lib/posts/targetless-status";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), replace: vi.fn() }),
}));

describe("PostCard targetless-incomplete display", () => {
  it("does NOT show the raw SCHEDULED text for a finished video with zero targets", () => {
    render(
      <PostCard
        id="p1"
        description="Ready to post"
        status="SCHEDULED"
        video={{ id: "v1", filename: "clip.mp4" }}
        targets={[]}
      />,
    );
    expect(screen.queryByText("SCHEDULED")).toBeNull();
    expect(screen.getByText(TARGETLESS_INCOMPLETE_LABEL)).toBeInTheDocument();
  });

  it("shows an actionable reason (accounts) in the pill's title", () => {
    render(
      <PostCard
        id="p1"
        description="Ready to post"
        status="SCHEDULED"
        video={{ id: "v1", filename: "clip.mp4" }}
        targets={[]}
      />,
    );
    // `closest("span")` matches the element ITSELF first, and since
    // 0e0a11dfa the label lives in an inner `<span class="truncate">` so
    // the row can shrink to the planner's pitch. The titled pill is that
    // span's parent, so the query has to ask for the span that HAS a title.
    const pill = screen.getByText(TARGETLESS_INCOMPLETE_LABEL);
    expect(
      pill.closest("span[title]")?.getAttribute("title")?.toLowerCase(),
    ).toContain("account");
  });

  it("does NOT mislabel a genuinely mid-pipeline row (videoless + a live campaign) as incomplete", () => {
    render(
      <PostCard
        id="p2"
        description=""
        status="SCHEDULED"
        video={null}
        targets={[]}
        campaignId="camp-1"
      />,
    );
    expect(screen.queryByText(TARGETLESS_INCOMPLETE_LABEL)).toBeNull();
    expect(screen.getByText("SCHEDULED")).toBeInTheDocument();
  });

  it("flips back to the normal SCHEDULED badge once a target is attached", () => {
    render(
      <PostCard
        id="p3"
        description="Ready to post"
        status="SCHEDULED"
        video={{ id: "v1", filename: "clip.mp4" }}
        targets={[
          {
            id: "t1",
            connectedAccount: { platform: "tiktok", username: "creator" },
            viewCount: null,
          },
        ]}
      />,
    );
    expect(screen.queryByText(TARGETLESS_INCOMPLETE_LABEL)).toBeNull();
    expect(screen.getByText("SCHEDULED")).toBeInTheDocument();
  });
});

describe("PostCard destination handles", () => {
  it("shows a Snapchat target's handle, so a Snapchat-only Boosted post names where it goes", () => {
    render(
      <PostCard
        id="p-sc"
        description="Spotlight"
        status="SCHEDULED"
        video={{ id: "v1", filename: "clip.mp4" }}
        targets={[{ id: "t-sc", status: "SCHEDULED", connectedAccount: { platform: "SNAPCHAT", username: "kenthustles" } }] as never}
      />,
    );
    expect(screen.getByText("@kenthustles")).toBeInTheDocument();
  });
});
