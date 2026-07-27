// @vitest-environment jsdom
/**
 * PostThumbnail — the shared one-shot self-heal <img> (B4).
 *
 * Pinned progression: stored src → (onError, exactly once) heal endpoint →
 * (onError) caller placeholder. Never a retry loop:
 *  - no healUrl → a single error goes straight to the placeholder;
 *  - null src starts at the HEAL rung when a healUrl is wired (a legacy
 *    YouTube row synced with no thumbnail self-heals on view), and at the
 *    placeholder when none is;
 *  - a NEW src from the parent resets the progression.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { PostThumbnail } from "@/components/posts/PostThumbnail";

const STORED = "https://cdn.example/stored.jpg";
const HEAL = "/api/platform-posts/pp-1/thumbnail";

function renderThumb(props: Partial<React.ComponentProps<typeof PostThumbnail>> = {}) {
  return render(
    <PostThumbnail
      src={STORED}
      healUrl={HEAL}
      alt="thumb"
      imgClassName="img-cls"
      fallback={<span data-testid="placeholder" />}
      {...props}
    />,
  );
}

function setNaturalSize(img: HTMLImageElement, width: number, height: number) {
  Object.defineProperty(img, "naturalWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(img, "naturalHeight", {
    configurable: true,
    value: height,
  });
}

describe("PostThumbnail", () => {
  it("renders the stored src first", () => {
    renderThumb();
    expect(screen.getByRole("img")).toHaveAttribute("src", STORED);
    expect(screen.queryByTestId("placeholder")).not.toBeInTheDocument();
  });

  it("onError swaps to the heal endpoint ONCE, then the placeholder — no loop", () => {
    renderThumb();

    fireEvent.error(screen.getByRole("img"));
    expect(screen.getByRole("img")).toHaveAttribute("src", HEAL);

    fireEvent.error(screen.getByRole("img"));
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByTestId("placeholder")).toBeInTheDocument();
  });

  it("treats the loaded 1x1 terminal pixel as a failed thumbnail", () => {
    renderThumb({
      src: "/api/thumbnail?id=pp-1&type=PLATFORM_POST",
      healUrl: null,
    });

    const img = screen.getByRole("img") as HTMLImageElement;
    setNaturalSize(img, 1, 1);
    fireEvent.load(img);

    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByTestId("placeholder")).toBeInTheDocument();
  });

  it("without a healUrl, one error goes straight to the placeholder", () => {
    renderThumb({ healUrl: null });

    fireEvent.error(screen.getByRole("img"));
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByTestId("placeholder")).toBeInTheDocument();
  });

  it("null src with a healUrl starts at the HEAL rung (self-heal on view), then the placeholder", () => {
    renderThumb({ src: null });
    expect(screen.getByRole("img")).toHaveAttribute("src", HEAL);

    // The heal failing (404) still ends at the placeholder — no retry loop.
    fireEvent.error(screen.getByRole("img"));
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByTestId("placeholder")).toBeInTheDocument();
  });

  it("null src WITHOUT a healUrl renders the placeholder immediately", () => {
    renderThumb({ src: null, healUrl: null });
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByTestId("placeholder")).toBeInTheDocument();
  });

  it("a healUrl IDENTICAL to the stored src is collapsed — one error goes straight to the placeholder, never a same-URL retry", () => {
    const same = "/api/thumbnail?id=pp-1&type=PLATFORM_POST";
    renderThumb({ src: same, healUrl: same });

    fireEvent.error(screen.getByRole("img"));
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByTestId("placeholder")).toBeInTheDocument();
  });

  it("a NEW src from the parent resets the failed state", () => {
    const { rerender } = renderThumb();

    fireEvent.error(screen.getByRole("img")); // → heal
    fireEvent.error(screen.getByRole("img")); // → placeholder
    expect(screen.getByTestId("placeholder")).toBeInTheDocument();

    rerender(
      <PostThumbnail
        src="https://cdn.example/fresh.jpg"
        healUrl={HEAL}
        alt="thumb"
        imgClassName="img-cls"
        fallback={<span data-testid="placeholder" />}
      />,
    );
    expect(screen.getByRole("img")).toHaveAttribute(
      "src",
      "https://cdn.example/fresh.jpg",
    );
  });
});
