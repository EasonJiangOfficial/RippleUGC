// @vitest-environment jsdom
/**
 * InlineVideoPlayer — component-level pin for the INSTAGRAM-only "Open on
 * Instagram" fallback link (owner's follow-up ruling, see this component's
 * module doc): rendered ONLY in the failed/unavailable state, ONLY for
 * `platform === "INSTAGRAM"`, and ONLY when the caller supplies `postUrl`.
 * VideoPreviewSlideout.test.tsx covers the integration wiring (real
 * VideoPreviewItem, required postUrl); this file covers the prop-level gate
 * directly, including the "caller omitted postUrl" case that VideoPreviewItem
 * (postUrl required there) can no longer express.
 */
import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { InlineVideoPlayer } from "@/components/inspiration/InlineVideoPlayer";

const BASE = {
  id: "v1",
  source: "PUBLIC_CREATOR_VIDEO" as const,
  posterUrl: null,
};

describe("InlineVideoPlayer — 'Open on Instagram' fallback link gating", () => {
  it("renders the fallback anchor in the failed state when platform is INSTAGRAM and postUrl is supplied", async () => {
    render(
      <InlineVideoPlayer
        {...BASE}
        platform="INSTAGRAM"
        postUrl="https://www.instagram.com/p/v1/"
      />,
    );
    const video = await screen.findByTestId("inline-video-player");
    fireEvent.error(video);
    await screen.findByTestId("inline-video-player-unavailable");

    const link = await screen.findByRole("link", { name: /open on instagram/i });
    expect(link).toHaveAttribute("href", "https://www.instagram.com/p/v1/");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("renders NO fallback anchor in the failed state when postUrl is omitted, and does not crash", async () => {
    const { container } = render(<InlineVideoPlayer {...BASE} platform="INSTAGRAM" />);
    const video = await screen.findByTestId("inline-video-player");
    expect(() => fireEvent.error(video)).not.toThrow();
    await screen.findByTestId("inline-video-player-unavailable");

    // NOTE: deliberately NOT `queryByRole("link")` here — an `<a href={
    // undefined}>` (i.e. the anchor rendering with postUrl accidentally
    // still undefined) has no `href` attribute and so gets NO accessible
    // "link" role, which would make a role-based assertion pass even if the
    // `!!postUrl` guard were silently dropped. Assert on the element/text
    // directly instead so this test actually catches that regression.
    expect(container.querySelector("a")).toBeNull();
    expect(screen.queryByText(/open on instagram/i)).not.toBeInTheDocument();
    // Retry must still work — the fallback link is additive, not a
    // replacement for the existing degraded-state affordance.
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("renders NO fallback anchor in the failed state for a non-INSTAGRAM platform, even with postUrl supplied", async () => {
    render(
      <InlineVideoPlayer
        {...BASE}
        platform="TIKTOK"
        postUrl="https://www.tiktok.com/@creator/video/1"
      />,
    );
    const video = await screen.findByTestId("inline-video-player");
    fireEvent.error(video);
    await screen.findByTestId("inline-video-player-unavailable");

    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("renders NO fallback anchor while the player is in the success (not-yet-failed) state, even with an INSTAGRAM postUrl supplied", async () => {
    render(
      <InlineVideoPlayer
        {...BASE}
        platform="INSTAGRAM"
        postUrl="https://www.instagram.com/p/v1/"
      />,
    );
    await screen.findByTestId("inline-video-player");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
