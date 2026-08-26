// @vitest-environment jsdom
/**
 * Component tests for AlertCard (§9.5): WIN → the `ok` status colour +
 * TrendingUp, WARN → the `warn` status colour + TrendingDown, metric chip text
 * per type, the Mark Read / Dismiss callbacks, and variant-aware creator links.
 *
 * The group tint used to be hardcoded Tailwind (emerald / amber). V2.1 moves it
 * onto the status tokens, so the assertions below track `--color-success` and
 * `--color-warning` — same intent (a WIN is never tinted like a WARN), new
 * source of truth.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AlertCard, alertChipText } from "@/components/alerts/AlertCard";
import type { CreatorTrendAlertDTO } from "@/lib/alerts/creator-trends/types";

function alert(
  over: Partial<CreatorTrendAlertDTO> = {},
): CreatorTrendAlertDTO & { subjectKind: "creator" } {
  return {
    id: "alert-1",
    creatorId: "creator-a",
    creatorName: "Alice",
    creatorImage: null,
    alertType: "MOMENTUM_SURGE",
    severity: "WIN",
    group: "WINS",
    title: "Views surging week-over-week",
    message: "Views jumped 240% week-over-week (100 → 340).",
    context: { recentViews: 340, priorViews: 100, deltaPct: 240 },
    readAt: null,
    dismissedAt: null,
    lastTriggeredAt: "2026-06-10T05:30:00.000Z",
    createdAt: "2026-06-10T05:30:00.000Z",
    ...over,
    // AlertCard takes an OrgTrendAlertDTO (a discriminated union); the creator
    // arm carries subjectKind: "creator". Kept after ...over so an override can
    // never drop the discriminator.
    subjectKind: "creator",
  };
}

const noop = () => {};

describe("AlertCard · styling per group", () => {
  it("renders a WIN with the ok status colour and a TrendingUp icon", () => {
    const { container } = render(
      <AlertCard alert={alert()} variant="brand" onMarkRead={noop} onDismiss={noop} />,
    );
    expect(container.querySelector("svg.lucide-trending-up")).toBeTruthy();
    expect(container.innerHTML).toContain("--color-success");
    expect(container.innerHTML).not.toContain("--color-warning");
  });

  it("renders a WARN decline with the warn status colour and a TrendingDown icon", () => {
    const { container } = render(
      <AlertCard
        alert={alert({
          alertType: "MOMENTUM_DECLINE",
          severity: "WARN",
          group: "NEEDS_ATTENTION",
          title: "Views dropped week-over-week",
          context: { recentViews: 110, priorViews: 200, deltaPct: -45 },
        })}
        variant="brand"
        onMarkRead={noop}
        onDismiss={noop}
      />,
    );
    expect(container.querySelector("svg.lucide-trending-down")).toBeTruthy();
    expect(container.innerHTML).toContain("--color-warning");
    expect(container.innerHTML).not.toContain("--color-success");
  });
});

describe("AlertCard · metric chip", () => {
  it("shows the signed views delta chip for momentum alerts", () => {
    render(
      <AlertCard alert={alert()} variant="brand" onMarkRead={noop} onDismiss={noop} />,
    );
    expect(screen.getByText("+240% views")).toBeTruthy();
  });

  it.each([
    ["GOING_DORMANT", { daysSinceLast: 31 }, "31d quiet"],
    ["BREAKOUT_POST", { multiplier: 3.33 }, "3.33x avg"],
    ["CONSISTENCY_MILESTONE", { streakDays: 7 }, "7-day streak"],
    ["ENGAGEMENT_DECLINE", { deltaPct: -67 }, "-67% engagement"],
    ["CADENCE_COLLAPSE", { priorPosts: 4, recentPosts: 1 }, "4 → 1 posts/wk"],
  ] as const)("chips %s", (type, context, expected) => {
    expect(
      alertChipText(
        alert({ alertType: type, context: context as never }),
      ),
    ).toBe(expected);
  });

  it("omits the chip when the context lacks the metric", () => {
    expect(alertChipText(alert({ context: {} }))).toBeNull();
  });
});

describe("AlertCard · actions", () => {
  it("fires onMarkRead with the alert id", () => {
    const onMarkRead = vi.fn();
    render(
      <AlertCard alert={alert()} variant="brand" onMarkRead={onMarkRead} onDismiss={noop} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /mark alert as read/i }));
    expect(onMarkRead).toHaveBeenCalledWith("alert-1");
  });

  it("hides Mark Read once the alert is read", () => {
    render(
      <AlertCard
        alert={alert({ readAt: "2026-06-10T06:00:00.000Z" })}
        variant="brand"
        onMarkRead={noop}
        onDismiss={noop}
      />,
    );
    expect(screen.queryByRole("button", { name: /mark alert as read/i })).toBeNull();
  });

  it("fires onDismiss with the alert id", () => {
    const onDismiss = vi.fn();
    render(
      <AlertCard alert={alert()} variant="brand" onMarkRead={noop} onDismiss={onDismiss} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /dismiss alert/i }));
    expect(onDismiss).toHaveBeenCalledWith("alert-1");
  });

  it("links to the brand creator page on the brand variant", () => {
    render(
      <AlertCard alert={alert()} variant="brand" onMarkRead={noop} onDismiss={noop} />,
    );
    expect(
      screen.getByRole("link", { name: /view creator/i }).getAttribute("href"),
    ).toBe("/brand/creators/creator-a");
  });

  it("deep-links to the community member page on the community variant", () => {
    // Was `/community/creators` (the bare roster) — the id was dropped while
    // the button still said "View Creator →". `app/community/creators/[id]`
    // exists, so the community lens deep-links exactly like the brand one.
    render(
      <AlertCard alert={alert()} variant="community" onMarkRead={noop} onDismiss={noop} />,
    );
    expect(
      screen.getByRole("link", { name: /view creator/i }).getAttribute("href"),
    ).toBe("/community/creators/creator-a");
  });
});

describe("AlertCard · campaign subjectKind", () => {
  function campaignAlert(over: Partial<Record<string, unknown>> = {}) {
    return {
      id: "cmp-1",
      campaignId: "campaign-a",
      campaignName: "Summer Drop",
      campaignImage: null,
      creatorId: "creator-a",
      alertType: "UNDER_DELIVERY" as const,
      severity: "WARN" as const,
      group: "NEEDS_ATTENTION" as const,
      title: "Campaign Summer Drop delivered 3 of 14 expected videos this week",
      message: "3 of 14 expected videos posted in the last 7 days.",
      context: { publishedCount: 3, expectedCount: 14, dailyVideos: 2 },
      readAt: null,
      dismissedAt: null,
      lastTriggeredAt: "2026-06-10T05:30:00.000Z",
      createdAt: "2026-06-10T05:30:00.000Z",
      ...over,
      subjectKind: "campaign" as const,
    };
  }

  it("renders the warn status colour and a TrendingDown icon (WARN)", () => {
    const { container } = render(
      <AlertCard alert={campaignAlert()} variant="brand" onMarkRead={noop} onDismiss={noop} />,
    );
    expect(container.querySelector("svg.lucide-trending-down")).toBeTruthy();
    expect(container.innerHTML).toContain("--color-warning");
  });

  it("shows the campaign name and the publishedCount/expectedCount chip", () => {
    render(
      <AlertCard alert={campaignAlert()} variant="brand" onMarkRead={noop} onDismiss={noop} />,
    );
    expect(screen.getByText("Summer Drop")).toBeTruthy();
    expect(screen.getByText("3/14 this week")).toBeTruthy();
  });

  it("links to the owning creator's page on both brand and community variants", () => {
    const { rerender } = render(
      <AlertCard alert={campaignAlert()} variant="brand" onMarkRead={noop} onDismiss={noop} />,
    );
    expect(
      screen.getByRole("link", { name: /view creator/i }).getAttribute("href"),
    ).toBe("/brand/creators/creator-a");

    rerender(
      <AlertCard alert={campaignAlert()} variant="community" onMarkRead={noop} onDismiss={noop} />,
    );
    expect(
      screen.getByRole("link", { name: /view creator/i }).getAttribute("href"),
    ).toBe("/community/creators/creator-a");
  });

  it("falls back to 'Unknown campaign' when campaignName is null", () => {
    render(
      <AlertCard
        alert={campaignAlert({ campaignName: null })}
        variant="brand"
        onMarkRead={noop}
        onDismiss={noop}
      />,
    );
    expect(screen.getByText("Unknown UGC deal")).toBeTruthy();
  });

  it("never shows the Discord ping button for a campaign alert", () => {
    render(
      <AlertCard
        alert={campaignAlert()}
        variant="brand"
        onMarkRead={noop}
        onDismiss={noop}
        discordConnected={true}
        onPing={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /ping this alert to discord/i })).toBeNull();
  });
});
