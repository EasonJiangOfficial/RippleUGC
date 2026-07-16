// @vitest-environment jsdom
/**
 * Component tests for AlertNotificationStrip (§9.5): hidden at unreadCount 0,
 * shows the top 3 (WARN first) + the variant-correct "View All" href, and the
 * badge caps at "99+".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, ...rest } =
            props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

import {
  AlertNotificationStrip,
  orderStripAlerts,
} from "@/components/alerts/AlertNotificationStrip";
import type { CreatorTrendAlertDTO } from "@/lib/alerts/creator-trends/types";

function dto(
  over: Partial<CreatorTrendAlertDTO>,
): CreatorTrendAlertDTO & { subjectKind: "creator" } {
  return {
    id: "a",
    creatorId: "c",
    creatorName: "Alice",
    creatorImage: null,
    alertType: "MOMENTUM_SURGE",
    severity: "WIN",
    group: "WINS",
    title: "Views surging week-over-week",
    message: "…",
    context: null,
    readAt: null,
    dismissedAt: null,
    lastTriggeredAt: "2026-06-10T05:30:00.000Z",
    createdAt: "2026-06-10T05:30:00.000Z",
    ...over,
    // orderStripAlerts takes OrgTrendAlertDTO[]; the creator arm is discriminated
    // by subjectKind. Kept after ...over so an override can't drop it.
    subjectKind: "creator",
  };
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

function stubUnread(unreadCount: number, alerts: CreatorTrendAlertDTO[]) {
  fetchMock.mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ alerts, unreadCount, total: unreadCount }),
  });
}

/**
 * Routes the shared fetchMock by URL so the unread-alerts fetch and the
 * showDashboardAlerts settings fetch can be stubbed independently.
 * `showDashboardAlerts: undefined` omits the field from the settings
 * response (mirrors a plain GET /api/brand/settings response before this
 * feature — the hook must default that to visible).
 */
function stubUnreadAndVisibility(
  unreadCount: number,
  alerts: CreatorTrendAlertDTO[],
  showDashboardAlerts: boolean | undefined,
) {
  fetchMock.mockImplementation((url: unknown) => {
    if (String(url).includes("/settings")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve(
            showDashboardAlerts === undefined ? {} : { showDashboardAlerts },
          ),
      });
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ alerts, unreadCount, total: unreadCount }),
    });
  });
}

/** Flush pending microtask chains (fetch().then().then()...) into React state. */
async function flushMicrotasks() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("AlertNotificationStrip", () => {
  it("renders nothing when there are no unread alerts", async () => {
    stubUnread(0, []);
    const { container } = render(<AlertNotificationStrip variant="brand" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });

  it("renders nothing when the fetch fails (silent failure)", async () => {
    fetchMock.mockRejectedValue(new Error("boom"));
    const { container } = render(<AlertNotificationStrip variant="brand" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });

  it("shows the unread badge, top alerts, and the brand View All href", async () => {
    stubUnread(5, [
      dto({ id: "w", severity: "WIN", title: "Breakout post detected" }),
      dto({
        id: "warn",
        severity: "WARN",
        group: "NEEDS_ATTENTION",
        creatorName: "Bob",
        title: "Going dormant",
      }),
    ]);
    render(<AlertNotificationStrip variant="brand" />);
    await waitFor(() => expect(screen.getByText("5")).toBeTruthy());

    expect(
      screen.getByRole("link", { name: /view all/i }).getAttribute("href"),
    ).toBe("/brand/alerts");
    // WARN sorts above WIN in the strip list.
    const items = screen.getAllByRole("listitem");
    expect(items[0].textContent).toContain("Going dormant");
    expect(items[1].textContent).toContain("Breakout post detected");
  });

  it("uses the community View All href on the community variant", async () => {
    stubUnread(1, [dto({})]);
    render(<AlertNotificationStrip variant="community" />);
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /view all/i })).toBeTruthy(),
    );
    expect(
      screen.getByRole("link", { name: /view all/i }).getAttribute("href"),
    ).toBe("/community/alerts");
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      "/api/community/alerts?",
    );
  });

  it("shows the campaign name for a campaign-subjectKind alert", async () => {
    stubUnread(1, [
      {
        id: "cmp-1",
        campaignId: "campaign-a",
        campaignName: "Summer Drop",
        campaignImage: null,
        creatorId: "creator-a",
        alertType: "UNDER_DELIVERY",
        severity: "WARN",
        group: "NEEDS_ATTENTION",
        title: "Campaign Summer Drop delivered 3 of 14 expected videos this week",
        message: "Behind pace",
        context: { publishedCount: 3, expectedCount: 14, dailyVideos: 2 },
        readAt: null,
        dismissedAt: null,
        lastTriggeredAt: "2026-06-10T05:30:00.000Z",
        createdAt: "2026-06-10T05:30:00.000Z",
        subjectKind: "campaign",
      } as never,
    ]);
    render(<AlertNotificationStrip variant="brand" />);
    await waitFor(() => expect(screen.getByText("1")).toBeTruthy());
    expect(screen.getByText("Summer Drop")).toBeTruthy();
  });

  it("caps the badge at 99+", async () => {
    stubUnread(120, [dto({})]);
    render(<AlertNotificationStrip variant="brand" />);
    await waitFor(() => expect(screen.getByText("99+")).toBeTruthy());
  });

  it("fetches a 20-row triage window so older WARNs outrank newer WINs", async () => {
    // 4 newest unread are WINs; the WARN is older. With a limit=3 fetch the
    // WARN would never reach orderStripAlerts — the wider window must.
    stubUnread(5, [
      dto({ id: "w1", severity: "WIN", lastTriggeredAt: "2026-06-10T09:00:00.000Z", title: "Win one" }),
      dto({ id: "w2", severity: "WIN", lastTriggeredAt: "2026-06-10T08:00:00.000Z", title: "Win two" }),
      dto({ id: "w3", severity: "WIN", lastTriggeredAt: "2026-06-10T07:00:00.000Z", title: "Win three" }),
      dto({ id: "w4", severity: "WIN", lastTriggeredAt: "2026-06-10T06:00:00.000Z", title: "Win four" }),
      dto({
        id: "warn",
        severity: "WARN",
        group: "NEEDS_ATTENTION",
        lastTriggeredAt: "2026-06-09T05:00:00.000Z",
        title: "Going dormant",
      }),
    ]);
    render(<AlertNotificationStrip variant="brand" />);
    await waitFor(() => expect(screen.getByText("5")).toBeTruthy());

    expect(String(fetchMock.mock.calls[0][0])).toContain("limit=20");
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain("Going dormant");
  });

  it("clears a previously-shown badge when a later poll fails", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({ alerts: [dto({})], unreadCount: 2, total: 2 }),
      });
      fetchMock.mockResolvedValue({ ok: false, json: () => Promise.resolve({}) });
      const { container } = render(<AlertNotificationStrip variant="brand" />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText("2")).toBeTruthy();

      // Next 5-minute poll returns non-OK — the stale badge must clear.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      });
      expect(container.innerHTML).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  describe("showDashboardAlerts visibility gate", () => {
    it("renders when the pref is explicitly true and there are unread alerts", async () => {
      stubUnreadAndVisibility(5, [dto({ title: "Breakout post detected" })], true);
      render(<AlertNotificationStrip variant="brand" />);
      await waitFor(() => expect(screen.getByText("5")).toBeTruthy());
    });

    it("renders when the pref is OMITTED from the settings response (default visible)", async () => {
      stubUnreadAndVisibility(5, [dto({ title: "Breakout post detected" })], undefined);
      render(<AlertNotificationStrip variant="brand" />);
      await waitFor(() => expect(screen.getByText("5")).toBeTruthy());
    });

    it("does NOT render when the pref is false, even with unread alerts present", async () => {
      stubUnreadAndVisibility(5, [dto({ title: "Breakout post detected" })], false);
      const { container } = render(<AlertNotificationStrip variant="brand" />);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      await flushMicrotasks();
      expect(container.innerHTML).toBe("");
      expect(screen.queryByText("5")).toBeNull();
    });

    it("does not flash the strip on before the visibility setting resolves (no flash)", async () => {
      let resolveSettings: (value: unknown) => void = () => {};
      const settingsPromise = new Promise((resolve) => {
        resolveSettings = resolve;
      });
      fetchMock.mockImplementation((url: unknown) => {
        if (String(url).includes("/settings")) {
          return settingsPromise;
        }
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              alerts: [dto({ title: "Breakout post detected" })],
              unreadCount: 3,
              total: 3,
            }),
        });
      });

      const { container } = render(<AlertNotificationStrip variant="brand" />);
      // Give the unread-alerts fetch time to resolve into state while the
      // settings fetch is deliberately left pending.
      await flushMicrotasks();
      expect(container.innerHTML).toBe("");

      // Now resolve the visibility fetch — the strip should appear.
      await act(async () => {
        resolveSettings({
          ok: true,
          json: () => Promise.resolve({ showDashboardAlerts: true }),
        });
        await new Promise((r) => setTimeout(r, 0));
      });
      await waitFor(() => expect(screen.getByText("3")).toBeTruthy());
    });

    it("stays hidden once the visibility fetch resolves false, even after alerts resolve (no flash-then-hide)", async () => {
      let resolveSettings: (value: unknown) => void = () => {};
      const settingsPromise = new Promise((resolve) => {
        resolveSettings = resolve;
      });
      fetchMock.mockImplementation((url: unknown) => {
        if (String(url).includes("/settings")) {
          return settingsPromise;
        }
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              alerts: [dto({ title: "Breakout post detected" })],
              unreadCount: 3,
              total: 3,
            }),
        });
      });

      const { container } = render(<AlertNotificationStrip variant="brand" />);
      await flushMicrotasks();
      expect(container.innerHTML).toBe("");

      await act(async () => {
        resolveSettings({
          ok: true,
          json: () => Promise.resolve({ showDashboardAlerts: false }),
        });
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(container.innerHTML).toBe("");
      expect(screen.queryByText("3")).toBeNull();
    });
  });

  describe("alertsEnabled master toggle (Settings → Features) supersedes showDashboardAlerts", () => {
    /** Independently stubs BOTH the per-widget showDashboardAlerts pref AND
     * the org-wide alertsEnabled master toggle in the settings response. */
    function stubUnreadAndFlags(
      unreadCount: number,
      alerts: CreatorTrendAlertDTO[],
      showDashboardAlerts: boolean | undefined,
      alertsEnabled: boolean | undefined,
    ) {
      fetchMock.mockImplementation((url: unknown) => {
        if (String(url).includes("/settings")) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                ...(showDashboardAlerts === undefined ? {} : { showDashboardAlerts }),
                ...(alertsEnabled === undefined ? {} : { alertsEnabled }),
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ alerts, unreadCount, total: unreadCount }),
        });
      });
    }

    it("hides the strip when alertsEnabled:false, EVEN THOUGH showDashboardAlerts:true (master toggle wins)", async () => {
      stubUnreadAndFlags(
        5,
        [dto({ title: "Breakout post detected" })],
        /* showDashboardAlerts */ true,
        /* alertsEnabled */ false,
      );
      const { container } = render(<AlertNotificationStrip variant="brand" />);
      await flushMicrotasks();
      expect(container.innerHTML).toBe("");
      expect(screen.queryByText("5")).toBeNull();
    });

    it("still shows the strip when alertsEnabled is OMITTED (fails open to the pre-existing showDashboardAlerts-only contract)", async () => {
      stubUnreadAndFlags(
        5,
        [dto({ title: "Breakout post detected" })],
        /* showDashboardAlerts */ true,
        /* alertsEnabled */ undefined,
      );
      render(<AlertNotificationStrip variant="brand" />);
      await waitFor(() => expect(screen.getByText("5")).toBeTruthy());
    });

    it("shows the strip when BOTH showDashboardAlerts and alertsEnabled are true", async () => {
      stubUnreadAndFlags(4, [dto({ title: "Breakout post detected" })], true, true);
      render(<AlertNotificationStrip variant="brand" />);
      await waitFor(() => expect(screen.getByText("4")).toBeTruthy());
    });

    it("MUTATION-SMOKE: alertsEnabled:false + showDashboardAlerts:false (both off) also hides — not a false-negative from a single-flag check", async () => {
      stubUnreadAndFlags(5, [dto({ title: "Breakout post detected" })], false, false);
      const { container } = render(<AlertNotificationStrip variant="brand" />);
      await flushMicrotasks();
      expect(container.innerHTML).toBe("");
    });
  });
});

describe("orderStripAlerts", () => {
  it("sorts WARN before INFO before WIN, then by recency", () => {
    const ordered = orderStripAlerts([
      dto({ id: "win", severity: "WIN", lastTriggeredAt: "2026-06-10T05:00:00.000Z" }),
      dto({ id: "info", severity: "INFO", lastTriggeredAt: "2026-06-10T05:00:00.000Z" }),
      dto({ id: "warn-old", severity: "WARN", lastTriggeredAt: "2026-06-09T05:00:00.000Z" }),
      dto({ id: "warn-new", severity: "WARN", lastTriggeredAt: "2026-06-10T05:00:00.000Z" }),
    ]);
    expect(ordered.map((a) => a.id)).toEqual([
      "warn-new",
      "warn-old",
      "info",
      "win",
    ]);
  });
});
