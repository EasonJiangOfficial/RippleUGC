// @vitest-environment jsdom
/**
 * Component tests for InstagramPostSettings (the IG Trial Reel card in the
 * post planner) + its exported pure helpers.
 *
 * Covers:
 *   - DEFAULT_INSTAGRAM_SETTINGS: trial OFF by default (a normal reel —
 *     pre-feature behavior), "manual" as the safe strategy default.
 *   - shouldShowInstagramSettings: the planner's section filter — the card
 *     renders ONLY for INSTAGRAM accounts (never TikTok/YouTube; the
 *     platform string is the uppercase Prisma enum, so lowercase is also
 *     rejected).
 *   - Render: toggle present + off, helper text visible, graduation radios
 *     hidden until the toggle is on.
 *   - Interaction: toggling on emits { trialReel: true } (immutably — the
 *     original settings object is never mutated); selecting a radio emits
 *     the chosen trialReelType.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  InstagramPostSettings,
  DEFAULT_INSTAGRAM_SETTINGS,
  shouldShowInstagramSettings,
  type InstagramSettings,
} from "@/components/posts/InstagramPostSettings";

function renderCard(
  settings: InstagramSettings = { ...DEFAULT_INSTAGRAM_SETTINGS },
  onChange: (next: InstagramSettings) => void = () => {},
) {
  return render(
    <InstagramPostSettings
      accountId="acc-ig-1"
      username="myigaccount"
      settings={settings}
      onChange={onChange}
    />,
  );
}

describe("DEFAULT_INSTAGRAM_SETTINGS", () => {
  it("defaults trialReel to OFF — a normal reel, identical to pre-feature behavior", () => {
    expect(DEFAULT_INSTAGRAM_SETTINGS.trialReel).toBe(false);
  });

  it("defaults the graduation strategy to manual (creator stays in control)", () => {
    expect(DEFAULT_INSTAGRAM_SETTINGS.trialReelType).toBe("manual");
  });
});

describe("shouldShowInstagramSettings — the only-for-IG filter", () => {
  it("returns true for INSTAGRAM", () => {
    expect(shouldShowInstagramSettings("INSTAGRAM")).toBe(true);
  });

  it("returns false for TIKTOK and YOUTUBE", () => {
    expect(shouldShowInstagramSettings("TIKTOK")).toBe(false);
    expect(shouldShowInstagramSettings("YOUTUBE")).toBe(false);
  });

  it("is exact-match on the uppercase Prisma enum value", () => {
    expect(shouldShowInstagramSettings("instagram")).toBe(false);
    expect(shouldShowInstagramSettings("")).toBe(false);
    expect(shouldShowInstagramSettings("INSTAGRAM_REELS")).toBe(false);
  });

  it("hides Trial Reels on boosted / phone posting", () => {
    expect(
      shouldShowInstagramSettings("INSTAGRAM", { boosted: true }),
    ).toBe(false);
    expect(
      shouldShowInstagramSettings("INSTAGRAM", { boosted: false }),
    ).toBe(true);
  });
});

describe("InstagramPostSettings — render (trial off)", () => {
  it("renders the card with the account identification header", () => {
    renderCard();
    expect(
      screen.getByTestId("instagram-settings-acc-ig-1"),
    ).toBeInTheDocument();
    expect(screen.getByText("@myigaccount")).toBeInTheDocument();
    expect(screen.getByText("Instagram Reel")).toBeInTheDocument();
  });

  it("renders the Trial reel toggle, off by default", () => {
    renderCard();
    const toggle = screen.getByTestId("instagram-trial-reel-acc-ig-1");
    expect(toggle).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("shows the non-followers helper text", () => {
    renderCard();
    expect(
      screen.getByText(
        /Shown to non-followers first. Instagram decides promotion based on performance/,
      ),
    ).toBeInTheDocument();
  });

  it("hides the graduation-strategy radios while the toggle is off", () => {
    renderCard();
    expect(
      screen.queryByTestId("instagram-trial-manual-acc-ig-1"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("instagram-trial-performance-acc-ig-1"),
    ).not.toBeInTheDocument();
    // The eligibility note only matters once trial is on.
    expect(
      screen.queryByText(/1,000\+ followers/),
    ).not.toBeInTheDocument();
  });
});

describe("InstagramPostSettings — render (trial on)", () => {
  it("reveals both graduation radios with manual selected by default", () => {
    renderCard({ trialReel: true, trialReelType: "manual" });
    const manual = screen.getByTestId("instagram-trial-manual-acc-ig-1");
    const performance = screen.getByTestId(
      "instagram-trial-performance-acc-ig-1",
    );
    expect(manual).toBeChecked();
    expect(performance).not.toBeChecked();
  });

  it("reflects a performance selection", () => {
    renderCard({ trialReel: true, trialReelType: "performance" });
    expect(
      screen.getByTestId("instagram-trial-performance-acc-ig-1"),
    ).toBeChecked();
    expect(
      screen.getByTestId("instagram-trial-manual-acc-ig-1"),
    ).not.toBeChecked();
  });

  it("shows the toggle as on", () => {
    renderCard({ trialReel: true, trialReelType: "manual" });
    expect(
      screen.getByTestId("instagram-trial-reel-acc-ig-1"),
    ).toHaveAttribute("aria-checked", "true");
  });

  it("shows the eligibility advisory (1,000+ followers, IG decides)", () => {
    renderCard({ trialReel: true, trialReelType: "manual" });
    expect(screen.getByText(/1,000\+ followers/)).toBeInTheDocument();
    expect(
      screen.getByText(/Instagram decides eligibility at publish time/),
    ).toBeInTheDocument();
  });
});

describe("InstagramPostSettings — interaction", () => {
  it("toggling on emits trialReel=true while keeping the strategy", () => {
    const onChange = vi.fn();
    renderCard({ ...DEFAULT_INSTAGRAM_SETTINGS }, onChange);

    fireEvent.click(screen.getByTestId("instagram-trial-reel-acc-ig-1"));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({
      trialReel: true,
      trialReelType: "manual",
    });
  });

  it("toggling off emits trialReel=false", () => {
    const onChange = vi.fn();
    renderCard({ trialReel: true, trialReelType: "performance" }, onChange);

    fireEvent.click(screen.getByTestId("instagram-trial-reel-acc-ig-1"));

    expect(onChange).toHaveBeenCalledWith({
      trialReel: false,
      trialReelType: "performance",
    });
  });

  it("selecting the performance radio emits trialReelType=performance", () => {
    const onChange = vi.fn();
    renderCard({ trialReel: true, trialReelType: "manual" }, onChange);

    fireEvent.click(
      screen.getByTestId("instagram-trial-performance-acc-ig-1"),
    );

    expect(onChange).toHaveBeenCalledWith({
      trialReel: true,
      trialReelType: "performance",
    });
  });

  it("selecting the manual radio emits trialReelType=manual", () => {
    const onChange = vi.fn();
    renderCard({ trialReel: true, trialReelType: "performance" }, onChange);

    fireEvent.click(screen.getByTestId("instagram-trial-manual-acc-ig-1"));

    expect(onChange).toHaveBeenCalledWith({
      trialReel: true,
      trialReelType: "manual",
    });
  });

  it("never mutates the settings object it was given (immutable update)", () => {
    const original: InstagramSettings = {
      trialReel: false,
      trialReelType: "manual",
    };
    const frozen = Object.freeze({ ...original });
    const onChange = vi.fn();
    renderCard(frozen as InstagramSettings, onChange);

    // Would throw in strict mode if the component wrote into the frozen
    // object instead of spreading a new one.
    fireEvent.click(screen.getByTestId("instagram-trial-reel-acc-ig-1"));

    expect(frozen).toEqual(original);
    expect(onChange).toHaveBeenCalledWith({
      trialReel: true,
      trialReelType: "manual",
    });
  });
});
