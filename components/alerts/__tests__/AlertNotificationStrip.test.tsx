// @vitest-environment jsdom
/**
 * Component tests for AlertNotificationStrip (§9.5): hidden at unreadCount 0,
 * shows the top 3 (WARN first) + the variant-correct "View All" href, and the
 * badge caps at "99+".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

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

function dto(over: Partial<CreatorTrendAlertDTO>): CreatorTrendAlertDTO {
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

  it("caps the badge at 99+", async () => {
    stubUnread(120, [dto({})]);
    render(<AlertNotificationStrip variant="brand" />);
    await waitFor(() => expect(screen.getByText("99+")).toBeTruthy());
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
