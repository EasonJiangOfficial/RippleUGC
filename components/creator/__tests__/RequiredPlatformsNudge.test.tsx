// @vitest-environment jsdom
/**
 * RequiredPlatformsNudge — persistent creator-side nudge (owner request
 * 2026-07-22) for a campaign's brand-required platforms the creator hasn't
 * connected yet. VISIBILITY-ONLY: no button that blocks anything, no dismiss
 * that would hide a still-missing requirement.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { RequiredPlatformsNudge } from "@/components/creator/RequiredPlatformsNudge";

describe("RequiredPlatformsNudge", () => {
  it("renders nothing when the campaign has no required platforms", () => {
    const { container } = render(
      <RequiredPlatformsNudge requiredPlatforms={[]} connectedPlatforms={[]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when every required platform is connected", () => {
    const { container } = render(
      <RequiredPlatformsNudge
        requiredPlatforms={["INSTAGRAM"]}
        connectedPlatforms={["INSTAGRAM", "TIKTOK"]}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("nudges about missing required platforms, Facebook labeled 'Facebook Reels'", () => {
    render(
      <RequiredPlatformsNudge
        requiredPlatforms={["INSTAGRAM", "FACEBOOK"]}
        connectedPlatforms={["INSTAGRAM"]}
      />,
    );
    const nudge = screen.getByTestId("required-platforms-nudge");
    expect(nudge).toHaveTextContent("Facebook Reels");
    expect(nudge).not.toHaveTextContent("Instagram"); // already connected, not listed as missing
  });

  it("is case-insensitive against the connected list", () => {
    const { container } = render(
      <RequiredPlatformsNudge
        requiredPlatforms={["YOUTUBE"]}
        connectedPlatforms={["youtube"]}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
