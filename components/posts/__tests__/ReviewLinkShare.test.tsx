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

/**
 * THE OWNER SPECIFIED THIS UI PRECISELY. These pin the three parts of it that
 * are easy to get subtly, silently wrong.
 */
describe("ReviewLinkShare — the owner's slide-out spec", () => {
  it("the URL is a real link the creator can click, opening in a NEW tab", () => {
    // "The link should appear in the slide-out so a creator can just click on
    // it and view it themself." New tab so opening the preview does not
    // destroy the slide-out they are working in.
    render(<ReviewLinkShare link={ACTIVE} variant="detail" />);
    const anchor = screen.getByTestId("review-link-url");
    expect(anchor.tagName).toBe("A");
    expect(anchor.getAttribute("href")).toBe(URL_ACTIVE);
    expect(anchor.getAttribute("target")).toBe("_blank");
    // `noopener` is not optional on a target=_blank link: without it the opened
    // page gets a handle on this window via `window.opener`.
    expect(anchor.getAttribute("rel")).toContain("noopener");
  });

  it("COPIES THE FULL URL even though the display is truncated", async () => {
    // THE classic silent bug in this pattern: truncate the string in JS for
    // display and then copy the truncated value, handing the brand a broken
    // half-link that looks fine on screen. Truncation here is CSS-only, so the
    // href and the clipboard both carry the complete URL — asserted against
    // the exact full string, not a prefix.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    render(<ReviewLinkShare link={ACTIVE} variant="detail" />);
    fireEvent.click(screen.getByTestId("review-link-copy"));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0][0] as string;
    expect(copied).toBe(URL_ACTIVE);
    expect(copied).toContain(TOKEN);
    expect(copied.endsWith("…")).toBe(false);
    expect(copied.endsWith("...")).toBe(false);
    // The DOM text and the copied value must be the SAME string — if a future
    // change starts shortening the rendered text in JS, this catches it.
    expect(screen.getByTestId("review-link-url").textContent).toBe(copied);
  });

  /**
   * Force the HOVER-REVEAL branch on.
   *
   * jsdom ships no `matchMedia`, so without this the component always takes its
   * fail-visible path and every assertion about the reveal silently passes
   * against ANY implementation — including a hover-only one that is unreachable
   * by keyboard. Stubbing the query is what makes these tests able to fail.
   */
  function withHoverCapablePointer() {
    const matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: matchMedia,
    });
    return matchMedia;
  }

  it("hides the copy button until hover ONLY on a hover-capable wide viewport", async () => {
    withHoverCapablePointer();
    render(<ReviewLinkShare link={ACTIVE} variant="detail" />);
    const btn = screen.getByTestId("review-link-copy");
    await waitFor(() => expect(btn.className).toContain("opacity-0"));

    // THE ACCESSIBILITY CONTRACT. A control revealed only by `:hover` does not
    // exist for a keyboard user — they can tab to it but never see it. Every
    // reveal must therefore come with BOTH escape hatches: focus landing
    // anywhere in the field, and focus landing on the button itself.
    expect(btn.className).toContain("group-hover:opacity-100");
    expect(btn.className).toContain("group-focus-within:opacity-100");
    expect(btn.className).toContain("focus-visible:opacity-100");
  });

  it("shows the copy button PERMANENTLY on touch / narrow viewports", async () => {
    // `matches: false` = a coarse pointer or a sub-640px viewport. Getting this
    // wrong means the copy button does not exist at all on a phone, which is
    // silent: no error, no missing element, just a control nobody can find.
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    render(<ReviewLinkShare link={ACTIVE} variant="detail" />);
    const btn = screen.getByTestId("review-link-copy");
    await waitFor(() => expect(btn.className).not.toContain("opacity-0"));
  });

  it("keeps the copy button in the tab order and named, whatever the reveal mode", () => {
    // A hover-revealed control that is removed from the DOM, or given
    // `pointer-events: none`, does not exist for keyboard or touch users. The
    // reveal is a PAINT state only, so the button is always present, always
    // focusable, and always has an accessible name.
    render(<ReviewLinkShare link={ACTIVE} variant="detail" />);
    const btn = screen.getByTestId("review-link-copy");
    expect(btn.getAttribute("aria-label")).toBe("Copy brand review link");
    expect(btn.hasAttribute("disabled")).toBe(false);
    expect(btn.getAttribute("tabindex")).not.toBe("-1");
    expect(btn.className).not.toContain("pointer-events-none");
    expect(btn.className).not.toContain("hidden");
  });

  it("the field reveals the copy button on focus-within, not only on hover", () => {
    const { container } = render(
      <ReviewLinkShare link={ACTIVE} variant="detail" />,
    );
    const field = screen.getByTestId("review-link-field");
    // `group` is what lets the button react to focus landing on the LINK
    // beside it — tabbing to the URL reveals the control that copies it.
    expect(field.className).toContain("group");
    expect(container.querySelector('[data-testid="review-link-copy"]')).toBeTruthy();
  });
});
