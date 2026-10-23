// @vitest-environment jsdom
/**
 * Viewer dismiss for the UGC Deal view-window warning: X is present, click
 * hides immediately, localStorage is per deal id — and the dismissal RE-ARMS
 * when the at-risk drift exposure grows materially past what was on screen
 * when the creator dismissed it.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { DealViewWindowBanner } from "@/components/campaigns/DealViewWindowBanner";
import {
  dealViewWindowBannerDismissKey,
  dealViewWindowDismissValue,
} from "@/lib/campaigns/deal-view-window-dismiss";

describe("dealViewWindowBannerDismissKey", () => {
  it("keys localStorage by deal id", () => {
    expect(dealViewWindowBannerDismissKey("deal-a")).toBe(
      "ripple:bannerDismissed:dealViewWindow:deal-a",
    );
    expect(dealViewWindowBannerDismissKey("deal-b")).not.toBe(
      dealViewWindowBannerDismissKey("deal-a"),
    );
  });
});

describe("DealViewWindowBanner dismiss", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("renders a Dismiss X when the view-window condition is true", async () => {
    render(<DealViewWindowBanner visible dealId="deal-a" atRiskViews={1000} />);
    expect(await screen.findByTestId("deal-view-window-banner")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
  });

  it("hides immediately when the X is clicked", async () => {
    render(<DealViewWindowBanner visible dealId="deal-a" atRiskViews={1000} />);
    await screen.findByTestId("deal-view-window-banner");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("deal-view-window-banner")).toBeNull();
  });

  it("stays dismissed across remount for that deal id", async () => {
    const { unmount } = render(
      <DealViewWindowBanner visible dealId="deal-a" atRiskViews={1000} />,
    );
    await screen.findByTestId("deal-view-window-banner");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    // The stored value carries the exposure that was on screen — that
    // baseline is what makes the re-arm structural instead of a timer.
    expect(
      window.localStorage.getItem(dealViewWindowBannerDismissKey("deal-a")),
    ).toBe(dealViewWindowDismissValue(1000));
    unmount();

    render(
      <>
        <DealViewWindowBanner visible dealId="deal-a" atRiskViews={1000} />
        <DealViewWindowBanner visible dealId="deal-b" atRiskViews={1000} />
      </>,
    );
    await waitFor(() => {
      expect(screen.getAllByTestId("deal-view-window-banner")).toHaveLength(1);
    });
    expect(
      window.localStorage.getItem(dealViewWindowBannerDismissKey("deal-b")),
    ).toBeNull();
  });

  it("still shows for a different deal that has not been dismissed", async () => {
    window.localStorage.setItem(
      dealViewWindowBannerDismissKey("deal-a"),
      dealViewWindowDismissValue(1000),
    );
    render(<DealViewWindowBanner visible dealId="deal-b" atRiskViews={1000} />);
    expect(await screen.findByTestId("deal-view-window-banner")).toBeTruthy();
  });

  it("does not render when the view-window condition is false", () => {
    render(
      <DealViewWindowBanner visible={false} dealId="deal-a" atRiskViews={0} />,
    );
    expect(screen.queryByTestId("deal-view-window-banner")).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });
});

describe("DealViewWindowBanner re-arm", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("stays hidden on ordinary ageing — the exposure barely moved", async () => {
    window.localStorage.setItem(
      dealViewWindowBannerDismissKey("deal-a"),
      dealViewWindowDismissValue(100_000),
    );
    render(
      <DealViewWindowBanner visible dealId="deal-a" atRiskViews={110_000} />,
    );
    await waitFor(() => {
      expect(screen.queryByTestId("deal-view-window-banner")).toBeNull();
    });
  });

  it("comes back once materially more is at risk than when dismissed", async () => {
    window.localStorage.setItem(
      dealViewWindowBannerDismissKey("deal-a"),
      dealViewWindowDismissValue(100_000),
    );
    render(
      <DealViewWindowBanner visible dealId="deal-a" atRiskViews={400_000} />,
    );
    expect(await screen.findByTestId("deal-view-window-banner")).toBeTruthy();
  });

  it("re-dismissing rebaselines, so the same exposure does not nag again", async () => {
    window.localStorage.setItem(
      dealViewWindowBannerDismissKey("deal-a"),
      dealViewWindowDismissValue(100_000),
    );
    const { unmount } = render(
      <DealViewWindowBanner visible dealId="deal-a" atRiskViews={400_000} />,
    );
    await screen.findByTestId("deal-view-window-banner");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(
      window.localStorage.getItem(dealViewWindowBannerDismissKey("deal-a")),
    ).toBe(dealViewWindowDismissValue(400_000));
    unmount();

    render(
      <DealViewWindowBanner visible dealId="deal-a" atRiskViews={400_000} />,
    );
    await waitFor(() => {
      expect(screen.queryByTestId("deal-view-window-banner")).toBeNull();
    });
  });

  it("adopts today's exposure as the baseline for a legacy '1' dismissal", async () => {
    window.localStorage.setItem(dealViewWindowBannerDismissKey("deal-a"), "1");
    render(
      <DealViewWindowBanner visible dealId="deal-a" atRiskViews={250_000} />,
    );
    await waitFor(() => {
      expect(
        window.localStorage.getItem(dealViewWindowBannerDismissKey("deal-a")),
      ).toBe(dealViewWindowDismissValue(250_000));
    });
    expect(screen.queryByTestId("deal-view-window-banner")).toBeNull();
  });
});
