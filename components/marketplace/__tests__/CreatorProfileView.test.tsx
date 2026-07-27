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
    trendingVideos: [
      {
        postId: "t1",
        platform: "INSTAGRAM",
        thumbnailUrl: "https://cdn.example.com/trend1.jpg",
        permalinkUrl: "https://instagram.com/p/trend1",
        caption: "fresh climber",
        views: 120_000,
        likes: 8_000,
        comments: 300,
        postedAt: "2026-06-10T00:00:00.000Z",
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

  it("renders BOTH a Trending and a Top performing section (distinct work)", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    expect(screen.getByText("Trending now")).toBeTruthy();
    expect(screen.getByText("Top performing")).toBeTruthy();
    // The trending climber and the all-time top hit both render their own tile.
    const trending = screen.getByRole("link", {
      name: /fresh climber|120/,
    }) as HTMLAnchorElement;
    expect(trending.getAttribute("href")).toBe("https://instagram.com/p/trend1");
    const top = screen.getByRole("link", { name: /GRWM|980/ }) as HTMLAnchorElement;
    expect(top.getAttribute("href")).toBe("https://tiktok.com/@jane/video/1");
  });

  it("omits the Trending section when there are no trending videos", () => {
    render(<CreatorProfileView profile={makeProfile({ trendingVideos: [] })} />);
    expect(screen.queryByText("Trending now")).toBeNull();
    // Top performing still renders from topVideos.
    expect(screen.getByText("Top performing")).toBeTruthy();
  });

  it("renders a brand logo when present", () => {
    render(
      <CreatorProfileView
        profile={makeProfile({
          brands: [
            {
              key: "brand-acc-1",
              name: "LogoBrand",
              logoUrl: "https://cdn.example.com/logo.png",
              websiteUrl: null,
            },
          ],
        })}
      />,
    );
    const logo = screen.getByAltText("LogoBrand") as HTMLImageElement;
    expect(logo.getAttribute("src")).toBe("https://cdn.example.com/logo.png");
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

  it("the generated-site CTA carries nofollow alongside the existing safe rel values", () => {
    // generatedSiteUrl is creator-controlled (user-provided outbound URL) — it
    // must not be a followable/indexable link on the public profile.
    render(<CreatorProfileView profile={makeProfile()} />);
    const cta = screen.getByRole("link", { name: /View full portfolio/ }) as HTMLAnchorElement;
    expect(cta.getAttribute("href")).toBe("https://jane.rippleugc.com");
    // Assert the FULL rel value — nofollow must be ADDED, not replace noopener/noreferrer.
    expect(cta.getAttribute("rel")).toBe("nofollow noopener noreferrer");
  });

  it("does NOT add nofollow to internal navigation links (in-page anchor)", () => {
    // Scope check: nofollow is for the user-controlled outbound generatedSiteUrl
    // only. Internal links (the #contact hero CTA) must stay followable/
    // indexable — they are our own site's navigation.
    render(<CreatorProfileView profile={makeProfile()} />);
    const heroCta = screen.getByRole("link", { name: /Work with Jane/ }) as HTMLAnchorElement;
    expect(heroCta.getAttribute("href")).toBe("#contact");
    // getAttribute returns null when the attribute is absent — normalize to ""
    // so `.not.toContain` asserts against a string rather than throwing on null.
    expect(heroCta.getAttribute("rel") ?? "").not.toContain("nofollow");

    // DISABLED (owner directive 2026-07-17): the "Browse all creators" back-link
    // to /marketplace was removed when the directory route was killed. New
    // behavior: the back-link no longer renders. Restore the two assertions
    // below alongside the CreatorProfileView footer link when re-enabling.
    expect(screen.queryByRole("link", { name: /Browse all creators/ })).toBeNull();
    // const backLink = screen.getByRole("link", { name: /Browse all creators/ }) as HTMLAnchorElement;
    // expect(backLink.getAttribute("href")).toBe("/marketplace");
    // expect(backLink.getAttribute("rel") ?? "").not.toContain("nofollow");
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
          trendingVideos: [],
          topAccounts: [],
          brands: [],
          generatedSiteUrl: null,
        })}
      />,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Jane Doe" })).toBeTruthy();
    expect(screen.queryByText("Trending now")).toBeNull();
    expect(screen.queryByText("Top performing")).toBeNull();
    expect(screen.queryByText("Where to find me")).toBeNull();
    expect(screen.queryByText("About")).toBeNull();
    // Directory back-link DISABLED (owner directive 2026-07-17 — /marketplace
    // route killed): the "Browse all creators" back-link no longer renders.
    // Restore below when re-enabling.
    expect(screen.queryByRole("link", { name: /Browse all creators/ })).toBeNull();
    // expect(screen.getByRole("link", { name: /Browse all creators/ })).toBeTruthy();
  });

  it("falls back to initials when no avatar", () => {
    render(<CreatorProfileView profile={makeProfile({ avatarUrl: null })} />);
    const hero = screen.getByRole("heading", { level: 1, name: "Jane Doe" }).parentElement!
      .parentElement!;
    expect(within(hero).getByText("JD")).toBeTruthy();
  });
});
