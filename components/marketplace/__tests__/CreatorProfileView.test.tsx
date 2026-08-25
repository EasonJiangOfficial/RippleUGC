// @vitest-environment jsdom
/**
 * Render coverage for the public CreatorProfileView — the /portfolio/[slug] body.
 * Verifies the public DTO renders (hero, stats, work, accounts, brands, about),
 * empty work shows a quiet line, and the generated-site CTA is gone (this page
 * IS the portfolio).
 */
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";
import { CreatorProfileView } from "@/components/marketplace/CreatorProfileView";
import type { CreatorPublicProfile } from "@/lib/marketplace/types";
import { NO_VIEW_READING } from "@/lib/format-views";
import { EMPTY_PUBLIC_CHARTS } from "@/lib/marketplace/public-analytics";
import { DEFAULT_PORTFOLIO_DISPLAY } from "@/lib/marketplace/profile-display";

afterEach(cleanup);

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
});

function makeProfile(
  over: Partial<CreatorPublicProfile> = {},
): CreatorPublicProfile {
  return {
    slug: "jane-doe",
    displayName: "Jane Doe",
    headline: "Beauty and lifestyle UGC",
    bio: "I make scroll-stopping skincare content.",
    location: "Los Angeles, CA",
    avatarUrl: "https://cdn.example.com/avatars/jane.jpg",
    tags: ["beauty", "skincare"],
    totalViews: 12_400_000,
    campaignViews: 3_200_000,
    engagementRate: 0.042,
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
    communities: [],
    niches: ["beauty", "skincare"],
    viewsSeries: [],
    ...EMPTY_PUBLIC_CHARTS,
    publicEmail: null,
    display: DEFAULT_PORTFOLIO_DISPLAY,
    analyticsPosts: [],
    generatedSiteUrl: "https://jane.rippleugc.com",
    acceptsInquiries: true,
    ...over,
  };
}

describe("CreatorProfileView", () => {
  it("renders the hero identity + niches", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    expect(screen.getByRole("heading", { level: 1, name: "Jane Doe" })).toBeTruthy();
    expect(screen.getByText("Beauty and lifestyle UGC")).toBeTruthy();
    expect(screen.getByText("Los Angeles, CA")).toBeTruthy();
    expect(screen.getByText("beauty")).toBeTruthy();
    expect(screen.getByText("skincare")).toBeTruthy();
  });

  it("puts niche pills in the hero right column, not a stacked underline list", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    const niches = screen.getByTestId("portfolio-niches");
    const hero = document.querySelector("header");
    expect(hero?.contains(niches)).toBe(true);
    expect(hero?.querySelector("[class*='md:grid-cols-2']")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Niches" })).toBeTruthy();
    const list = niches.querySelector("ul");
    expect(list?.className).toMatch(/flex-wrap/);
    expect(list?.className).not.toMatch(/md:grid-cols-2/);
    const pill = niches.querySelector("li");
    expect(pill?.className).toMatch(/rounded-full/);
    expect(pill?.className).not.toMatch(/underline/);
  });

  it("keeps the name at production heading scale, not overdrive display type", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    const name = screen.getByRole("heading", { level: 1, name: "Jane Doe" });
    expect(name.className).toMatch(/text-3xl/);
    expect(name.className).toMatch(/tracking-tight/);
    expect(name.className).not.toMatch(/portfolio-display/);
  });

  it("renders the same non-pay analytics charts as the creator Analytics page", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    expect(screen.getByTestId("portfolio-analytics")).toBeTruthy();
    expect(screen.getByText("Views over time")).toBeTruthy();
    expect(screen.getAllByText("Engagement").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("Views by UGC Deal")).toBeTruthy();
    expect(screen.getByText("Views by platform")).toBeTruthy();
    expect(screen.getByText("Videos by platform")).toBeTruthy();
    expect(screen.getByText("View distribution")).toBeTruthy();
    expect(screen.queryByText(/earning/i)).toBeNull();
    expect(screen.queryByText(/\$/)).toBeNull();
  });

  it("puts Trending and Top performing in horizontal sliders", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    expect(screen.getByLabelText("Trending now")).toBeTruthy();
    expect(screen.getByLabelText("Top performing")).toBeTruthy();
    const trending = screen.getByRole("heading", { name: "Trending now" });
    expect(trending.className).toMatch(/text-2xl/);
    expect(trending.className).not.toMatch(/portfolio-section-display/);
  });

  it("renders compact stat numerals", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    expect(screen.getByTestId("portfolio-stats-strip")).toBeTruthy();
    expect(screen.getByText("Total views")).toBeTruthy();
    expect(screen.getByText("UGC Deal views")).toBeTruthy();
    expect(screen.getAllByText("Videos").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Followers")).toBeTruthy();
    expect(screen.getAllByText("Engagement").length).toBeGreaterThanOrEqual(1);
    // fmtCompact(12.4M) -> "12.4M"; assert a compacted form is present.
    expect(screen.getByText(/12\.4M/)).toBeTruthy();
    expect(screen.getByText("4.2%")).toBeTruthy();
  });

  it("hides a hero stat when its display toggle is off", () => {
    render(
      <CreatorProfileView
        profile={makeProfile({
          display: {
            ...DEFAULT_PORTFOLIO_DISPLAY,
            stats: { ...DEFAULT_PORTFOLIO_DISPLAY.stats, followers: false },
          },
        })}
      />,
    );
    expect(screen.getByText("Total views")).toBeTruthy();
    expect(screen.queryByText("Followers")).toBeNull();
  });

  it("renders a dashboard range control defaulted to All time", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    expect(screen.getByRole("group", { name: "Analytics range" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "1d" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "All time" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByRole("button", { name: "1m" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getAllByText("All time").length).toBeGreaterThan(1);
  });

  it("renders the analytics empty state when the views series has no data", () => {
    render(<CreatorProfileView profile={makeProfile({ viewsSeries: [] })} />);
    expect(screen.getByText("Views over time")).toBeTruthy();
    expect(screen.getAllByText("Views show here once posts sync.").length).toBeGreaterThanOrEqual(1);
  });

  it("does not reserve a bio hole when bio is empty or whitespace", () => {
    const { rerender } = render(
      <CreatorProfileView profile={makeProfile({ bio: null })} />,
    );
    expect(screen.queryByTestId("portfolio-bio")).toBeNull();
    rerender(<CreatorProfileView profile={makeProfile({ bio: "   \n  " })} />);
    expect(screen.queryByTestId("portfolio-bio")).toBeNull();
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
    const logo = within(screen.getByTestId("portfolio-ugc-deals-slider")).getByRole(
      "img",
      { hidden: true },
    ) as HTMLImageElement;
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

  it("renders communities in their own section, not as brands", () => {
    render(
      <CreatorProfileView
        profile={makeProfile({
          brands: [{ key: "b1", name: "GlowCo", logoUrl: null, websiteUrl: null }],
          communities: [
            { key: "c1", name: "Creator Catalyst", logoUrl: null, websiteUrl: null },
          ],
        })}
      />,
    );
    expect(screen.getByText("Communities I'm in")).toBeTruthy();
    expect(screen.getByText("Creator Catalyst")).toBeTruthy();
    expect(screen.getByText("UGC Deal(s)")).toBeTruthy();
  });

  it("hides niches when the list is empty", () => {
    render(<CreatorProfileView profile={makeProfile({ niches: [] })} />);
    expect(screen.queryByTestId("portfolio-niches")).toBeNull();
    const hero = document.querySelector("header");
    expect(hero?.querySelector("[class*='md:grid-cols-2']")).toBeNull();
  });

  it("hides UGC Deal(s) when the list is empty", () => {
    render(<CreatorProfileView profile={makeProfile({ brands: [] })} />);
    expect(screen.queryByText("UGC Deal(s)")).toBeNull();
  });

  it("renders the about bio", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    expect(screen.getByTestId("portfolio-bio")).toBeTruthy();
    expect(screen.getByText("I make scroll-stopping skincare content.")).toBeTruthy();
  });

  it("does not render a View full portfolio generated-site CTA", () => {
    render(<CreatorProfileView profile={makeProfile()} />);
    expect(screen.queryByText(/View full portfolio/)).toBeNull();
  });

  it("does NOT add nofollow to internal navigation links (in-page anchor)", () => {
    // Scope check: nofollow is for the user-controlled outbound generatedSiteUrl
    // only. Internal links (the #contact hero CTA) must stay followable/
    // indexable — they are our own site's navigation.
    render(<CreatorProfileView profile={makeProfile()} />);
    const heroCta = screen.getByRole("link", { name: /Work with Jane/ }) as HTMLAnchorElement;
    expect(heroCta.getAttribute("href")).toBe("#contact");
    expect(heroCta.getAttribute("rel") ?? "").not.toContain("nofollow");
    expect(screen.queryByRole("link", { name: /Browse all creators/ })).toBeNull();
  });

  it("points the hero CTA at Connect when a public email exists", () => {
    render(
      <CreatorProfileView
        profile={makeProfile({ publicEmail: "jane@public.example" })}
      />,
    );
    const heroCta = screen.getByRole("link", { name: /Work with Jane/ }) as HTMLAnchorElement;
    expect(heroCta.getAttribute("href")).toBe("#connect");
  });

  it("renders Connect with me with a mailto when public email is set", () => {
    render(
      <CreatorProfileView
        profile={makeProfile({
          publicEmail: "jane@public.example",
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
            {
              id: "a2",
              platform: "TIKTOK",
              username: "janedoe",
              displayName: "Jane",
              profilePictureUrl: null,
              followers: 40_000,
              profileUrl: "https://tiktok.com/@janedoe",
            },
          ],
        })}
      />,
    );
    expect(screen.getByText("Connect with me")).toBeTruthy();
    const mail = screen.getByRole("link", { name: "jane@public.example" }) as HTMLAnchorElement;
    expect(mail.getAttribute("href")).toBe("mailto:jane@public.example");
    expect(screen.getByText("Instagram")).toBeTruthy();
    expect(screen.getByText("TikTok")).toBeTruthy();
  });

  it("hides the whole Connect with me section when there is no public email", () => {
    render(<CreatorProfileView profile={makeProfile({ publicEmail: null })} />);
    expect(screen.queryByText("Connect with me")).toBeNull();
  });

  it("shows a Connect placeholder on settings preview when email is empty", () => {
    render(
      <CreatorProfileView
        preview
        profile={makeProfile({ publicEmail: null })}
      />,
    );
    expect(screen.getByText("Connect with me")).toBeTruthy();
    expect(
      screen.getByText("Add a public contact email to show Connect with me."),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: "jane@public.example" })).toBeNull();
    expect(document.querySelector('a[href^="mailto:"]')).toBeNull();
  });

  it("omits empty sections without crashing", () => {
    render(
      <CreatorProfileView
        profile={makeProfile({
          headline: null,
          bio: null,
          location: null,
          tags: [],
          niches: [],
          communities: [],
          publicEmail: null,
          topVideos: [],
          trendingVideos: [],
          topAccounts: [],
          brands: [],
          generatedSiteUrl: null,
        })}
      />,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Jane Doe" })).toBeTruthy();
    expect(screen.queryByTestId("portfolio-bio")).toBeNull();
    expect(screen.queryByText("Trending now")).toBeNull();
    expect(screen.queryByText("Top performing")).toBeNull();
    expect(screen.getByText("Videos appear here as they sync.")).toBeTruthy();
    expect(screen.queryByText("Where to find me")).toBeNull();
    expect(screen.queryByText("About")).toBeNull();
    expect(screen.queryByTestId("portfolio-niches")).toBeNull();
    expect(screen.queryByText("Connect with me")).toBeNull();
    expect(screen.queryByRole("link", { name: /Browse all creators/ })).toBeNull();
  });

  it("omits the inquiry form when the creator has no portfolio to write to", () => {
    render(
      <CreatorProfileView profile={makeProfile({ acceptsInquiries: false })} />,
    );
    expect(screen.queryByRole("link", { name: /Work with Jane/ })).toBeNull();
    expect(screen.queryByText(/Send a message/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Contact Jane/ })).toBeNull();
  });

  it("falls back to initials when no avatar", () => {
    render(<CreatorProfileView profile={makeProfile({ avatarUrl: null })} />);
    const hero = screen.getByRole("heading", { level: 1, name: "Jane Doe" }).parentElement!
      .parentElement!;
    expect(within(hero).getByText("JD")).toBeTruthy();
  });

  it("renders a dash, never the digit 0, on a work tile with no view reading", () => {
    for (const missing of [0, null, undefined]) {
      const { unmount } = render(
        <CreatorProfileView
          profile={makeProfile({
            trendingVideos: [],
            topVideos: [
              {
                postId: "unmeasured",
                platform: "TIKTOK",
                thumbnailUrl: null,
                permalinkUrl: "https://tiktok.com/@jane/video/unmeasured",
                caption: "never measured",
                views: missing as unknown as number,
                likes: 0,
                comments: 0,
                postedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
          })}
        />,
      );
      const tile = screen.getByRole("link", { name: NO_VIEW_READING });
      expect(tile.getAttribute("href")).toBe(
        "https://tiktok.com/@jane/video/unmeasured",
      );
      expect(within(tile).getByText(NO_VIEW_READING)).toBeTruthy();
      expect(within(tile).queryByText("0")).toBeNull();
      unmount();
    }
  });
});
