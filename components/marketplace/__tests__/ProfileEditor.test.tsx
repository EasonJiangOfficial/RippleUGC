// @vitest-environment jsdom
/**
 * Render + behavior coverage for the creator marketplace ProfileEditor.
 * Network (GET/PUT /api/portfolio/profile) is stubbed; verifies hydration from
 * the editor payload, the "Hide my public portfolio" opt-out toggle (incl.
 * for a portfolio-less creator), and that Save PUTs the edited payload
 * (splitting comma lists, preserving curation, sending the hidden flag).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { ProfileEditor } from "@/components/marketplace/ProfileEditor";
import type { CreatorProfileEditorData } from "@/lib/marketplace/types";
import { EMPTY_PUBLIC_CHARTS } from "@/lib/marketplace/public-analytics";
import { DEFAULT_PORTFOLIO_DISPLAY } from "@/lib/marketplace/profile-display";

afterEach(cleanup);

function editorData(over: Partial<CreatorProfileEditorData> = {}): CreatorProfileEditorData {
  return {
    hasPortfolio: true,
    slug: "jane",
    status: "PAID",
    settings: {
      hidden: false,
      listed: false,
      tags: ["ugc", "beauty"],
      headline: "Beauty UGC",
      displayName: "Jane Doe",
      bio: "I make skincare content.",
      tagline: "Convert with UGC",
      niches: ["beauty", "skincare"],
      publicEmail: "jane@public.example",
      display: DEFAULT_PORTFOLIO_DISPLAY,
      curation: { featuredPostIds: ["p1"], featuredAccountIds: [], featuredBrandIds: [] },
    },
    preview: {
      slug: "jane",
      displayName: "Jane Doe",
      headline: "Beauty UGC",
      bio: "I make skincare content.",
      location: null,
      avatarUrl: null,
      tags: ["beauty"],
      totalViews: 1_000_000,
      campaignViews: 400_000,
      engagementRate: 0.05,
      videoCount: 20,
      followers: 50_000,
      followersByPlatform: { INSTAGRAM: 50_000, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
      topVideos: [],
      trendingVideos: [],
      topAccounts: [],
      brands: [],
      communities: [],
      niches: ["beauty", "skincare"],
      viewsSeries: [],
      ...EMPTY_PUBLIC_CHARTS,
      publicEmail: "jane@public.example",
      display: DEFAULT_PORTFOLIO_DISPLAY,
      analyticsPosts: [],
      generatedSiteUrl: null,
      acceptsInquiries: true,
    },
    pool: { videos: [], accounts: [], brands: [] },
    suggestedNiches: ["Study apps", "Tech"],
    ...over,
  };
}

function mockFetch(
  get: CreatorProfileEditorData,
  putImpl?: () => Partial<Response>,
  joinable: { id: string; name: string; color: string; logoUrl: string | null; brandLabel: string; niche: string | null; brandId?: string | null }[] = [],
) {
  return vi.fn((url: string, init?: RequestInit) => {
    const href = String(url);
    if (!init || init.method === undefined || init.method === "GET") {
      if (href.includes("/api/campaigns/joinable")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ campaigns: joinable }),
        } as Response);
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve(get) } as Response);
    }
    if (putImpl) {
      return Promise.resolve(putImpl() as Response);
    }
    const body = JSON.parse((init.body as string) ?? "{}") as {
      hidden?: boolean;
      displayName?: string;
      niches?: string[];
      publicEmail?: string | null;
      display?: CreatorProfileEditorData["settings"]["display"];
      curation?: CreatorProfileEditorData["settings"]["curation"];
    };
    const echoed: CreatorProfileEditorData = {
      ...get,
      settings: {
        ...get.settings,
        hidden: typeof body.hidden === "boolean" ? body.hidden : get.settings.hidden,
        displayName: body.displayName ?? get.settings.displayName,
        niches: body.niches ?? get.settings.niches,
        publicEmail: body.publicEmail === undefined ? get.settings.publicEmail : body.publicEmail,
        display: body.display ?? get.settings.display,
        curation: body.curation ?? get.settings.curation,
      },
    };
    return Promise.resolve({ ok: true, json: () => Promise.resolve(echoed) } as Response);
  });
}

describe("ProfileEditor", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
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
  afterEach(() => vi.unstubAllGlobals());

  it("hydrates the form from the editor payload", async () => {
    vi.stubGlobal("fetch", mockFetch(editorData()));
    render(<ProfileEditor />);
    await waitFor(() =>
      expect((screen.getByPlaceholderText("Your name") as HTMLInputElement).value).toBe("Jane Doe"),
    );
    expect((screen.getByPlaceholderText(/Beauty and lifestyle/) as HTMLInputElement).value).toBe(
      "Beauty UGC",
    );
    expect(screen.getByText(/Live preview/)).toBeTruthy();
    expect(screen.getAllByText("Total views").length).toBeGreaterThan(0);
    expect(screen.getAllByText("UGC Deal views").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Followers").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Engagement").length).toBeGreaterThan(0);
    expect(screen.getByText("What brands see")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "View Portfolio" })).toBeTruthy(),
    );
    expect(screen.getByText(/\/portfolio\/jane/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Copy$/ })).toBeTruthy();
    expect(screen.getByText("UGC Deal(s)")).toBeTruthy();
    expect((screen.getByPlaceholderText("Tell brands what you make and who you make it for.") as HTMLTextAreaElement).maxLength).toBe(1000);
    expect(screen.getByText("Niches")).toBeTruthy();
    expect(screen.getByText("Public contact email")).toBeTruthy();
    // ⚠️ SUPERSEDED 2026-08-31. This asserted the field's hint text, which the
    // owner removed along with every other subtext on this page: four separate
    // screenshots, each captioned "remove the subtext". Eight section/toggle
    // descriptions and three field hints went with it.
    //
    // Flipped to a GUARD rather than deleted. The label above already proves
    // the field renders, so simply dropping this line would have left the page
    // free to grow its explanatory copy back one hint at a time - which is how
    // it got here.
    expect(
      screen.queryByText(/Add a public contact email to show Connect with me/),
    ).toBeNull();
    expect((screen.getByPlaceholderText("you@brandmail.com") as HTMLInputElement).value).toBe(
      "jane@public.example",
    );
    expect(screen.getByRole("link", { name: "jane@public.example" }).getAttribute("href")).toBe(
      "mailto:jane@public.example",
    );
    expect(screen.getByText("Hide my public portfolio")).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: /Hide my public portfolio/ }).getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.getByTestId("portfolio-settings-columns").className).toMatch(
      /(^|\s|:)lg:columns-2(\s|$)/,
    );
    expect(screen.getByTestId("portfolio-settings-columns").className).not.toMatch(
      /grid-cols-2/,
    );
  });

  it("packs the editor like /settings, not a max-w-3xl single column", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const page = readFileSync(
      resolve(process.cwd(), "app/dashboard/portfolio/page.tsx"),
      "utf8",
    );
    expect(page).toContain("max-w-6xl");
    expect(page).not.toContain("max-w-3xl");
    const editor = readFileSync(
      resolve(process.cwd(), "components/marketplace/ProfileEditor.tsx"),
      "utf8",
    );
    expect(editor).toContain("SettingsColumns");
    expect(editor).toContain("sm:grid-cols-2");
    expect(editor).not.toContain("GlassCard");
    expect(editor).not.toContain("column-span");
    // Live preview packs under Share link in the left stack. Leaving it
    // after </SettingsColumns> reopens the hole beside the toggle column.
    const share = editor.indexOf('title="Share link"');
    const preview = editor.indexOf('title="Live preview"');
    const columnsEnd = editor.indexOf("</SettingsColumns>");
    expect(share).toBeGreaterThan(-1);
    expect(preview).toBeGreaterThan(share);
    expect(columnsEnd).toBeGreaterThan(preview);
  });

  it("packs Live preview under Share link instead of below the toggle column", async () => {
    vi.stubGlobal("fetch", mockFetch(editorData()));
    render(<ProfileEditor />);
    await waitFor(() => expect(screen.getByText("Share link")).toBeTruthy());
    expect(screen.getByText("Live preview")).toBeTruthy();

    const left = screen.getByTestId("portfolio-settings-basics-column");
    const right = screen.getByTestId("portfolio-settings-toggles-column");
    expect(left.className).toContain("space-y-4");
    expect(right.className).toContain("space-y-4");
    expect(left.className).not.toContain("justify-between");
    expect(left.className).not.toContain("items-stretch");

    expect(within(left).getByText("Share link")).toBeTruthy();
    expect(within(left).getByText("Live preview")).toBeTruthy();
    expect(within(left).queryByText("What brands see")).toBeNull();
    expect(within(right).getByText("What brands see")).toBeTruthy();
    expect(within(right).getByText("Charts")).toBeTruthy();
    expect(within(right).queryByText("Live preview")).toBeNull();

    const shareCard = within(left).getByText("Share link").closest("[class*='p-4']");
    const previewCard = screen.getByTestId("portfolio-live-preview");
    expect(shareCard?.nextElementSibling).toBe(previewCard);
  });

  it("renders the Hide toggle + live preview for a portfolio-LESS creator (no dead end)", async () => {
    // hasPortfolio:false but a preview + hidden state are still present → the
    // editor must show the toggle, not a "create a portfolio first" wall.
    vi.stubGlobal(
      "fetch",
      mockFetch(
        editorData({
          hasPortfolio: false,
          slug: "jane",
          status: null,
          settings: {
            hidden: false,
            listed: false,
            tags: [],
            headline: null,
            displayName: "Jane Doe",
            bio: null,
            tagline: null,
            niches: [],
            publicEmail: null,
            display: DEFAULT_PORTFOLIO_DISPLAY,
            curation: { featuredPostIds: [], featuredAccountIds: [], featuredBrandIds: [] },
          },
        }),
      ),
    );
    render(<ProfileEditor />);
    await waitFor(() =>
      expect(screen.getByText("Hide my public portfolio")).toBeTruthy(),
    );
    expect(screen.getByPlaceholderText("Your name")).toBeTruthy();
    expect(screen.getByText("Niches")).toBeTruthy();
    expect(screen.queryByPlaceholderText("beauty, skincare, lifestyle")).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "View Portfolio" })).toBeTruthy(),
    );
    expect(screen.getByText(/\/portfolio\/jane/)).toBeTruthy();
    expect(screen.getByText(/Live preview/)).toBeTruthy();
  });

  it("shows a hidden note + no public link when the creator is hidden", async () => {
    vi.stubGlobal(
      "fetch",
      mockFetch(editorData({ settings: { ...editorData().settings, hidden: true } })),
    );
    render(<ProfileEditor />);
    await waitFor(() =>
      expect(
        screen.getByRole("switch", { name: /Hide my public portfolio/ }).getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(screen.getByText(/You're hidden/)).toBeTruthy();
    // ⚠️ THESE ARE THE REAL CONTROLS. This assertion used to be
    // `queryByText(/View your public portfolio/)` — a string that exists
    // nowhere in the repo, so "no public link" passed vacuously while the
    // header link and the whole Share-link card still rendered, both pointing
    // at a URL that 404s for a hidden creator.
    expect(screen.queryByRole("link", { name: "View Portfolio" })).toBeNull();
    // (The slug itself still appears — inside the "You're hidden" warning,
    //  which names the URL that is now down. That is the point of the warning.)
    expect(screen.queryByText("Share link")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Copy$/ })).toBeNull();
  });

  it("PUTs the edited payload, niches chips, public email, preserving curation, sending hidden", async () => {
    const fetchMock = mockFetch(editorData());
    vi.stubGlobal("fetch", fetchMock);
    render(<ProfileEditor />);
    await waitFor(() =>
      expect((screen.getByPlaceholderText("Your name") as HTMLInputElement).value).toBe("Jane Doe"),
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove skincare" }));
    fireEvent.change(screen.getByPlaceholderText("Type a niche and press Enter"), {
      target: { value: "fitness" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
    fireEvent.change(screen.getByPlaceholderText("you@brandmail.com"), {
      target: { value: "work@jane.example" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save portfolio/ }));

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find((c) => c[1]?.method === "PUT");
      expect(putCall).toBeTruthy();
    });
    const putCall = fetchMock.mock.calls.find((c) => c[1]?.method === "PUT")!;
    const body = JSON.parse((putCall[1] as RequestInit).body as string);
    expect(body.niches).toEqual(["beauty", "fitness"]);
    expect(body.publicEmail).toBe("work@jane.example");
    expect(body.displayName).toBe("Jane Doe");
    expect(body.hidden).toBe(false);
    expect(body.display.stats.totalViews).toBe(true);
    expect(body.curation.featuredPostIds).toEqual(["p1"]);
    expect(body.curation.featuredAccountIds).toEqual([]);
    expect(body.curation.hiddenBrandIds).toEqual([]);
    expect(body.curation.showcaseBrands).toEqual([]);
    await waitFor(() => expect(screen.getByText("Portfolio saved.")).toBeTruthy());
    expect((screen.getByPlaceholderText("you@brandmail.com") as HTMLInputElement).value).toBe(
      "work@jane.example",
    );
    expect(screen.getByText("fitness")).toBeTruthy();
    expect(screen.queryByText("skincare")).toBeNull();
  });

  it("does not show Portfolio saved when the PUT payload wipes email or niches", async () => {
    const stale = editorData({
      settings: {
        ...editorData().settings,
        publicEmail: null,
        niches: [],
      },
    });
    const fetchMock = mockFetch(editorData(), () => ({
      ok: true,
      json: () => Promise.resolve(stale),
    }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ProfileEditor />);
    await waitFor(() =>
      expect((screen.getByPlaceholderText("Your name") as HTMLInputElement).value).toBe("Jane Doe"),
    );
    fireEvent.change(screen.getByPlaceholderText("you@brandmail.com"), {
      target: { value: "work@jane.example" },
    });
    fireEvent.change(screen.getByPlaceholderText("Type a niche and press Enter"), {
      target: { value: "Cars" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Add$/ }));
    fireEvent.click(screen.getByRole("button", { name: /Save portfolio/ }));
    await waitFor(() => expect(screen.getByText("Could not save.")).toBeTruthy());
    expect(screen.queryByText("Portfolio saved.")).toBeNull();
    expect((screen.getByPlaceholderText("you@brandmail.com") as HTMLInputElement).value).toBe(
      "work@jane.example",
    );
    expect(screen.getByText("Cars")).toBeTruthy();
  });

  it("toggling Hide on PUTs hidden:true", async () => {
    const fetchMock = mockFetch(editorData());
    vi.stubGlobal("fetch", fetchMock);
    render(<ProfileEditor />);
    await waitFor(() =>
      expect((screen.getByPlaceholderText("Your name") as HTMLInputElement).value).toBe("Jane Doe"),
    );
    // Flip the hide toggle, then save.
    fireEvent.click(screen.getByRole("switch", { name: /Hide my public portfolio/ }));
    fireEvent.click(screen.getByRole("button", { name: /Save portfolio/ }));

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find((c) => c[1]?.method === "PUT");
      expect(putCall).toBeTruthy();
    });
    const putCall = fetchMock.mock.calls.find((c) => c[1]?.method === "PUT")!;
    const body = JSON.parse((putCall[1] as RequestInit).body as string);
    expect(body.hidden).toBe(true);
  });

  it("surfaces a server error from the save", async () => {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (!init || init.method === "GET" || init.method === undefined) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(editorData()) } as Response);
      }
      return Promise.resolve({
        ok: false,
        status: 409,
        json: () => Promise.resolve({ error: "Portfolio data is invalid." }),
      } as Response);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<ProfileEditor />);
    await waitFor(() =>
      expect((screen.getByPlaceholderText("Your name") as HTMLInputElement).value).toBe("Jane Doe"),
    );
    fireEvent.click(screen.getByRole("button", { name: /Save portfolio/ }));
    await waitFor(() => expect(screen.getByText("Portfolio data is invalid.")).toBeTruthy());
  });
  it("defaults memberships as selected UGC deals", async () => {
    vi.stubGlobal(
      "fetch",
      mockFetch(
        editorData({
          pool: {
            videos: [],
            accounts: [],
            brands: [
              { key: "b1", name: "GlowCo", logoUrl: null, websiteUrl: null },
              { key: "b2", name: "Motion", logoUrl: null, websiteUrl: null },
            ],
          },
        }),
      ),
    );
    render(<ProfileEditor />);
    await waitFor(() => expect(screen.getByText("GlowCo")).toBeTruthy());
    const glow = screen.getByText("GlowCo").closest("label")!.querySelector("input")!;
    const motion = screen.getByText("Motion").closest("label")!.querySelector("input")!;
    expect(glow.checked).toBe(true);
    expect(motion.checked).toBe(true);
  });

  it("leaves extra open-catalog UGC deals unchecked until picked", async () => {
    vi.stubGlobal(
      "fetch",
      mockFetch(
        editorData({
          pool: {
            videos: [],
            accounts: [],
            brands: [{ key: "b1", name: "GlowCo", logoUrl: null, websiteUrl: null }],
          },
        }),
        undefined,
        [
          {
            id: "master-folk",
            name: "Folk",
            color: "#111",
            logoUrl: null,
            brandLabel: "Folk",
            niche: null,
            brandId: "folk-brand",
          },
        ],
      ),
    );
    render(<ProfileEditor />);
    const section = await waitFor(() => screen.getByTestId("portfolio-ugc-deals"));
    await waitFor(() => expect(within(section).getByText("Folk")).toBeTruthy());
    const glow = within(section).getByText("GlowCo").closest("label")!.querySelector("input")!;
    const folk = within(section).getByText("Folk").closest("label")!.querySelector("input")!;
    expect(glow.checked).toBe(true);
    expect(folk.checked).toBe(false);
  });

  it("adds an open catalog UGC deal without calling join", async () => {
    const fetchMock = mockFetch(
      editorData({
        pool: {
          videos: [],
          accounts: [],
          brands: [{ key: "b1", name: "GlowCo", logoUrl: null, websiteUrl: null }],
        },
      }),
      undefined,
      [
        {
          id: "master-folk",
          name: "Folk",
          color: "#111",
          logoUrl: null,
          brandLabel: "Folk",
          niche: null,
          brandId: "folk-brand",
        },
      ],
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<ProfileEditor />);
    const section = await waitFor(() => screen.getByTestId("portfolio-ugc-deals"));
    await waitFor(() => expect(within(section).getByText("Folk")).toBeTruthy());
    fireEvent.click(within(section).getByText("Folk").closest("label")!.querySelector("input")!);
    fireEvent.click(screen.getByRole("button", { name: /Save portfolio/ }));
    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find((c) => c[1]?.method === "PUT");
      expect(putCall).toBeTruthy();
    });
    const putCall = fetchMock.mock.calls.find((c) => c[1]?.method === "PUT")!;
    const body = JSON.parse((putCall[1] as RequestInit).body as string);
    expect(body.curation.showcaseBrands.map((b: { name: string }) => b.name)).toContain("Folk");
    expect(fetchMock.mock.calls.some((c) => /\/joinable\/[^/]+\/join/.test(String(c[0])))).toBe(false);
  });

  it("pages Brands to show at 5 rows and keeps checks across pages", async () => {
    const memberships = Array.from({ length: 7 }, (_, i) => ({
      key: `m${i + 1}`,
      name: `Member ${i + 1}`,
      logoUrl: null,
      websiteUrl: null,
    }));
    vi.stubGlobal(
      "fetch",
      mockFetch(
        editorData({
          pool: { videos: [], accounts: [], brands: memberships },
        }),
        undefined,
        [
          {
            id: "master-folk",
            name: "Folk Extra",
            color: "#111",
            logoUrl: null,
            brandLabel: "Folk",
            niche: "beauty",
            brandId: "folk-brand",
          },
        ],
      ),
    );
    render(<ProfileEditor />);
    const section = await waitFor(() => screen.getByTestId("portfolio-ugc-deals"));
    await waitFor(() => expect(within(section).getByText("Member 1")).toBeTruthy());
    expect(within(section).getByPlaceholderText("Search by UGC deal, brand, or niche")).toBeTruthy();
    expect(within(section).queryByText("Member 6")).toBeNull();
    expect(within(section).getAllByRole("checkbox")).toHaveLength(5);
    fireEvent.click(within(section).getByRole("button", { name: "Next page" }));
    await waitFor(() => expect(within(section).getByText("Member 6")).toBeTruthy());
    expect(within(section).queryByText("Member 1")).toBeNull();
    const member6 = within(section).getByText("Member 6").closest("label")!.querySelector("input")!;
    expect(member6.checked).toBe(true);
    const folk = within(section).getByText("Folk Extra").closest("label")!.querySelector("input")!;
    expect(folk.checked).toBe(false);
    fireEvent.click(folk);
    fireEvent.click(within(section).getByRole("button", { name: "Previous page" }));
    await waitFor(() => expect(within(section).getByText("Member 1")).toBeTruthy());
    expect(
      within(section).getByText("Member 1").closest("label")!.querySelector("input")!.checked,
    ).toBe(true);
    fireEvent.click(within(section).getByRole("button", { name: "Next page" }));
    await waitFor(() => expect(within(section).getByText("Folk Extra")).toBeTruthy());
    expect(
      within(section).getByText("Folk Extra").closest("label")!.querySelector("input")!.checked,
    ).toBe(true);
  });

  it("search filters the Brands to show list and resets to page 1", async () => {
    const memberships = Array.from({ length: 6 }, (_, i) => ({
      key: `m${i + 1}`,
      name: `Member ${i + 1}`,
      logoUrl: null,
      websiteUrl: null,
    }));
    vi.stubGlobal(
      "fetch",
      mockFetch(
        editorData({
          pool: { videos: [], accounts: [], brands: memberships },
        }),
        undefined,
        [
          {
            id: "master-glow",
            name: "Glow Night",
            color: "#111",
            logoUrl: null,
            brandLabel: "GlowCo",
            niche: "skincare",
            brandId: "glow-brand",
          },
        ],
      ),
    );
    render(<ProfileEditor />);
    const section = await waitFor(() => screen.getByTestId("portfolio-ugc-deals"));
    await waitFor(() => expect(within(section).getByText("Member 1")).toBeTruthy());
    fireEvent.click(within(section).getByRole("button", { name: "Next page" }));
    await waitFor(() => expect(within(section).getByText("Member 6")).toBeTruthy());
    fireEvent.change(within(section).getByPlaceholderText("Search by UGC deal, brand, or niche"), {
      target: { value: "glow" },
    });
    await waitFor(() => expect(within(section).getByText("Glow Night")).toBeTruthy());
    expect(within(section).queryByText("Member 6")).toBeNull();
    expect(within(section).queryByText("Member 1")).toBeNull();
    expect(within(section).queryByRole("button", { name: "Next page" })).toBeNull();
  });
});
