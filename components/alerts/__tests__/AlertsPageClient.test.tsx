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
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  configure,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";

// Every test here mounts AlertsPageClient's FULL post-load tree, which
// includes AlertsDiscordCard's heavy sibling subtree (2x
// MessagingIntegrationCard each doing a 3-way Promise.all fetch,
// AlertsDigestToggle, AlertRoutingMatrix). That's real extra commit + effect
// work on top of the alerts-list render, so under full-suite parallel CPU
// contention the default 1000ms asyncUtilTimeout can starve even when
// nothing is actually broken (the general "waitFor timeout" flake class,
// distinct from the call-count bug fixed below). Raising it file-scoped
// gives real headroom without loosening any assertion — vitest's own
// 30s testTimeout is still the hard ceiling if something is genuinely stuck.
configure({ asyncUtilTimeout: 5000 });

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

// n alerts alternating WINS/NEEDS_ATTENTION, titled "Alert title 1".."Alert
// title n" — used to prove the collapse slices the FETCHED-ORDER array (not
// a per-group slice) before the Wins/Needs-Attention split happens.
function manyAlerts(n: number): CreatorTrendAlertDTO[] {
  return Array.from({ length: n }, (_, i) =>
    dto({
      id: `alert-${i + 1}`,
      creatorId: `creator-${i + 1}`,
      creatorName: `Creator ${i + 1}`,
      title: `Alert title ${i + 1}`,
      group: i % 2 === 0 ? "WINS" : "NEEDS_ATTENTION",
    }),
  );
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
  it("47 alerts → 'Showing 1-20 of 47' and 3 page buttons (after expanding)", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(payload({ total: 47 })),
    });
    render(<AlertsPageClient variant="brand" />);
    // total (47) > COLLAPSED_LIMIT collapses the list by default — pagination
    // only reappears once the org expands, exactly like today's full list.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /show all 47 alerts/i }),
      ).toBeTruthy(),
    );
    fireEvent.click(
      screen.getByRole("button", { name: /show all 47 alerts/i }),
    );
    await waitFor(() =>
      expect(screen.getByText(/showing 1-20 of 47 alerts/i)).toBeTruthy(),
    );
    expect(screen.getByRole("button", { name: "1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "3" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "4" })).toBeNull();
  });
});

describe("AlertsPageClient · collapsed list (§7 follow-up)", () => {
  it("collapses to 3 AlertCards with a 'Show all N' button sourced from data.total, not alerts.length", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve(
          payload({ alerts: manyAlerts(7), total: 24, unreadCount: 24 }),
        ),
    });
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() => expect(screen.getByText("Alert title 1")).toBeTruthy());

    // First 3 in fetched order render (2 WINS + 1 NEEDS_ATTENTION split
    // across their sections); the rest are hidden.
    expect(screen.getByText("Alert title 2")).toBeTruthy();
    expect(screen.getByText("Alert title 3")).toBeTruthy();
    expect(screen.queryByText("Alert title 4")).toBeNull();
    expect(screen.queryByText("Alert title 7")).toBeNull();
    expect(
      screen.getAllByRole("button", { name: /mark alert as read/i }),
    ).toHaveLength(3);

    // "24", not "7" (data.alerts.length) — the button must read the real
    // cross-page total, not what happened to be fetched for this page.
    expect(
      screen.getByRole("button", { name: /show all 24 alerts/i }),
    ).toBeTruthy();

    // The Discord integrations card renders in every collapse state.
    expect(await screen.findByTestId("alerts-digest-toggle")).toBeTruthy();
  });

  it("expanding renders every fetched alert plus pagination, and removes the button", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve(payload({ alerts: manyAlerts(7), total: 24 })),
    });
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() => expect(screen.getByText("Alert title 1")).toBeTruthy());

    fireEvent.click(
      screen.getByRole("button", { name: /show all 24 alerts/i }),
    );

    await waitFor(() =>
      expect(screen.getByText("Alert title 7")).toBeTruthy(),
    );
    for (let i = 1; i <= 7; i++) {
      expect(screen.getByText(`Alert title ${i}`)).toBeTruthy();
    }
    expect(
      screen.queryByRole("button", { name: /show all 24 alerts/i }),
    ).toBeNull();
    // Pagination math for the fetched page (limit 20) is now visible.
    expect(screen.getByText(/showing 1-20 of 24 alerts/i)).toBeTruthy();
  });

  it("total <= 3 shows no expand button — every alert renders as before", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve(
          payload({ alerts: manyAlerts(3), total: 3, unreadCount: 3 }),
        ),
    });
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() => expect(screen.getByText("Alert title 1")).toBeTruthy());

    expect(screen.getByText("Alert title 2")).toBeTruthy();
    expect(screen.getByText("Alert title 3")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /show all/i })).toBeNull();
    // Nothing else changes — the ordinary pagination bar still renders.
    expect(screen.getByText(/showing 1-3 of 3 alerts/i)).toBeTruthy();
  });

  it("0 alerts still shows the empty state and Discord card, no expand button", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve(
          payload({ alerts: [], unreadCount: 0, total: 0, page: 1, limit: 20 }),
        ),
    });
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() => expect(screen.getByText("No alerts yet")).toBeTruthy());
    expect(screen.queryByRole("button", { name: /show all/i })).toBeNull();
    expect(await screen.findByTestId("alerts-digest-toggle")).toBeTruthy();
  });

  it("mark-as-read still works on a card visible only in the collapsed view", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve(
          payload({ alerts: manyAlerts(7), total: 24, unreadCount: 24 }),
        ),
    });
    render(<AlertsPageClient variant="brand" />);
    await waitFor(() => expect(screen.getByText("Alert title 1")).toBeTruthy());

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ success: true }),
    });
    const markButtons = screen.getAllByRole("button", {
      name: /mark alert as read/i,
    });
    expect(markButtons).toHaveLength(3);
    fireEvent.click(markButtons[0]); // Alert title 1 (alert-1)

    await waitFor(() => {
      const posted = fetchMock.mock.calls.find(
        (c) => c[1]?.method === "POST" && String(c[0]).includes("/read"),
      );
      expect(posted).toBeTruthy();
      expect(String(posted![0])).toBe("/api/brand/alerts/alert-1/read");
    });
    // The now-read card's Mark Read button disappears; the other 2 stay.
    expect(
      screen.getAllByRole("button", { name: /mark alert as read/i }),
    ).toHaveLength(2);
  });

  it("shows a 3-row skeleton (not 5) while loading", () => {
    let resolveFetch: ((v: unknown) => void) | undefined;
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const { container } = render(<AlertsPageClient variant="brand" />);
    expect(screen.getByLabelText(/loading alerts/i)).toBeTruthy();
    const rows = screen.getAllByTestId("alerts-skeleton-row");
    expect(rows).toHaveLength(3);
    // ...and they are STATIC. The rows used to carry `.skeleton-shimmer`, an
    // infinite background sweep; V2.1 allows no infinite animation outside
    // RippleLoader (visual spec § Motion / § Texture), so the placeholder is a
    // plain surface. Asserting its ABSENCE keeps this guard able to fail.
    expect(container.querySelectorAll(".skeleton-shimmer")).toHaveLength(0);
    // Avoid an unresolved-promise dangling past the test.
    resolveFetch?.({ ok: true, json: () => Promise.resolve(payload()) });
  });

  it.each(["brand", "community"] as const)(
    "collapses to 3 with a Show all button on the %s variant",
    async (variant) => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve(
            payload({ alerts: manyAlerts(5), total: 12, unreadCount: 12 }),
          ),
      });
      render(<AlertsPageClient variant={variant} />);
      await waitFor(() =>
        expect(screen.getByText("Alert title 1")).toBeTruthy(),
      );
      expect(screen.getByText("Alert title 3")).toBeTruthy();
      expect(screen.queryByText("Alert title 4")).toBeNull();
      expect(
        screen.getByRole("button", { name: /show all 12 alerts/i }),
      ).toBeTruthy();
    },
  );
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

    // Scope the count to the alerts-LIST endpoint only. Once the list loads,
    // AlertsDiscordCard mounts a large sibling tree (MessagingIntegrationCard
    // x2, AlertsDigestToggle, AlertRoutingMatrix, the Discord connection
    // probe) that fires its own independent, unmocked GET fetches against
    // the SAME global fetch spy. Counting every non-POST call — as this test
    // used to — absorbs however many of those unrelated fetches happen to
    // have landed by the time each snapshot is taken, which is a race that
    // depends on scheduling order and goes wide under parallel-suite CPU
    // contention (observed locally as "expected 13 to be 3"). Filtering by
    // the alerts-list URL makes the assertion track only what this test is
    // actually about, exactly like alertsCalls() below in this same file.
    const listFetches = () =>
      fetchMock.mock.calls.filter(
        (c) => c[1]?.method !== "POST" && String(c[0]).includes("/alerts?"),
      ).length;
    const listFetchesBefore = listFetches();

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ success: true }),
    });
    fireEvent.click(screen.getByRole("button", { name: /dismiss alert/i }));

    // The optimistic removal empties the page with total still > 0 — the
    // client must refill rather than strand an empty list.
    await waitFor(() => {
      expect(listFetches()).toBe(listFetchesBefore + 1);
    });
  });
});

describe("AlertsPageClient · unmount abort (regression)", () => {
  // The list-fetch effect has no real timer of its own — the async work is
  // pure promise/microtask ordering. Fake timers + advanceTimersByTimeAsync(0)
  // (the pattern already used in AlertNotificationStrip.test.tsx) flush that
  // deterministically without any real sleep, which is the whole point: the
  // bug this guards was a REAL-timer race (a still-pending fetch resolving
  // after teardown), so the regression test must not itself depend on real
  // wall-clock scheduling.
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // The component's OTHER effect (the Discord connection probe) also calls
  // the same global fetch spy — filter it out so counts below track only the
  // alerts-list endpoint under test.
  const alertsCalls = () =>
    fetchMock.mock.calls.filter((c) => String(c[0]).includes("/alerts?"));

  it("aborts the in-flight fetch on unmount and updates no state afterward", async () => {
    let resolveFetch: ((value: unknown) => void) | undefined;
    let capturedSignal: AbortSignal | undefined;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (!String(url).includes("/alerts?")) {
        return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
      }
      capturedSignal = init?.signal ?? undefined;
      return new Promise((resolve) => {
        resolveFetch = resolve;
      });
    });

    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const { unmount } = render(<AlertsPageClient variant="brand" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(alertsCalls()).toHaveLength(1);
    expect(capturedSignal?.aborted).toBe(false);

    unmount();

    // The cleanup must abort synchronously on teardown.
    expect(capturedSignal?.aborted).toBe(true);

    // Resolve the still-pending fetch AFTER unmount — this is exactly the
    // race the fix must close: nothing downstream may touch state or issue
    // another fetch.
    await act(async () => {
      resolveFetch?.({ ok: true, json: () => Promise.resolve(payload()) });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(alertsCalls()).toHaveLength(1); // no fetch caused by unmounting

    const badWarning = consoleErrorSpy.mock.calls.find((args) =>
      args.some(
        (a) =>
          typeof a === "string" &&
          /unmounted component|not wrapped in act/i.test(a),
      ),
    );
    expect(badWarning).toBeUndefined();

    consoleErrorSpy.mockRestore();
  });

  it("swallows AbortError cleanly on a superseded request — no error UI", async () => {
    let secondSignal: AbortSignal | undefined;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (!String(url).includes("/alerts?")) {
        return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
      }
      const alertsCallIndex = alertsCalls().length; // includes this call
      if (alertsCallIndex === 2) {
        // The request the upcoming filter change will supersede: it never
        // resolves on its own, only when its own signal is aborted — the
        // same contract real `fetch`/undici honor on AbortController.abort().
        secondSignal = init?.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          secondSignal?.addEventListener("abort", () => {
            reject(
              new DOMException("The operation was aborted.", "AbortError"),
            );
          });
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(payload()),
      });
    });

    render(<AlertsPageClient variant="brand" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("Views surging week-over-week")).toBeTruthy();

    // First filter click issues the alerts call that's wired to hang until
    // aborted (the 2nd alerts call overall).
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Unread" }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(secondSignal).toBeDefined();
    expect(secondSignal?.aborted).toBe(false);

    // Second, quick filter click supersedes it — its effect cleanup aborts
    // the hung request's controller before the next one (which resolves
    // normally) starts.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Wins" }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(secondSignal?.aborted).toBe(true);
    // The aborted request must never surface as an error state.
    expect(screen.queryByText(/could not load alerts/i)).toBeNull();
    expect(screen.getByText("Views surging week-over-week")).toBeTruthy();
  });
});
