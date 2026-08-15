// @vitest-environment jsdom
/**
 * Admin → Inspiration → "To review" — the approve/reject queue.
 *
 * Owner ruling 2026-07-26: "dont auto put creators with over 10k views per vid
 * as a popular creator, notify me in admin page and I manually get to reject
 * or approve them to be a popular creator."
 *
 * Two things this asserts that nothing else can:
 *
 *  1. THE NOTIFICATION. The count badge has to be visible WITHOUT opening the
 *     queue — a notice you only see after navigating to it is not a notice.
 *  2. RECOGNISABILITY. The owner decides by recognising the account, so each
 *     row must carry the avatar, handle, display name, platform, followers and
 *     the view figure, with a working profile link — and NO link when the
 *     handle is an unresolved `ref:` placeholder, because that URL 404s.
 *
 * The empty state gets its own case because the queue was genuinely EMPTY the
 * day this shipped (everything already over the bar was grandfathered), so it
 * must read as "all caught up" and not as a failed fetch.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  fireEvent,
  within,
} from "@testing-library/react";
import { ToastProvider } from "@/lib/toast-context";

import AdminInspirationTab from "@/app/admin/components/AdminInspirationTab";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function candidate(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "cand-1",
    platform: "TIKTOK",
    username: "skynews",
    displayName: "Sky News",
    profilePicUrl: "https://cdn.example/sky.jpg",
    followerCount: 4_200_000,
    maxVideoViews: 88_000,
    videoCount: 31,
    lastScrapedAt: null,
    profileUrl: "https://www.tiktok.com/@skynews",
    placeholderHandle: false,
    source: "ADMIN",
    ...overrides,
  };
}

let queuePayload: {
  count: number;
  truncated: boolean;
  candidates: unknown[];
} = { count: 0, truncated: false, candidates: [] };
let overridePosts: Array<Record<string, unknown>> = [];

function renderTab() {
  return render(
    <ToastProvider>
      <AdminInspirationTab />
    </ToastProvider>,
  );
}

async function openReviewTab() {
  await waitFor(() => {
    expect(screen.getByRole("button", { name: /To review/i })).toBeInTheDocument();
  });
  fireEvent.click(screen.getByRole("button", { name: /To review/i }));
}

beforeEach(() => {
  overridePosts = [];
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockImplementation(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/niches") return jsonResponse({ niches: [] });
      if (url === "/api/admin/campaigns") return jsonResponse({ masters: [] });
      if (url.startsWith("/api/admin/inspiration/popular-review")) {
        return jsonResponse(queuePayload);
      }
      if (url.startsWith("/api/admin/inspiration/popular")) {
        if (init?.method === "POST") {
          overridePosts.push(JSON.parse(init.body as string));
          return jsonResponse({ creator: { isPopular: true } });
        }
        return jsonResponse({ creators: [] });
      }
      throw new Error(`unexpected fetch: ${url} ${init?.method}`);
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminInspirationTab — the review badge notifies", () => {
  it("shows the pending count on the tab WITHOUT opening it", async () => {
    queuePayload = {
      count: 3,
      truncated: false,
      candidates: [candidate()],
    };
    renderTab();

    await waitFor(() => {
      expect(
        screen.getByLabelText("3 creators waiting for review"),
      ).toBeInTheDocument();
    });
    // Still on the default (Niches) sub-view — the badge did the notifying.
    expect(screen.queryByText("Creators to review")).toBeNull();
  });

  it("shows NO badge when nothing is pending", async () => {
    queuePayload = { count: 0, truncated: false, candidates: [] };
    renderTab();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /To review/i })).toBeInTheDocument();
    });
    expect(screen.queryByLabelText(/waiting for review/)).toBeNull();
  });
});

describe("AdminInspirationTab — review queue empty state", () => {
  it("reads as deliberately empty, not broken", async () => {
    queuePayload = { count: 0, truncated: false, candidates: [] };
    renderTab();
    await openReviewTab();

    await waitFor(() => {
      expect(screen.getByText("Nothing to review")).toBeInTheDocument();
    });
    expect(
      screen.getByText(/has already been approved or rejected/i),
    ).toBeInTheDocument();
  });
});

describe("AdminInspirationTab — review queue rows are identifiable", () => {
  it("renders avatar, handle, display name, platform, followers and views", async () => {
    queuePayload = { count: 1, truncated: false, candidates: [candidate()] };
    renderTab();
    await openReviewTab();

    await waitFor(() => {
      expect(screen.getByText("@skynews")).toBeInTheDocument();
    });
    const row = screen.getByText("@skynews").closest(".surface-card") as HTMLElement;
    expect(within(row).getByText("Sky News")).toBeInTheDocument();
    expect(within(row).getByText("TIKTOK")).toBeInTheDocument();
    expect(within(row).getByText(/88,000/)).toBeInTheDocument();
    expect(within(row).getByText(/4,200,000/)).toBeInTheDocument();
    expect(row.querySelector("img")).toHaveAttribute(
      "src",
      "https://cdn.example/sky.jpg",
    );
  });

  it("links the handle to the real profile", async () => {
    queuePayload = { count: 1, truncated: false, candidates: [candidate()] };
    renderTab();
    await openReviewTab();

    await waitFor(() => {
      expect(screen.getByText("@skynews")).toBeInTheDocument();
    });
    expect(screen.getByRole("link", { name: /@skynews/ })).toHaveAttribute(
      "href",
      "https://www.tiktok.com/@skynews",
    );
  });

  it("renders NO link for a ref: placeholder handle, and says why", async () => {
    queuePayload = {
      count: 1,
      truncated: false,
      candidates: [
        candidate({
          id: "cand-ref",
          username: "ref:instagram:17841400000000000",
          displayName: null,
          profileUrl: null,
          placeholderHandle: true,
        }),
      ],
    };
    renderTab();
    await openReviewTab();

    await waitFor(() => {
      expect(
        screen.getByText("@ref:instagram:17841400000000000"),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("link", { name: /ref:instagram/ })).toBeNull();
    expect(screen.getByText("Handle unresolved")).toBeInTheDocument();
  });
});

describe("AdminInspirationTab — approve and reject", () => {
  it("Approve POSTs PROMOTE, drops the row, and decrements the badge", async () => {
    queuePayload = { count: 1, truncated: false, candidates: [candidate()] };
    renderTab();
    await openReviewTab();

    await waitFor(() => {
      expect(screen.getByText("@skynews")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /Approve/i }));

    await waitFor(() => {
      expect(overridePosts).toEqual([
        { creatorId: "cand-1", override: "PROMOTE" },
      ]);
    });
    // ⚠️ ALL THREE IN ONE waitFor, not one waitFor plus two bare assertions.
    // Dropping the row and decrementing the badge are SEPARATE React state
    // updates. Waiting only on the row and then reading the badge bare means
    // reading it a tick early — which is exactly what happened once the suite
    // grew big enough to slow the render down (green alone and at directory
    // scope, red twice in the full run). The assertion was racing, not the
    // component.
    await waitFor(() => {
      expect(screen.queryByText("@skynews")).toBeNull();
      expect(screen.queryByLabelText(/waiting for review/)).toBeNull();
      expect(screen.getByText("Nothing to review")).toBeInTheDocument();
    });
  });

  it("Reject POSTs EXCLUDE (the permanent arm), not DEMOTE", async () => {
    queuePayload = { count: 1, truncated: false, candidates: [candidate()] };
    renderTab();
    await openReviewTab();

    await waitFor(() => {
      expect(screen.getByText("@skynews")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /Reject/i }));

    await waitFor(() => {
      expect(overridePosts).toEqual([
        { creatorId: "cand-1", override: "EXCLUDE" },
      ]);
    });
  });
});
