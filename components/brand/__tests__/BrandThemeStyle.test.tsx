// @vitest-environment jsdom
/**
 * Component tests for `BrandThemeStyle` — the prop-driven, THEME-ONLY brand
 * style mount used on creator-facing brand surfaces (sponsored campaign page,
 * community member view) and, via `BrandThemeInjector`, on the brand portals.
 *
 * Pins:
 *  - a usable theme renders ONE <style data-brand-theme> with the brand CSS,
 *  - no/invalid colors render NOTHING (no-theme brands look like the default),
 *  - unmounting removes the <style> (navigation cleanly restores Ripple),
 *  - the component never renders a logo or logo-touching CSS.
 */
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { BrandThemeStyle } from "@/components/brand/BrandThemeStyle";

const styleEl = () => document.querySelector("style[data-brand-theme]");

describe("BrandThemeStyle", () => {
  it("injects the brand CSS for a primary color", () => {
    render(<BrandThemeStyle colors={{ primary: "#ff0066" }} />);
    const el = styleEl();
    expect(el).toBeTruthy();
    expect(el!.textContent).toContain("--color-primary: #ff0066");
  });

  it("injects background surface variables for a custom background", () => {
    render(<BrandThemeStyle colors={{ background: "#101820" }} />);
    const el = styleEl();
    expect(el).toBeTruthy();
    expect(el!.textContent).toContain("--background: #101820");
    expect(el!.textContent).toContain("--foreground: #f4f4f5");
  });

  it("renders NOTHING for null colors", () => {
    const { container } = render(<BrandThemeStyle colors={null} />);
    expect(styleEl()).toBeNull();
    expect(container.innerHTML).toBe("");
  });

  it("renders NOTHING for undefined colors", () => {
    render(<BrandThemeStyle colors={undefined} />);
    expect(styleEl()).toBeNull();
  });

  it("renders NOTHING when no color is a valid hex (no half-applied vars)", () => {
    render(
      <BrandThemeStyle colors={{ primary: "garbage", background: "nope" }} />,
    );
    expect(styleEl()).toBeNull();
  });

  it("removes the <style> on unmount — defaults are restored", () => {
    const { unmount } = render(
      <BrandThemeStyle colors={{ primary: "#ff0066", background: "#101820" }} />,
    );
    expect(styleEl()).toBeTruthy();
    unmount();
    expect(styleEl()).toBeNull();
  });

  it("renders no logo element and no logo-touching CSS (theme ≠ logo)", () => {
    const { container } = render(
      <BrandThemeStyle colors={{ primary: "#ff0066" }} />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(styleEl()!.textContent).not.toMatch(/logo/i);
  });
});
