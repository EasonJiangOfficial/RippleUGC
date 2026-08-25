// @vitest-environment jsdom
/**
 * Viewer dismiss for the UGC Deal view-window warning: X is present, click
 * hides immediately, localStorage is per deal id.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { DealViewWindowBanner } from "@/components/campaigns/DealViewWindowBanner";
import { dealViewWindowBannerDismissKey } from "@/lib/campaigns/deal-view-window-dismiss";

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
    render(<DealViewWindowBanner visible dealId="deal-a" />);
    expect(await screen.findByTestId("deal-view-window-banner")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
  });

  it("hides immediately when the X is clicked", async () => {
    render(<DealViewWindowBanner visible dealId="deal-a" />);
    await screen.findByTestId("deal-view-window-banner");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("deal-view-window-banner")).toBeNull();
  });

  it("stays dismissed across remount for that deal id", async () => {
    const { unmount } = render(
      <DealViewWindowBanner visible dealId="deal-a" />,
    );
    await screen.findByTestId("deal-view-window-banner");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(
      window.localStorage.getItem(dealViewWindowBannerDismissKey("deal-a")),
    ).toBe("1");
    unmount();

    render(
      <>
        <DealViewWindowBanner visible dealId="deal-a" />
        <DealViewWindowBanner visible dealId="deal-b" />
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
      "1",
    );
    render(<DealViewWindowBanner visible dealId="deal-b" />);
    expect(await screen.findByTestId("deal-view-window-banner")).toBeTruthy();
  });

  it("does not render when the view-window condition is false", () => {
    render(<DealViewWindowBanner visible={false} dealId="deal-a" />);
    expect(screen.queryByTestId("deal-view-window-banner")).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });
});
