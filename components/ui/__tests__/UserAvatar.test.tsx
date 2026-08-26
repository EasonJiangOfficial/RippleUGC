// @vitest-environment jsdom
/**
 * REGRESSION (owner, 2026-08-24): "fix the profile pictures loading in".
 *
 * The org member list showed the browser's BROKEN-IMAGE GLYPH beside
 * "Eason Jiang" while three members with no picture at all showed clean letter
 * initials in the same list. Every avatar in the app had hand-rolled
 * `image ? <img/> : <initial/>` — handling "no image" and NOT "image that
 * 404s", which to a reader is the same outcome.
 *
 * Two things are pinned here:
 *   1. UserAvatar degrades a FAILED url to the initial, exactly as it degrades
 *      a MISSING one, and leaves no <img> behind (a hidden <img> still lays out
 *      its alt text).
 *   2. An image that already FAILED before React hydrated still falls back —
 *      the onError prop alone cannot catch that one.
 *
 * The server half of this fix (routing the stored `User.image` through
 * `resolveDisplayImage` so a bare storage key never reaches a `src`) is pinned
 * in lib/team/__tests__/manage.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@/lib/storage", () => ({
  getPublicUrl: (p: string) => `https://cdn.example.test/${p}`,
}));

import { UserAvatar, avatarInitial } from "@/components/ui/UserAvatar";

const DEAD = "https://lh3.googleusercontent.com/gone.jpg";

beforeEach(() => vi.clearAllMocks());

describe("UserAvatar never renders a broken-image glyph", () => {
  it("a url that FAILS falls back to the initial, with no <img> left behind", async () => {
    const { container } = render(
      <UserAvatar image={DEAD} name="Eason Jiang" alt="Eason Jiang" />,
    );

    const img = screen.getByAltText("Eason Jiang");
    expect(img.tagName.toLowerCase()).toBe("img");

    fireEvent.error(img);

    await waitFor(() => expect(container.querySelector("img")).toBeNull());
    expect(container.textContent).toBe("E");
    // The alt string must not survive as prose — that is the glyph's twin bug.
    expect(container.textContent).not.toContain("Eason Jiang");
  });

  it("a MISSING url renders the same initial as a FAILED one (identical outcome)", async () => {
    const missing = render(<UserAvatar image={null} name="Eason Jiang" />);
    const failed = render(
      <UserAvatar image={DEAD} name="Eason Jiang" alt="Eason Jiang" />,
    );
    fireEvent.error(screen.getByAltText("Eason Jiang"));
    await waitFor(() =>
      expect(failed.container.querySelector("img")).toBeNull(),
    );
    expect(failed.container.textContent).toBe(missing.container.textContent);
  });

  it("a url that LOADS renders the picture, not the initial", () => {
    const { container } = render(
      <UserAvatar image="https://cdn.example.test/ok.jpg" name="Eason" alt="Eason" />,
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "https://cdn.example.test/ok.jpg",
    );
    expect(container.textContent).toBe("");
  });

  it("keeps the frame identical between picture and fallback, so nothing reflows", async () => {
    const frame = "h-8 w-8 shrink-0 rounded-full";
    const { container } = render(
      <UserAvatar image={DEAD} name="Eason" alt="Eason" className={frame} />,
    );
    expect(container.querySelector("img")!.className).toContain("rounded-full");
    fireEvent.error(screen.getByAltText("Eason"));
    await waitFor(() => expect(container.querySelector("img")).toBeNull());
    for (const cls of frame.split(" ")) {
      expect(container.firstElementChild!.className).toContain(cls);
    }
  });

  it("never renders an empty plate — no name at all still gives a glyph-free '?'", () => {
    const { container } = render(<UserAvatar image={null} name={null} />);
    expect(container.textContent).toBe("?");
    expect(avatarInitial(null, undefined, "  ", "zed")).toBe("Z");
    expect(avatarInitial(null)).toBe("?");
  });
});

describe("an image that failed BEFORE hydration still falls back", () => {
  /**
   * The onError prop alone cannot catch this. On a server-rendered page the
   * browser begins fetching `src` as soon as it parses the HTML — before React
   * hydrates and attaches the handler. A failure in that window fires a native
   * `error` event with nothing listening, and the broken image paints forever.
   *
   * Caught in a real browser on 2026-08-24: the SAME dead URL fell back on one
   * run and painted the glyph plus its alt text on the next, decided purely by
   * whether DNS failure beat hydration.
   *
   * jsdom has no network, so `complete`/`naturalWidth` are pinned on the
   * prototype to reproduce the already-finished-and-failed image React finds at
   * mount. Same technique as InspirationThumb.test.tsx.
   */
  function pinImageState(complete: boolean, naturalWidth: number) {
    const proto = window.HTMLImageElement.prototype;
    const c = vi
      .spyOn(proto, "complete", "get")
      .mockReturnValue(complete);
    const n = vi
      .spyOn(proto, "naturalWidth", "get")
      .mockReturnValue(naturalWidth);
    return () => {
      c.mockRestore();
      n.mockRestore();
    };
  }

  it("swaps to the initial at mount when the image already failed (complete, 0 wide)", () => {
    const restore = pinImageState(true, 0);
    try {
      const { container } = render(
        <UserAvatar image={DEAD} name="Eason Jiang" alt="Eason Jiang" />,
      );
      // No onError was ever dispatched — the mount-time check is the only
      // thing standing between the user and the glyph.
      expect(container.querySelector("img")).toBeNull();
      expect(container.textContent).toBe("E");
    } finally {
      restore();
    }
  });

  it("does NOT swap for an image that finished SUCCESSFULLY", () => {
    const restore = pinImageState(true, 64);
    try {
      const { container } = render(
        <UserAvatar image="https://cdn.example.test/ok.jpg" name="Eason" alt="Eason" />,
      );
      expect(container.querySelector("img")).not.toBeNull();
      expect(container.textContent).toBe("");
    } finally {
      restore();
    }
  });

  it("does NOT swap for an image still in flight (not complete)", () => {
    const restore = pinImageState(false, 0);
    try {
      const { container } = render(
        <UserAvatar image={DEAD} name="Eason" alt="Eason" />,
      );
      expect(container.querySelector("img")).not.toBeNull();
    } finally {
      restore();
    }
  });
});
