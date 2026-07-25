// @vitest-environment jsdom
/**
 * InspirationThumb — the three tile states must be VISUALLY DISTINCT.
 *
 * Before this component existed, PopularCreatorCard and TrendingFormatCard
 * collapsed "still loading", "heal failed" and "row has no thumbnail" into one
 * identical dark box with a <Play/> glyph. A slow tile and a dead tile were
 * pixel-identical, which is exactly why the owner reported "empty tiles" and
 * "they take a while to load in" as if they were two separate problems.
 */
import { describe, it, expect, vi } from "vitest";
import { render, fireEvent, screen } from "@testing-library/react";
import { InspirationThumb } from "@/components/inspiration/InspirationThumb";

/** jsdom never really decodes images, so fake the decoded size onLoad reads. */
function fireLoad(img: HTMLImageElement, naturalWidth: number, naturalHeight: number) {
  Object.defineProperty(img, "naturalWidth", { value: naturalWidth, configurable: true });
  Object.defineProperty(img, "naturalHeight", { value: naturalHeight, configurable: true });
  fireEvent.load(img);
}

/**
 * Simulates a browser that finished loading (or failed) an image BEFORE React
 * ever attached a listener — a cached image or a fast CDN response, both of
 * which are ordinary on a grid with 2+ concurrent thumbnail requests. jsdom
 * has no real network stack, so `<img>.complete` stays `false` forever unless
 * something says otherwise; this spies on the prototype getters so ANY <img>
 * created while `run()` executes reports the browser's "already finished"
 * state synchronously, with no `load`/`error` event ever dispatched. That is
 * exactly the shape `onLoad` cannot observe, which is the bug under test.
 */
function withAlreadyCompleteImage(
  naturalWidth: number,
  naturalHeight: number,
  run: () => void,
) {
  const completeSpy = vi
    .spyOn(window.HTMLImageElement.prototype, "complete", "get")
    .mockReturnValue(true);
  const widthSpy = vi
    .spyOn(window.HTMLImageElement.prototype, "naturalWidth", "get")
    .mockReturnValue(naturalWidth);
  const heightSpy = vi
    .spyOn(window.HTMLImageElement.prototype, "naturalHeight", "get")
    .mockReturnValue(naturalHeight);
  try {
    run();
  } finally {
    completeSpy.mockRestore();
    widthSpy.mockRestore();
    heightSpy.mockRestore();
  }
}

describe("InspirationThumb — three distinct states", () => {
  it("LOADING: shows the shimmer skeleton and no 'unavailable' plate", () => {
    render(
      <InspirationThumb src="/api/thumbnail?id=1&type=TREND_VIDEO" alt="" />,
    );
    const shimmer = screen.getByTestId("thumb-loading");
    // The app's existing sweep, plus a pulsing skeleton fill — the sweep alone
    // rides on --glass-highlight (4% white in dark) and was invisible at tile
    // size, which is what made "loading" look identical to "empty".
    expect(shimmer.className).toContain("skeleton-shimmer");
    expect(shimmer.className).toContain("animate-pulse");
    expect(screen.queryByTestId("thumb-unavailable")).toBeNull();
    expect(screen.queryByText(/Preview unavailable/i)).toBeNull();
    // The <img> is mounted underneath so lazy-loading still applies…
    const img = screen.getByTestId("thumb-image") as HTMLImageElement;
    expect(img.getAttribute("loading")).toBe("lazy");
    // …but is not yet painted over the shimmer.
    expect(img.className).toContain("opacity-0");
  });

  it("LOADED: drops the shimmer, shows the image, no 'unavailable' plate", () => {
    render(
      <InspirationThumb src="https://media.rippleugc.com/a.jpg" alt="" />,
    );
    const img = screen.getByTestId("thumb-image") as HTMLImageElement;
    fireLoad(img, 640, 1136);

    expect(screen.queryByTestId("thumb-loading")).toBeNull();
    expect(screen.queryByTestId("thumb-unavailable")).toBeNull();
    expect(screen.getByTestId("thumb-image").className).not.toContain("opacity-0");
  });

  it("UNAVAILABLE: a terminal 1x1 pixel response swaps to the explicit plate", () => {
    render(
      <InspirationThumb src="/api/thumbnail?id=1&type=TREND_VIDEO" alt="" />,
    );
    // /api/thumbnail answers total failure with HTTP 200 + a transparent 1x1
    // GIF, so onError never fires — the size check is the only signal.
    fireLoad(screen.getByTestId("thumb-image") as HTMLImageElement, 1, 1);

    expect(screen.getByTestId("thumb-unavailable")).toBeTruthy();
    expect(screen.getByText(/Preview unavailable/i)).toBeTruthy();
    expect(screen.queryByTestId("thumb-loading")).toBeNull();
    expect(screen.queryByTestId("thumb-image")).toBeNull();
  });

  it("UNAVAILABLE: a hard network error also swaps to the plate", () => {
    render(<InspirationThumb src="https://media.rippleugc.com/gone.jpg" alt="" />);
    fireEvent.error(screen.getByTestId("thumb-image"));
    expect(screen.getByTestId("thumb-unavailable")).toBeTruthy();
    expect(screen.queryByTestId("thumb-loading")).toBeNull();
  });

  it("UNAVAILABLE: a null src is terminal immediately — never flashes a shimmer", () => {
    render(<InspirationThumb src={null} alt="" />);
    expect(screen.getByTestId("thumb-unavailable")).toBeTruthy();
    expect(screen.queryByTestId("thumb-loading")).toBeNull();
    expect(screen.queryByTestId("thumb-image")).toBeNull();
  });

  it("the three states never render the same markup as one another", () => {
    const src = "/api/thumbnail?id=1&type=TREND_VIDEO";
    /** Which of the three state markers is present, plus the raw markup. */
    function snapshot(settle?: (img: HTMLImageElement) => void) {
      const view = render(<InspirationThumb src={src} alt="" />);
      settle?.(view.getByTestId("thumb-image") as HTMLImageElement);
      const marker = {
        loading: !!view.queryByTestId("thumb-loading"),
        image: !!view.queryByTestId("thumb-image"),
        unavailable: !!view.queryByTestId("thumb-unavailable"),
      };
      const html = view.container.innerHTML;
      view.unmount();
      return { marker, html };
    }

    const loading = snapshot();
    const loaded = snapshot((img) => fireLoad(img, 640, 1136));
    const dead = snapshot((img) => fireLoad(img, 1, 1));

    // Each state owns a DIFFERENT marker — this is the regression that made a
    // slow tile and a dead tile indistinguishable.
    expect(loading.marker).toEqual({ loading: true, image: true, unavailable: false });
    expect(loaded.marker).toEqual({ loading: false, image: true, unavailable: false });
    expect(dead.marker).toEqual({ loading: false, image: false, unavailable: true });

    expect(loading.html).not.toBe(loaded.html);
    expect(loading.html).not.toBe(dead.html);
    expect(loaded.html).not.toBe(dead.html);
  });

  it("the unavailable copy blames the PREVIEW, never the video", () => {
    render(<InspirationThumb src={null} alt="" />);
    const text = screen.getByTestId("thumb-unavailable").textContent ?? "";

    // The tile stays clickable and still plays — InlineVideoPlayer resolves its
    // media independently of the thumbnail. Copy must not claim otherwise.
    expect(text).toMatch(/preview/i);
    expect(text).not.toMatch(/video (is )?(unavailable|deleted|removed|gone|broken)/i);
    expect(text).not.toMatch(/no longer available/i);
    expect(text).not.toMatch(/can'?t play/i);
    expect(text).not.toMatch(/failed/i);
  });
});

describe("InspirationThumb — the onLoad race (cached/fast images that finish before React listens)", () => {
  it("LOADED: promotes to loaded when the image is ALREADY complete at mount, with no load event ever firing", () => {
    withAlreadyCompleteImage(640, 1136, () => {
      render(
        <InspirationThumb src="https://media.rippleugc.com/cached.jpg" alt="" />,
      );
    });

    // No fireEvent.load happened above — if this passes only because of the
    // onLoad handler, that's a vacuous test. It must pass via the mount-time
    // completeness check alone.
    expect(screen.queryByTestId("thumb-loading")).toBeNull();
    expect(screen.queryByTestId("thumb-unavailable")).toBeNull();
    const img = screen.getByTestId("thumb-image") as HTMLImageElement;
    expect(img.className).not.toContain("opacity-0");
  });

  it("UNAVAILABLE: a cached image that is complete but genuinely failed (naturalWidth 0) does NOT get promoted to loaded", () => {
    withAlreadyCompleteImage(0, 0, () => {
      render(
        <InspirationThumb src="https://media.rippleugc.com/broken-cached.jpg" alt="" />,
      );
    });

    // Again: no error event fired either. The completeness check must tell
    // "finished successfully" apart from "finished having failed" on its own.
    expect(screen.getByTestId("thumb-unavailable")).toBeTruthy();
    expect(screen.getByText(/Preview unavailable/i)).toBeTruthy();
    expect(screen.queryByTestId("thumb-loading")).toBeNull();
    expect(screen.queryByTestId("thumb-image")).toBeNull();
  });

  it("resets instead of staying stale when src changes after a successful load", () => {
    const { rerender } = render(
      <InspirationThumb src="https://media.rippleugc.com/first.jpg" alt="" />,
    );
    fireLoad(screen.getByTestId("thumb-image") as HTMLImageElement, 640, 1136);
    expect(screen.getByTestId("thumb-image").className).not.toContain("opacity-0");
    expect(screen.queryByTestId("thumb-loading")).toBeNull();

    // The new src's image hasn't loaded yet from the browser's perspective —
    // force `.complete` false for the DOM node the <img> is about to reuse,
    // exactly like a real browser resets it the instant `src` changes.
    const completeSpy = vi
      .spyOn(window.HTMLImageElement.prototype, "complete", "get")
      .mockReturnValue(false);
    try {
      rerender(
        <InspirationThumb src="https://media.rippleugc.com/second.jpg" alt="" />,
      );
    } finally {
      completeSpy.mockRestore();
    }

    const img = screen.getByTestId("thumb-image") as HTMLImageElement;
    expect(img.src).toContain("second.jpg");
    // Must NOT still read as "loaded" for the first image's content — a stale
    // "loaded" here would reveal the wrong (or a not-yet-fetched) picture.
    expect(screen.getByTestId("thumb-loading")).toBeTruthy();
    expect(img.className).toContain("opacity-0");
    expect(screen.queryByTestId("thumb-unavailable")).toBeNull();

    // And the new image completing normally still promotes it, same as ever.
    fireLoad(img, 750, 1334);
    expect(screen.queryByTestId("thumb-loading")).toBeNull();
    expect(img.className).not.toContain("opacity-0");
  });

  it("promotes on a src CHANGE whose new image is already complete, not just on initial mount", () => {
    const { rerender } = render(
      <InspirationThumb src="https://media.rippleugc.com/first.jpg" alt="" />,
    );
    fireLoad(screen.getByTestId("thumb-image") as HTMLImageElement, 640, 1136);

    // The SECOND src happens to already be cached by the browser at the
    // instant it's assigned — same race as the mount case, but triggered by
    // a prop change on an already-mounted component instead of a fresh mount.
    // A completeness check that only runs once on mount (and never again on
    // src changes) would miss this and leave the tile on the shimmer forever.
    withAlreadyCompleteImage(750, 1334, () => {
      rerender(
        <InspirationThumb src="https://media.rippleugc.com/second-cached.jpg" alt="" />,
      );
    });

    const img = screen.getByTestId("thumb-image") as HTMLImageElement;
    expect(img.src).toContain("second-cached.jpg");
    expect(screen.queryByTestId("thumb-loading")).toBeNull();
    expect(img.className).not.toContain("opacity-0");
  });
});
