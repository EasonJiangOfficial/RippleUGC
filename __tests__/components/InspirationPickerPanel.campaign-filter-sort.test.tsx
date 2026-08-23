// @vitest-environment jsdom
/**
 * This campaign tab — creator filter + shared inspiration sort keys.
 *
 * Callers: vitest only. Covers GET /api/campaigns/[id]/inspiration sources
 * (origin, popularNicheId, campaignNicheId). User: filter by creator and
 * sort by most views, most recent, and the other options already on the
 * inspiration component.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/toast-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/toast-context")>();
  return {
    ...actual,
    useToast: () => ({
      toasts: [],
      success: vi.fn(),
      error: vi.fn(),
      warning: vi.fn(),
      info: vi.fn(),
      dismiss: vi.fn(),
    }),
    ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  };
});

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InspirationPickerPanel } from "@/components/posts/InspirationPickerPanel";
import { ToastProvider } from "@/lib/toast-context";
import type { ReactNode } from "react";

function withToast(node: ReactNode) {
  return <ToastProvider>{node}</ToastProvider>;
}

const CAMPAIGN_ID = "camp-1";

function video(
  over: Partial<Record<string, unknown>> & { id: string; caption: string },
) {
  return {
    platformVideoId: `pv_${over.id}`,
    thumbnailUrl: "https://cdn.example.com/x.jpg",
    postUrl: `https://www.tiktok.com/@c/video/${over.id}`,
    likeCount: 1,
    commentCount: 0,
    transcript: null,
    viewCount: 100,
    postedAt: "2026-06-01T00:00:00.000Z",
    ...over,
  };
}

const SOURCES = [
  {
    id: "src-alice",
    platform: "TIKTOK",
    username: "alice",
    origin: "MANUAL",
    popularNicheId: "niche-a",
    lastScrapedAt: "2026-08-01T00:00:00.000Z",
    scrapeError: null,
    publicCreatorId: "pc-alice",
    videos: [
      video({
        id: "alice-old-viral",
        caption: "alice viral",
        viewCount: 50_000,
        postedAt: "2026-01-01T00:00:00.000Z",
      }),
      video({
        id: "alice-new",
        caption: "alice new",
        viewCount: 20,
        postedAt: "2026-08-01T00:00:00.000Z",
      }),
    ],
  },
  {
    id: "src-bob",
    platform: "INSTAGRAM",
    username: "bob",
    origin: "CAMPAIGN",
    popularNicheId: "niche-a",
    lastScrapedAt: "2026-06-01T00:00:00.000Z",
    scrapeError: null,
    publicCreatorId: "pc-bob",
    videos: [
      video({
        id: "bob-mid",
        caption: "bob mid",
        viewCount: 800,
        postedAt: "2026-06-01T00:00:00.000Z",
      }),
    ],
  },
  {
    id: "src-empty",
    platform: "TIKTOK",
    username: "quietone",
    origin: "MANUAL",
    popularNicheId: "niche-z",
    lastScrapedAt: "2026-06-01T00:00:00.000Z",
    scrapeError: null,
    publicCreatorId: "pc-quiet",
    videos: [],
  },
];

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes(`/api/campaigns/${CAMPAIGN_ID}/inspiration`)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sources: SOURCES,
          campaignNicheId: "niche-a",
        }),
      } as Response;
    }
    if (url.includes("/api/inspiration/videos")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [], nextCursor: null }),
      } as Response;
    }
    throw new Error(`unexpected fetch: ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function previewLabels(): string[] {
  return screen
    .getAllByRole("button", { name: /preview /i })
    .map((el) => el.getAttribute("aria-label") ?? "");
}

async function renderCampaignTab() {
  render(
    withToast(
      <InspirationPickerPanel
        postId="post-1"
        open
        campaignId={CAMPAIGN_ID}
        onClose={() => {}}
        onPicked={() => {}}
      />,
    ),
  );
  await waitFor(() => {
    expect(screen.getByRole("button", { name: /preview alice new/i })).toBeInTheDocument();
  });
}

describe("InspirationPickerPanel — This campaign filter/sort", () => {
  it("defaults to Most Recent and offers the shared filter + sort controls", async () => {
    await renderCampaignTab();
    expect(previewLabels()).toEqual([
      "Preview alice new",
      "Preview bob mid",
      "Preview alice viral",
    ]);
    const filter = screen.getByRole("combobox", { name: /filter by creator/i });
    expect(
      within(filter).getByRole("option", { name: "All tracked creators" }),
    ).toBeInTheDocument();
    expect(
      within(filter).getByRole("option", { name: "Same UGC deal" }),
    ).toBeInTheDocument();
    expect(
      within(filter).getByRole("option", { name: "Same niche" }),
    ).toBeInTheDocument();
    expect(
      within(filter).getByRole("option", { name: "@alice (2)" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Most Recent" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Most Viewed" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("filters the grid to one creator", async () => {
    const user = userEvent.setup();
    await renderCampaignTab();
    await user.selectOptions(
      screen.getByRole("combobox", { name: /filter by creator/i }),
      "alice",
    );
    expect(previewLabels()).toEqual([
      "Preview alice new",
      "Preview alice viral",
    ]);
    expect(
      screen.queryByRole("button", { name: /preview bob mid/i }),
    ).not.toBeInTheDocument();
  });

  it("sorts by Most Viewed", async () => {
    const user = userEvent.setup();
    await renderCampaignTab();
    await user.click(screen.getByRole("button", { name: "Most Viewed" }));
    expect(previewLabels()).toEqual([
      "Preview alice viral",
      "Preview bob mid",
      "Preview alice new",
    ]);
  });

  it("sorts by Most Recent after flipping away and back", async () => {
    const user = userEvent.setup();
    await renderCampaignTab();
    await user.click(screen.getByRole("button", { name: "Most Viewed" }));
    await user.click(screen.getByRole("button", { name: "Most Recent" }));
    expect(previewLabels()).toEqual([
      "Preview alice new",
      "Preview bob mid",
      "Preview alice viral",
    ]);
  });

  it("Same campaign hides manually added creators", async () => {
    const user = userEvent.setup();
    await renderCampaignTab();
    await user.selectOptions(
      screen.getByRole("combobox", { name: /filter by creator/i }),
      "campaign",
    );
    expect(previewLabels()).toEqual(["Preview bob mid"]);
  });

  it("shows an empty state when the filter has no videos", async () => {
    const user = userEvent.setup();
    await renderCampaignTab();
    await user.selectOptions(
      screen.getByRole("combobox", { name: /filter by creator/i }),
      "quietone",
    );
    expect(screen.queryByRole("button", { name: /preview /i })).not.toBeInTheDocument();
    expect(
      screen.getByText(/no videos match this filter/i),
    ).toBeInTheDocument();
  });
});
