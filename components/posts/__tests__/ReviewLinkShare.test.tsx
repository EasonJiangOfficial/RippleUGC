// @vitest-environment jsdom
/**
 * The shared brand-reviewer share affordance, on both surfaces.
 *
 * The security-relevant assertions here are the NEGATIVE ones: for an expired
 * or revoked link there must be no URL text and no copy control anywhere in
 * the output. Copying a dead link is worse than showing nothing — the brand
 * sends it on and the product looks broken to the reviewer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { PostCard } from "@/components/posts/PostCard";
import { ReviewLinkShare } from "@/components/posts/ReviewLinkShare";
import type { ReviewLinkSurface } from "@/lib/review-link/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), replace: vi.fn() }),
}));

const TOKEN = "b".repeat(32);
const URL_ACTIVE = `https://app.rippleugc.com/review/${TOKEN}`;

const ACTIVE: ReviewLinkSurface = {
  state: "ACTIVE",
  url: URL_ACTIVE,
  expiresAt: new Date(Date.now() + 6 * 86_400_000).toISOString(),
};
const EXPIRED: ReviewLinkSurface = { state: "EXPIRED", url: null, expiresAt: null };
const REVOKED: ReviewLinkSurface = { state: "REVOKED", url: null, expiresAt: null };
const NONE: ReviewLinkSurface = { state: "NONE", url: null, expiresAt: null };

describe("ReviewLinkShare — the four states", () => {
  it("ACTIVE shows the URL and a copy button", () => {
    render(<ReviewLinkShare link={ACTIVE} variant="detail" />);
    expect(screen.getByTestId("review-link-url")).toHaveTextContent(URL_ACTIVE);
    expect(screen.getByTestId("review-link-copy")).toBeTruthy();
    expect(screen.getByLabelText("Copy brand review link")).toBeTruthy();
  });

  it("EXPIRED shows no URL and NO copy control", () => {
    const { container } = render(
      <ReviewLinkShare link={EXPIRED} variant="detail" />,
    );
    expect(screen.getByText(/Review link expired/i)).toBeTruthy();
    expect(screen.queryByTestId("review-link-url")).toBeNull();
    expect(screen.queryByTestId("review-link-copy")).toBeNull();
    expect(container.textContent).not.toContain(TOKEN);
  });

  it("REVOKED shows no URL and NO copy control", () => {
    const { container } = render(
      <ReviewLinkShare link={REVOKED} variant="detail" />,
    );
    expect(screen.getByText(/Review link revoked/i)).toBeTruthy();
    expect(screen.queryByTestId("review-link-url")).toBeNull();
    expect(screen.queryByTestId("review-link-copy")).toBeNull();
    expect(container.textContent).not.toContain(TOKEN);
  });

  it("NONE offers no copy control either — there is nothing to copy yet", () => {
    render(<ReviewLinkShare link={NONE} variant="detail" />);
    expect(screen.getByText(/No review link yet/i)).toBeTruthy();
    expect(screen.queryByTestId("review-link-copy")).toBeNull();
  });

  it("renders NOTHING when the post is ineligible (link === null)", () => {
    const { container } = render(<ReviewLinkShare link={null} />);
    expect(container.firstChild).toBeNull();
  });

  it("never puts the token in a title attribute", () => {
    // A bearer credential must not ride along in an attribute other tooling
    // (tooltips, screenshots, DOM serializers) picks up.
    const { container } = render(<ReviewLinkShare link={ACTIVE} variant="detail" />);
    for (const el of Array.from(container.querySelectorAll("[title]"))) {
      expect(el.getAttribute("title")).not.toContain(TOKEN);
    }
  });
});

describe("ReviewLinkShare — copying", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("writes the URL to the clipboard and confirms with 'Copied'", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    render(<ReviewLinkShare link={ACTIVE} variant="detail" />);
    fireEvent.click(screen.getByTestId("review-link-copy"));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(URL_ACTIVE));
    await waitFor(() => expect(screen.getByText("Copied")).toBeTruthy());
  });

  it("does NOT crash when the Clipboard API is absent (non-secure context)", async () => {
    // http:// on a LAN IP leaves navigator.clipboard undefined — reaching
    // straight for .writeText there is a TypeError, not a rejected promise.
    vi.stubGlobal("navigator", {});
    const exec = vi.fn().mockReturnValue(true);
    // jsdom does not implement execCommand at all.
    (document as unknown as { execCommand: unknown }).execCommand = exec;

    render(<ReviewLinkShare link={ACTIVE} variant="detail" />);
    expect(() =>
      fireEvent.click(screen.getByTestId("review-link-copy")),
    ).not.toThrow();

    await waitFor(() => expect(exec).toHaveBeenCalledWith("copy"));
    await waitFor(() => expect(screen.getByText("Copied")).toBeTruthy());
  });

  it("reports failure instead of a false 'Copied' when every path fails", async () => {
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    (document as unknown as { execCommand: unknown }).execCommand = vi
      .fn()
      .mockReturnValue(false);

    render(<ReviewLinkShare link={ACTIVE} variant="detail" />);
    fireEvent.click(screen.getByTestId("review-link-copy"));

    await waitFor(() =>
      expect(screen.getByText(/Couldn't copy automatically/i)).toBeTruthy(),
    );
    expect(screen.queryByText("Copied")).toBeNull();
  });
});

describe("PostCard integration", () => {
  const base = {
    id: "post_1",
    description: "A caption",
    status: "SCHEDULED",
    video: { id: "v1", filename: "clip.mp4" },
    targets: [],
  };

  it("renders the share row when the server supplied an ACTIVE link", () => {
    render(<PostCard {...base} reviewLink={ACTIVE} />);
    expect(screen.getByTestId("review-link-url")).toHaveTextContent(URL_ACTIVE);
    expect(screen.getByTestId("review-link-copy")).toBeTruthy();
  });

  it("renders NO share row at all when the post is ineligible", () => {
    render(<PostCard {...base} reviewLink={null} />);
    expect(screen.queryByTestId("review-link-share")).toBeNull();
  });

  it("renders no share row when the prop is absent (older payloads)", () => {
    render(<PostCard {...base} />);
    expect(screen.queryByTestId("review-link-share")).toBeNull();
  });

  it("shows an expired link as expired, with nothing copyable", () => {
    const { container } = render(<PostCard {...base} reviewLink={EXPIRED} />);
    expect(screen.getByText(/Review link expired/i)).toBeTruthy();
    expect(screen.queryByTestId("review-link-copy")).toBeNull();
    expect(container.textContent).not.toContain(TOKEN);
  });

  it("a card for a post with no video shows no link row", () => {
    // The server returns null for a videoless post (the gate refuses a null
    // videoId), so the card simply has nothing to render.
    render(<PostCard {...base} video={null} reviewLink={null} />);
    expect(screen.queryByTestId("review-link-share")).toBeNull();
  });

  it("copying from a card does not navigate to the post detail page", async () => {
    // The whole card is a click target that routes to /posts/[id]. A copy
    // that bubbles would yank the user off the page mid-action.
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const cardClick = vi.fn();

    render(
      <div onClick={cardClick}>
        <PostCard {...base} reviewLink={ACTIVE} />
      </div>,
    );
    fireEvent.click(screen.getByTestId("review-link-copy"));

    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(cardClick).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
