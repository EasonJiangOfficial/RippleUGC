// @vitest-environment jsdom
/**
 * Render + behavior coverage for the creator marketplace ProfileEditor.
 * Network (GET/PUT /api/portfolio/profile) is stubbed; verifies hydration from
 * the editor payload, the "Hide me from the marketplace" opt-out toggle (incl.
 * for a portfolio-less creator), and that Save PUTs the edited payload
 * (splitting comma lists, preserving curation, sending the hidden flag).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { ProfileEditor } from "@/components/marketplace/ProfileEditor";
import type { CreatorProfileEditorData } from "@/lib/marketplace/types";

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
      generatedSiteUrl: null,
      acceptsInquiries: true,
    },
    pool: { videos: [], accounts: [], brands: [] },
    ...over,
  };
}

function mockFetch(get: CreatorProfileEditorData, putImpl?: () => Partial<Response>) {
  return vi.fn((url: string, init?: RequestInit) => {
    if (!init || init.method === undefined || init.method === "GET") {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(get) } as Response);
    }
    const r = putImpl?.() ?? { ok: true, json: () => Promise.resolve(get) };
    return Promise.resolve(r as Response);
  });
}

describe("ProfileEditor", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("hydrates the form from the editor payload", async () => {
    vi.stubGlobal("fetch", mockFetch(editorData()));
    render(<ProfileEditor />);
    await waitFor(() =>
      expect((screen.getByPlaceholderText("Your name") as HTMLInputElement).value).toBe("Jane Doe"),
    );
    expect((screen.getByPlaceholderText(/Beauty & lifestyle/) as HTMLInputElement).value).toBe(
      "Beauty UGC",
    );
    expect(screen.getByText(/Live preview/)).toBeTruthy();
    expect(screen.getByText("Total views")).toBeTruthy();
    expect(screen.getByText("Campaign views")).toBeTruthy();
    expect(screen.getByText("Followers")).toBeTruthy();
    expect(screen.getByText("Engagement")).toBeTruthy();
    expect(screen.getByText("/portfolio/jane")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Copy$/ })).toBeTruthy();
    // The opt-out toggle renders (shown-by-default copy + the Hide toggle).
    expect(screen.getByText("Hide me from the marketplace")).toBeTruthy();
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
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
            curation: { featuredPostIds: [], featuredAccountIds: [], featuredBrandIds: [] },
          },
        }),
      ),
    );
    render(<ProfileEditor />);
    await waitFor(() =>
      expect(screen.getByText("Hide me from the marketplace")).toBeTruthy(),
    );
    // Name/headline/bio always show; niches/tags stay portfolio-only.
    expect(screen.getByPlaceholderText("Your name")).toBeTruthy();
    expect(screen.queryByPlaceholderText("beauty, skincare, lifestyle")).toBeNull();
    expect(screen.getByText("/portfolio/jane")).toBeTruthy();
    expect(screen.getByText(/Live preview/)).toBeTruthy();
  });

  it("shows a hidden note + no public link when the creator is hidden", async () => {
    vi.stubGlobal(
      "fetch",
      mockFetch(editorData({ settings: { ...editorData().settings, hidden: true } })),
    );
    render(<ProfileEditor />);
    await waitFor(() =>
      expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true"),
    );
    expect(screen.getByText(/You're hidden/)).toBeTruthy();
    // The "View your public portfolio" link is hidden while opted out.
    expect(screen.queryByText(/View your public portfolio/)).toBeNull();
  });

  it("PUTs the edited payload, splitting comma lists, preserving curation, sending hidden", async () => {
    const fetchMock = mockFetch(editorData());
    vi.stubGlobal("fetch", fetchMock);
    render(<ProfileEditor />);
    await waitFor(() =>
      expect((screen.getByPlaceholderText("Your name") as HTMLInputElement).value).toBe("Jane Doe"),
    );

    fireEvent.change(screen.getByPlaceholderText("beauty, skincare, lifestyle"), {
      target: { value: "beauty, fitness" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save portfolio/ }));

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find((c) => c[1]?.method === "PUT");
      expect(putCall).toBeTruthy();
    });
    const putCall = fetchMock.mock.calls.find((c) => c[1]?.method === "PUT")!;
    const body = JSON.parse((putCall[1] as RequestInit).body as string);
    expect(body.niches).toEqual(["beauty", "fitness"]);
    expect(body.displayName).toBe("Jane Doe");
    expect(body.hidden).toBe(false);
    expect(body.curation).toEqual({ featuredPostIds: ["p1"], featuredAccountIds: [], featuredBrandIds: [] });
    await waitFor(() => expect(screen.getByText("Portfolio saved.")).toBeTruthy());
  });

  it("toggling Hide on PUTs hidden:true", async () => {
    const fetchMock = mockFetch(editorData());
    vi.stubGlobal("fetch", fetchMock);
    render(<ProfileEditor />);
    await waitFor(() =>
      expect((screen.getByPlaceholderText("Your name") as HTMLInputElement).value).toBe("Jane Doe"),
    );
    // Flip the hide toggle, then save.
    fireEvent.click(screen.getByRole("switch"));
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
});
