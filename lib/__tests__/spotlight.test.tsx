// @vitest-environment jsdom
/**
 * lib/spotlight — the checklist-CTA "navigate here and flash the target
 * control" mechanism (owner directive 2026-07-22).
 *
 * `withSpotlight` is a pure URL builder — tested directly. `useSpotlightTarget`
 * is exercised through a tiny harness component so the returned `ref`
 * attaches to a REAL DOM node (renderHook alone never mounts anything, so
 * `ref.current` would stay null).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { withSpotlight, useSpotlightTarget, SPOTLIGHT_PARAM } from "../spotlight";

let mockSearch = "";
const replaceSpy = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => "/posts/create",
  useRouter: () => ({ push: vi.fn(), replace: replaceSpy, prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(mockSearch),
}));

function Harness({ targetId }: { targetId: string }) {
  const { ref, active } = useSpotlightTarget<HTMLButtonElement>(targetId);
  return (
    <button ref={ref} data-testid="target" data-active={active}>
      Target
    </button>
  );
}

describe("withSpotlight", () => {
  it("appends the param with a leading '?' when href has no query", () => {
    expect(withSpotlight("/posts/create", "connect-posting-source")).toBe(
      "/posts/create?spotlight=connect-posting-source",
    );
  });

  it("appends the param with '&' when href already has a query string", () => {
    expect(withSpotlight("/posts/create?tab=campaigns", "campaign-tab")).toBe(
      "/posts/create?tab=campaigns&spotlight=campaign-tab",
    );
  });

  it("preserves a trailing #hash after the appended param", () => {
    expect(withSpotlight("/page#section", "x")).toBe("/page?spotlight=x#section");
  });

  it("URL-encodes the target id", () => {
    expect(withSpotlight("/page", "a b")).toBe("/page?spotlight=a%20b");
  });

  it("uses the SPOTLIGHT_PARAM constant as the key", () => {
    expect(withSpotlight("/page", "x")).toContain(`${SPOTLIGHT_PARAM}=x`);
  });
});

describe("useSpotlightTarget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSearch = "";
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does nothing when the URL's spotlight param doesn't match this target", () => {
    mockSearch = "spotlight=some-other-target";
    render(<Harness targetId="connect-posting-source" />);
    const el = screen.getByTestId("target");
    expect(el.className).toBe("");
    expect(el.getAttribute("data-active")).toBe("false");
    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it("does nothing when there is no spotlight param at all", () => {
    mockSearch = "";
    render(<Harness targetId="connect-posting-source" />);
    const el = screen.getByTestId("target");
    expect(el.className).toBe("");
    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it("matching param: scrolls into view, applies spotlight-flash, and strips the param", () => {
    mockSearch = "spotlight=connect-posting-source";
    render(<Harness targetId="connect-posting-source" />);
    const el = screen.getByTestId("target");

    expect(el.classList.contains("spotlight-flash")).toBe(true);
    expect(el.getAttribute("data-active")).toBe("true");
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith(
      expect.objectContaining({ behavior: "smooth", block: "center" }),
    );
    // Strips ONLY the spotlight param — nothing else was in the URL here.
    expect(replaceSpy).toHaveBeenCalledWith("/posts/create", { scroll: false });
  });

  it("strips the spotlight param but preserves other existing params", () => {
    mockSearch = "tab=campaigns&spotlight=campaign-tab";
    render(<Harness targetId="campaign-tab" />);
    expect(replaceSpy).toHaveBeenCalledWith("/posts/create?tab=campaigns", {
      scroll: false,
    });
  });

  it("removes the flash class again after the flash duration elapses", () => {
    mockSearch = "spotlight=connect-posting-source";
    render(<Harness targetId="connect-posting-source" />);
    const el = screen.getByTestId("target");
    expect(el.classList.contains("spotlight-flash")).toBe(true);

    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(el.classList.contains("spotlight-flash")).toBe(false);
    expect(el.getAttribute("data-active")).toBe("false");
  });

  it("prefers-reduced-motion: applies the static ring class (not the animated one) and scrolls without smooth behavior", () => {
    const matchMediaSpy = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal("matchMedia", matchMediaSpy);

    mockSearch = "spotlight=connect-posting-source";
    render(<Harness targetId="connect-posting-source" />);
    const el = screen.getByTestId("target");

    expect(el.classList.contains("spotlight-ring-static")).toBe(true);
    expect(el.classList.contains("spotlight-flash")).toBe(false);
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith(
      expect.objectContaining({ behavior: "auto", block: "center" }),
    );

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(el.classList.contains("spotlight-ring-static")).toBe(false);
  });
});
