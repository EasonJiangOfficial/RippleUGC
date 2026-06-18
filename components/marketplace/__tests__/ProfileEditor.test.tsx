// @vitest-environment jsdom
/**
 * Render + behavior coverage for the creator marketplace ProfileEditor.
 * Network (GET/PUT /api/portfolio/profile) is stubbed; verifies hydration from
 * the editor payload, the no-portfolio state, eligibility-reason display, and
 * that Save PUTs the edited payload (splitting comma lists, preserving curation).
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
    eligibility: { canList: true, reasons: [] },
    settings: {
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
      videoCount: 20,
      followers: 50_000,
      followersByPlatform: { INSTAGRAM: 50_000, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
      topVideos: [],
      trendingVideos: [],
      topAccounts: [],
      brands: [],
      generatedSiteUrl: null,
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
    expect(screen.getByText("Followers")).toBeTruthy();
  });

  it("shows the no-portfolio state", async () => {
    vi.stubGlobal("fetch", mockFetch(editorData({ hasPortfolio: false, preview: null })));
    render(<ProfileEditor />);
    await waitFor(() => expect(screen.getByText("No portfolio yet")).toBeTruthy());
  });

  it("renders eligibility reasons when the creator can't list", async () => {
    vi.stubGlobal(
      "fetch",
      mockFetch(
        editorData({
          eligibility: { canList: false, reasons: ["Add a short bio.", "Connect at least one social account."] },
        }),
      ),
    );
    render(<ProfileEditor />);
    await waitFor(() => expect(screen.getByText(/Before you can list/)).toBeTruthy());
    expect(screen.getByText("Add a short bio.")).toBeTruthy();
    expect(screen.getByText("Connect at least one social account.")).toBeTruthy();
  });

  it("PUTs the edited payload, splitting comma lists and preserving curation", async () => {
    const fetchMock = mockFetch(editorData());
    vi.stubGlobal("fetch", fetchMock);
    render(<ProfileEditor />);
    await waitFor(() =>
      expect((screen.getByPlaceholderText("Your name") as HTMLInputElement).value).toBe("Jane Doe"),
    );

    fireEvent.change(screen.getByPlaceholderText("beauty, skincare, lifestyle"), {
      target: { value: "beauty, fitness" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save profile/ }));

    await waitFor(() => {
      const putCall = fetchMock.mock.calls.find((c) => c[1]?.method === "PUT");
      expect(putCall).toBeTruthy();
    });
    const putCall = fetchMock.mock.calls.find((c) => c[1]?.method === "PUT")!;
    const body = JSON.parse((putCall[1] as RequestInit).body as string);
    expect(body.niches).toEqual(["beauty", "fitness"]);
    expect(body.displayName).toBe("Jane Doe");
    expect(body.curation).toEqual({ featuredPostIds: ["p1"], featuredAccountIds: [], featuredBrandIds: [] });
    await waitFor(() => expect(screen.getByText("Profile saved.")).toBeTruthy());
  });

  it("surfaces a 422 eligibility rejection from the server", async () => {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (!init || init.method === "GET" || init.method === undefined) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(editorData()) } as Response);
      }
      return Promise.resolve({
        ok: false,
        status: 422,
        json: () => Promise.resolve({ error: "Not eligible to list yet.", reasons: ["Add a short bio."] }),
      } as Response);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<ProfileEditor />);
    await waitFor(() =>
      expect((screen.getByPlaceholderText("Your name") as HTMLInputElement).value).toBe("Jane Doe"),
    );
    fireEvent.click(screen.getByRole("button", { name: /Save profile/ }));
    await waitFor(() => expect(screen.getByText("Not eligible to list yet.")).toBeTruthy());
  });
});
