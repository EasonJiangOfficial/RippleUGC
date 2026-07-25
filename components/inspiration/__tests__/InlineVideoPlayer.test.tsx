// @vitest-environment jsdom
/**
 * InlineVideoPlayer — component-level pin for two related, owner-driven
 * rules in the failed/unavailable state (see this component's module doc):
 *
 *   1. Retry is offered ONLY when it can actually recover playback — today
 *      that means ONLY `platform === "INSTAGRAM"` (transient failures:
 *      expired signed URL, RapidAPI budget hiccup — `resolvePlayableVideoUrl`
 *      genuinely re-scrapes). Every other platform is refused at the
 *      server-side platform gate (`lib/inspiration/media-proxy.ts:139`)
 *      BEFORE any scrape is attempted, so Retry there would be a guaranteed,
 *      zero-cost no-op — and must not be offered.
 *   2. The "Open on <Platform>" fallback link is offered in EITHER failure
 *      case (permanent or transient), ONLY in the failed state, and ONLY
 *      when the caller supplies `postUrl`.
 *
 * VideoPreviewSlideout.test.tsx and AddToPlannerSlideout.test.tsx cover the
 * integration wiring (real item types); this file covers the prop-level
 * gates directly, including the "caller omitted postUrl" case those
 * integration fixtures (postUrl required/always-passed there) can't express.
 */
import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { InlineVideoPlayer } from "@/components/inspiration/InlineVideoPlayer";

const BASE = {
  id: "v1",
  source: "PUBLIC_CREATOR_VIDEO" as const,
  posterUrl: null,
};

describe("InlineVideoPlayer — Retry only offered when it can actually recover", () => {
  it("still renders Retry for an INSTAGRAM failure, and clicking it re-issues the request (src changes, attempt bumps)", async () => {
    render(
      <InlineVideoPlayer
        {...BASE}
        platform="INSTAGRAM"
        postUrl="https://www.instagram.com/p/v1/"
      />,
    );
    const first = await screen.findByTestId("inline-video-player");
    const firstSrc = first.getAttribute("src");
    expect(firstSrc).toContain("attempt=0");

    fireEvent.error(first);
    await screen.findByTestId("inline-video-player-unavailable");

    const retry = screen.getByRole("button", { name: /retry/i });
    fireEvent.click(retry);

    const retried = await screen.findByTestId("inline-video-player");
    expect(retried.getAttribute("src")).toContain("attempt=1");
    expect(retried.getAttribute("src")).not.toBe(firstSrc);
  });

  it("renders NO Retry button for a TIKTOK failure — the platform gate in media-proxy.ts refuses it before any scrape, so Retry can never succeed", async () => {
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

    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
  });

  it("renders NO Retry button for a YOUTUBE failure either", async () => {
    render(
      <InlineVideoPlayer
        {...BASE}
        platform="YOUTUBE"
        postUrl="https://www.youtube.com/watch?v=1"
      />,
    );
    const video = await screen.findByTestId("inline-video-player");
    fireEvent.error(video);
    await screen.findByTestId("inline-video-player-unavailable");

    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
  });
});

describe("InlineVideoPlayer — 'Open on <Platform>' fallback link gating", () => {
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

  it("renders the fallback anchor with platform-appropriate copy in the failed state for a permanently-unsupported TIKTOK platform, alongside NO Retry button", async () => {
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

    const link = await screen.findByRole("link", { name: /open on tiktok/i });
    expect(link).toHaveAttribute("href", "https://www.tiktok.com/@creator/video/1");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
  });

  it("renders the fallback anchor with 'Open on YouTube' copy in the failed state for YOUTUBE", async () => {
    render(
      <InlineVideoPlayer
        {...BASE}
        platform="YOUTUBE"
        postUrl="https://www.youtube.com/watch?v=1"
      />,
    );
    const video = await screen.findByTestId("inline-video-player");
    fireEvent.error(video);
    await screen.findByTestId("inline-video-player-unavailable");

    const link = await screen.findByRole("link", { name: /open on youtube/i });
    expect(link).toHaveAttribute("href", "https://www.youtube.com/watch?v=1");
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
    // replacement for the existing degraded-state affordance (INSTAGRAM is
    // the recoverable platform, so Retry is expected here).
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("renders NO fallback anchor for a permanently-unsupported TIKTOK failure when postUrl is omitted, and does not crash", async () => {
    const { container } = render(<InlineVideoPlayer {...BASE} platform="TIKTOK" />);
    const video = await screen.findByTestId("inline-video-player");
    expect(() => fireEvent.error(video)).not.toThrow();
    await screen.findByTestId("inline-video-player-unavailable");

    expect(container.querySelector("a")).toBeNull();
    // No Retry either — permanently unsupported, and this is a genuine dead
    // end without postUrl, which the message copy should read honestly, not
    // as a bug.
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    expect(screen.getByText(/tiktok playback isn't available on rippleugc yet/i)).toBeInTheDocument();
  });
});

describe("InlineVideoPlayer — no link ever renders alongside a WORKING player", () => {
  it.each(["INSTAGRAM", "TIKTOK", "YOUTUBE"] as const)(
    "renders no link while the player is in the success (not-yet-failed) state for platform=%s, even with postUrl supplied",
    async (platform) => {
      render(
        <InlineVideoPlayer
          {...BASE}
          platform={platform}
          postUrl="https://example.com/post/1"
        />,
      );
      await screen.findByTestId("inline-video-player");
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
      // And no Retry button either — there's nothing to retry, it's working.
      expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    },
  );
});
