// @vitest-environment jsdom
/**
 * InspirationPickerPanel — the two campaign-scoped tabs.
 *
 * Owner ask (2026-08-01): "for attaching inspo vids there should be a sort by
 * campaign tab that shows vids in the same campaign, also a niche tab".
 *
 * Verifies:
 *   - a "Niche" tab appears alongside "This campaign" whenever the surface is
 *     campaign-scoped, and it lists LIBRARY videos in the campaign's niche
 *     (a different endpoint and a wider set than the campaign tab's);
 *   - each of the three ways those tabs can be empty says its OWN true thing:
 *     no campaign picked / campaign has no niche / niche is empty;
 *   - the tabs stay hidden on a surface that is not campaign-scoped;
 *   - "All" and "Trending" keep their exact wire values.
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

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InspirationPickerPanel } from "@/components/posts/InspirationPickerPanel";
import { ToastProvider } from "@/lib/toast-context";
import type { ReactNode } from "react";

function withToast(node: ReactNode) {
  return <ToastProvider>{node}</ToastProvider>;
}

const NICHE_CARD = {
  id: "nv-1",
  type: "TREND_VIDEO" as const,
  title: "Squat form in 12 seconds",
  thumbnailUrl: null,
  videoUrl: null,
  postUrl: "https://www.tiktok.com/@x/video/1",
  platform: "TIKTOK",
  createdAt: "2026-07-26T10:00:00.000Z",
  viewCount: 1200,
  likeCount: 30,
};

let fetchMock: ReturnType<typeof vi.fn>;
/** What GET .../inspiration/niche-videos answers with for this test. */
let nichePayload: unknown;

beforeEach(() => {
  nichePayload = {
    niche: { id: "niche-1", name: "Fitness & wellness" },
    items: [NICHE_CARD],
    nextCursor: null,
  };
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    // Order matters — the niche route lives UNDER /inspiration/.
    if (url.includes("/inspiration/niche-videos")) {
      return { ok: true, status: 200, json: async () => nichePayload } as Response;
    }
    if (url.includes("/api/inspiration/videos")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [], nextCursor: null }),
      } as Response;
    }
    if (url.includes("/inspiration")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ sources: [] }),
      } as Response;
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function urls(): string[] {
  return fetchMock.mock.calls.map(([u]) => String(u));
}

function nicheCalls(): string[] {
  return urls().filter((u) => u.includes("/inspiration/niche-videos"));
}

function renderPanel(
  props: Partial<React.ComponentProps<typeof InspirationPickerPanel>> = {},
) {
  return render(
    withToast(
      <InspirationPickerPanel
        postId="post-1"
        open
        onClose={() => {}}
        onPicked={() => {}}
        {...props}
      />,
    ),
  );
}

describe("InspirationPickerPanel — the Niche tab exists and is scoped", () => {
  it("shows Niche next to This campaign when a campaign is in scope", async () => {
    renderPanel({ campaignId: "camp-1" });

    expect(
      await screen.findByRole("tab", { name: "This UGC deal" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Niche" })).toBeInTheDocument();
    // The tabs it must not disturb.
    expect(screen.getByRole("tab", { name: "All" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Trending" })).toBeInTheDocument();
  });

  it("lists the campaign's niche videos off the campaign-scoped route", async () => {
    const user = userEvent.setup();
    renderPanel({ campaignId: "camp-1" });

    await user.click(await screen.findByRole("tab", { name: "Niche" }));

    await waitFor(() => expect(nicheCalls().length).toBe(1));
    expect(nicheCalls()[0]).toContain("/api/campaigns/camp-1/inspiration/niche-videos");
    // The niche is resolved server-side — the client never sends one.
    expect(nicheCalls()[0]).not.toContain("nicheId=");

    expect(
      await screen.findByRole("button", {
        name: /Preview Squat form in 12 seconds/i,
      }),
    ).toBeInTheDocument();
  });

  it("names the niche in the explainer line once it resolves", async () => {
    const user = userEvent.setup();
    renderPanel({ campaignId: "camp-1" });

    await user.click(await screen.findByRole("tab", { name: "Niche" }));

    await waitFor(() =>
      expect(screen.getByTestId("picker-tab-hint").textContent ?? "").toMatch(
        /Fitness & wellness/,
      ),
    );
  });

  it("keeps the Niche tab off a surface that is not campaign-scoped", async () => {
    renderPanel();
    await waitFor(() =>
      expect(urls().some((u) => u.includes("/api/inspiration/videos"))).toBe(true),
    );

    expect(screen.queryByRole("tab", { name: "Niche" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: "This UGC deal" }),
    ).not.toBeInTheDocument();
  });
});

describe("InspirationPickerPanel — honest empty states", () => {
  it("says the campaign has no niche instead of rendering a blank grid", async () => {
    nichePayload = { niche: null, items: [], nextCursor: null };
    const user = userEvent.setup();
    renderPanel({ campaignId: "camp-1" });

    await user.click(await screen.findByRole("tab", { name: "Niche" }));

    expect(
      await screen.findByText(/this UGC deal has no niche yet/i),
    ).toBeInTheDocument();
    // Not the generic "no inspiration videos yet" line — that would be false.
    expect(
      screen.queryByText(/no inspiration videos yet/i),
    ).not.toBeInTheDocument();
  });

  it("says the niche itself is empty, naming it, when it resolves with no rows", async () => {
    nichePayload = {
      niche: { id: "niche-1", name: "Fitness & wellness" },
      items: [],
      nextCursor: null,
    };
    const user = userEvent.setup();
    renderPanel({ campaignId: "camp-1" });

    await user.click(await screen.findByRole("tab", { name: "Niche" }));

    expect(
      await screen.findByText(
        /Nothing in the “Fitness & wellness” niche has been added to the library yet/i,
      ),
    ).toBeInTheDocument();
  });

  it("says no campaign is picked yet on a campaign-scoped surface with no id", async () => {
    const user = userEvent.setup();
    renderPanel({ campaignScoped: true, campaignId: null });

    // Both campaign-scoped tabs are offered even with no campaign…
    const campaignTab = await screen.findByRole("tab", {
      name: "This UGC deal",
    });
    expect(screen.getByRole("tab", { name: "Niche" })).toBeInTheDocument();

    await user.click(campaignTab);
    expect(
      await screen.findByText(/no UGC deal picked yet/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Niche" }));
    expect(
      await screen.findByText(/no UGC deal picked yet/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/A UGC deal's niche is what scopes this tab/i),
    ).toBeInTheDocument();

    // …and NOTHING is requested for a campaign that doesn't exist yet.
    expect(nicheCalls()).toHaveLength(0);
    expect(urls().some((u) => u.includes("/api/campaigns/"))).toBe(false);
  });

  it("opens on All (not on a tab that can only apologise) with no campaign", async () => {
    renderPanel({ campaignScoped: true, campaignId: null });
    await waitFor(() =>
      expect(urls().some((u) => u.includes("type=all"))).toBe(true),
    );
    expect(screen.getByRole("tab", { name: "All" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("offers the whole library as the way out of every empty tab", async () => {
    const user = userEvent.setup();
    renderPanel({ campaignScoped: true, campaignId: null });

    await user.click(await screen.findByRole("tab", { name: "Niche" }));
    await user.click(
      await screen.findByRole("button", { name: /browse the whole library/i }),
    );

    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "All" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
  });
});

describe("InspirationPickerPanel — All / Trending are unchanged", () => {
  it("still sends type=all and type=trend, and never a niche URL", async () => {
    const user = userEvent.setup();
    renderPanel({ campaignId: "camp-1" });

    await user.click(await screen.findByRole("tab", { name: "All" }));
    await waitFor(() =>
      expect(urls().some((u) => u.includes("type=all"))).toBe(true),
    );

    await user.click(screen.getByRole("tab", { name: "Trending" }));
    await waitFor(() =>
      expect(urls().some((u) => u.includes("type=trend"))).toBe(true),
    );

    expect(nicheCalls()).toHaveLength(0);
    expect(
      urls().filter((u) => u.includes("/api/inspiration/videos")).length,
    ).toBeGreaterThan(0);
  });
});
