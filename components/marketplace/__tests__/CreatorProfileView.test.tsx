// @vitest-environment jsdom
/**
 * Render coverage for the public CreatorProfileView — the /creators/[slug] body.
 * Verifies the public DTO renders (hero, stats, work, accounts, brands, about),
 * empty sections are omitted, external links carry safe rel attrs, and the
 * generated-site CTA appears only when present.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";
import { CreatorProfileView } from "@/components/marketplace/CreatorProfileView";
import type { CreatorPublicProfile } from "@/lib/marketplace/types";

afterEach(cleanup);

function makeProfile(
  over: Partial<CreatorPublicProfile> = {},
): CreatorPublicProfile {
  return {
    slug: "jane-doe",
    displayName: "Jane Doe",
    headline: "Beauty & lifestyle UGC",
    bio: "I make scroll-stopping skincare content.",
    location: "Los Angeles, CA",
    avatarUrl: "https://cdn.example.com/avatars/jane.jpg",
    tags: ["beauty", "skincare"],
    totalViews: 12_400_000,
    videoCount: 87,
    followers: 240_000,
    followersByPlatform: { INSTAGRAM: 200_000, TIKTOK: 40_000, YOUTUBE: 0, FACEBOOK: 0 },
    topVideos: [
      {
        postId: "p1",
        platform: "TIKTOK",
        thumbnailUrl: "https://cdn.example.com/t1.jpg",
        permalinkUrl: "https://tiktok.com/@jane/video/1",
        caption: "GRWM",
        views: 980_000,
        likes: 50_000,
        comments: 1_200,
        postedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    topAccounts: [
      {
        id: "a1",
        platform: "INSTAGRAM",
        username: "janedoe",
        displayName: "Jane",
        profilePictureUrl: null,
        followers: 200_000,
        profileUrl: "https://instagram.com/janedoe",
      },
    ],
    brands: [
      { key: "b1", name: "GlowCo", logoUrl: null, websiteUrl: "https://glow.co" },
      { key: "Acme", name: "Acme", logoUrl: null, websiteUrl: null },
    ],
    generatedSiteUrl: "https://jane.rippleugc.com",
    ...over,
  };
}

describe("CreatorProfileView", () => {
  it("renders the hero identity + tags", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    expect(screen.getByRole("heading", { level: 1, name: "Jane Doe" })).toBeTruthy();
    expect(screen.getByText("Beauty & lifestyle UGC")).toBeTruthy();
    expect(screen.getByText("Los Angeles, CA")).toBeTruthy();
    expect(screen.getByText("beauty")).toBeTruthy();
    expect(screen.getByText("skincare")).toBeTruthy();
  });

  it("renders compact stat numerals", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    expect(screen.getByText("Total views")).toBeTruthy();
    expect(screen.getByText("Videos")).toBeTruthy();
    expect(screen.getByText("Followers")).toBeTruthy();
    // fmtCompact(12.4M) -> "12.4M"; assert a compacted form is present.
    expect(screen.getByText(/12\.4M/)).toBeTruthy();
  });

  it("renders work tiles linking to the permalink with safe rel", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    const link = screen.getByRole("link", { name: /GRWM|980/ }) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("https://tiktok.com/@jane/video/1");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link.getAttribute("rel")).toContain("nofollow");
  });

  it("renders accounts with handle + profile link", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    expect(screen.getByText("@janedoe")).toBeTruthy();
    const acct = screen.getByRole("link", { name: /janedoe/ }) as HTMLAnchorElement;
    expect(acct.getAttribute("href")).toBe("https://instagram.com/janedoe");
  });

  it("renders brands (linked + plain)", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    const glow = screen.getByRole("link", { name: "GlowCo" }) as HTMLAnchorElement;
    expect(glow.getAttribute("href")).toBe("https://glow.co");
    // Plain brand (no website) renders as text, not a link.
    expect(screen.getByText("Acme")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Acme" })).toBeNull();
  });

  it("renders the about bio", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    expect(screen.getByText("I make scroll-stopping skincare content.")).toBeTruthy();
  });

  it("shows the generated-site CTA only when present", () => {
    const { rerender } = render(
      <CreatorProfileView profile={makeProfile()} />,
    );
    expect(screen.getByText(/View full portfolio/)).toBeTruthy();
    rerender(<CreatorProfileView profile={makeProfile({ generatedSiteUrl: null })} />);
    expect(screen.queryByText(/View full portfolio/)).toBeNull();
  });

  it("omits empty sections without crashing", () => {
    render(
      <CreatorProfileView
        profile={makeProfile({
          headline: null,
          bio: null,
          location: null,
          tags: [],
          topVideos: [],
          topAccounts: [],
          brands: [],
          generatedSiteUrl: null,
        })}
      />,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Jane Doe" })).toBeTruthy();
    expect(screen.queryByText("Featured work")).toBeNull();
    expect(screen.queryByText("Where to find me")).toBeNull();
    expect(screen.queryByText("About")).toBeNull();
    // Directory back-link still renders.
    expect(screen.getByRole("link", { name: /Browse all creators/ })).toBeTruthy();
  });

  it("falls back to initials when no avatar", () => {
    render(<CreatorProfileView profile={makeProfile({ avatarUrl: null })} />);
    const hero = screen.getByRole("heading", { level: 1, name: "Jane Doe" }).parentElement!
      .parentElement!;
    expect(within(hero).getByText("JD")).toBeTruthy();
  });
});
