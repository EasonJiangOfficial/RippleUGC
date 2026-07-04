// @vitest-environment jsdom
/**
 * Component tests for AlertsPageClient (§9.5): loading skeletons → data,
 * empty-state copy, fetch error → Retry, WINS-above-NEEDS-ATTENTION
 * grouping, filter changes narrowing the query, pagination math
 * (47 alerts → 3 pages, "Showing 1–20 of 47"), and the optimistic
 * mark-read / dismiss actions.
 *
 * framer-motion is mocked with a CACHED per-tag proxy — uncached proxies
 * remount subtrees on every render (known flake source).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const {
            initial,
            animate,
            exit,
            transition,
            whileTap,
            layoutId,
            ...rest
          } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    LayoutGroup: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

import { AlertsPageClient } from "@/components/alerts/AlertsPageClient";
import type { CreatorTrendAlertDTO } from "@/lib/alerts/creator-trends/types";

function dto(over: Partial<CreatorTrendAlertDTO> = {}): CreatorTrendAlertDTO {
  return {
    id: "alert-1",
    creatorId: "creator-a",
    creatorName: "Alice",
    creatorImage: null,
    alertType: "MOMENTUM_SURGE",
    severity: "WIN",
    group: "WINS",
    title: "Views surging week-over-week",
    message: "Views jumped 240%…",
    context: { deltaPct: 240 },
    readAt: null,
    dismissedAt: null,
    lastTriggeredAt: "2026-06-10T05:30:00.000Z",
    createdAt: "2026-06-10T05:30:00.000Z",
    ...over,
  };
}

function payload(over: Partial<Record<string, unknown>> = {}) {
  return {
    alerts: [
      dto(),
      dto({
        id: "alert-2",
        creatorId: "creator-b",
        creatorName: "Bob",
        alertType: "GOING_DORMANT",
        severity: "WARN",
        group: "NEEDS_ATTENTION",
        title: "Going dormant",
        message: "31 days since last post.",
        context: { daysSinceLast: 31 },
      }),
    ],
    unreadCount: 2,
    total: 2,
    page: 1,
    limit: 20,
    ...over,
  };
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue({
    ok: true,
    json: () => Promise.resolve(payload()),
  });
});

describe("AlertsPageClient · states", () => {
  it("shows loading skeletons, then the data", async () => {
    render(<AlertsPageClient variant="brand" />);
    expect(screen.getByLabelText(/loading alerts/i)).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByText("Views surging week-over-week")).toBeTruthy(),
    );
  });

  it("renders the empty state with the spec copy", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve(payload({ alerts: [], unreadCount: 0, total: 0, page: 1, limit: 20 })),
    });
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() => expect(screen.getByText("No alerts yet")).toBeTruthy());
    expect(
      screen.getByText(/performance is looking solid/i),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /back to dashboard/i }).getAttribute("href"),
    ).toBe("/brand/dashboard");
  });

  it("shows an error card with Retry on fetch failure, and recovers", async () => {
    fetchMock.mockRejectedValueOnce(new Error("network down"));
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() =>
      expect(screen.getByText(/could not load alerts/i)).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await waitFor(() =>
      expect(screen.getByText("Views surging week-over-week")).toBeTruthy(),
    );
  });
});

describe("AlertsPageClient · grouping + filters", () => {
  it("renders WINS above NEEDS ATTENTION", async () => {
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() => expect(screen.getByRole("region", { name: "Wins" })).toBeTruthy());
    const sections = screen.getAllByRole("region");
    expect(sections[0].getAttribute("aria-label")).toBe("Wins");
    expect(sections[1].getAttribute("aria-label")).toBe("Needs Attention");
  });

  it("refetches with status=unread when the Unread filter is chosen", async () => {
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() => expect(screen.getByRole("region", { name: "Wins" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Unread" }));
    await waitFor(() => {
      const urls = fetchMock.mock.calls.map((c) => String(c[0]));
      expect(urls.some((u) => u.includes("status=unread"))).toBe(true);
    });
  });

  it("shows the no-matches state (not 'No alerts yet') when filters empty the list", async () => {
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes("status=unread")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve(payload({ alerts: [], unreadCount: 0, total: 0, page: 1, limit: 20 })),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(payload()),
      });
    });
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() => expect(screen.getByRole("region", { name: "Wins" })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Unread" }));

    await waitFor(() =>
      expect(screen.getByText(/no alerts match these filters/i)).toBeTruthy(),
    );
    expect(screen.queryByText("No alerts yet")).toBeNull();

    // Clear filters resets to defaults and refetches.
    fireEvent.click(screen.getByRole("button", { name: /clear filters/i }));
    await waitFor(() =>
      expect(screen.getByText("Views surging week-over-week")).toBeTruthy(),
    );
  });

  it("hits the community endpoint on the community variant", async () => {
    render(<AlertsPageClient variant="community" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "/api/community/alerts?",
    );
  });
});

describe("AlertsPageClient · pagination math", () => {
  it("47 alerts → 'Showing 1-20 of 47' and 3 page buttons", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(payload({ total: 47 })),
    });
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() =>
      expect(screen.getByText(/showing 1-20 of 47 alerts/i)).toBeTruthy(),
    );
    expect(screen.getByRole("button", { name: "1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "3" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "4" })).toBeNull();
  });
});

describe("AlertsPageClient · optimistic actions", () => {
  it("mark-read POSTs and flips the row immediately", async () => {
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() => expect(screen.getByRole("region", { name: "Wins" })).toBeTruthy());

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ success: true }),
    });
    const markButtons = screen.getAllByRole("button", {
      name: /mark alert as read/i,
    });
    fireEvent.click(markButtons[0]);

    await waitFor(() => {
      const posted = fetchMock.mock.calls.find(
        (c) => c[1]?.method === "POST" && String(c[0]).includes("/read"),
      );
      expect(posted).toBeTruthy();
      expect(String(posted![0])).toBe("/api/brand/alerts/alert-1/read");
    });
    // The clicked card's Mark Read button is gone (row now read).
    expect(
      screen.getAllByRole("button", { name: /mark alert as read/i }),
    ).toHaveLength(1);
  });

  it("under the Unread filter, mark-read removes the card from the list", async () => {
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Wins" })).toBeTruthy(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Unread" }));
    await waitFor(() => {
      const urls = fetchMock.mock.calls.map((c) => String(c[0]));
      expect(urls.some((u) => u.includes("status=unread"))).toBe(true);
    });
    await waitFor(() =>
      expect(screen.getByText("Views surging week-over-week")).toBeTruthy(),
    );

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ success: true }),
    });
    fireEvent.click(
      screen.getAllByRole("button", { name: /mark alert as read/i })[0],
    );

    // The just-read alert no longer matches the Unread query — its card is
    // dropped immediately, not left stale until the next refetch.
    await waitFor(() =>
      expect(screen.queryByText("Views surging week-over-week")).toBeNull(),
    );
    expect(screen.getByText("Going dormant")).toBeTruthy();
  });

  it("dismiss removes the card immediately", async () => {
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() => expect(screen.getByText("Going dormant")).toBeTruthy());

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ success: true }),
    });
    const dismissButtons = screen.getAllByRole("button", {
      name: /dismiss alert/i,
    });
    fireEvent.click(dismissButtons[1]); // the dormant card

    await waitFor(() =>
      expect(screen.queryByText("Going dormant")).toBeNull(),
    );
    const posted = fetchMock.mock.calls.find(
      (c) => c[1]?.method === "POST" && String(c[0]).includes("/dismiss"),
    );
    expect(String(posted![0])).toBe("/api/brand/alerts/alert-2/dismiss");
  });

  it("refetches the page when dismissing its last card while more alerts remain", async () => {
    // Page shows one card but total says 21 (another page exists).
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(payload({ alerts: [dto()], total: 21 })),
    });
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() =>
      expect(screen.getByText("Views surging week-over-week")).toBeTruthy(),
    );
    const listFetchesBefore = fetchMock.mock.calls.filter(
      (c) => c[1]?.method !== "POST",
    ).length;

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ success: true }),
    });
    fireEvent.click(screen.getByRole("button", { name: /dismiss alert/i }));

    // The optimistic removal empties the page with total still > 0 — the
    // client must refill rather than strand an empty list.
    await waitFor(() => {
      const listFetchesAfter = fetchMock.mock.calls.filter(
        (c) => c[1]?.method !== "POST",
      ).length;
      expect(listFetchesAfter).toBe(listFetchesBefore + 1);
    });
  });
});
