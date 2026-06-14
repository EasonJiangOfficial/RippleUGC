// @vitest-environment jsdom
/**
 * Pins the leaderboard fix: each per-platform @handle chip is a clickable link
 * to that social profile, and clicking it does NOT also fire the surrounding
 * row/card's onSelect (View-as / creator page) — it stops propagation.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AccountHandle } from "@/components/leaderboard/shared";

describe("AccountHandle — clickable profile link", () => {
  it("links an Instagram handle to the IG profile in a new tab", () => {
    render(<AccountHandle account={{ platform: "INSTAGRAM", username: "jane" }} />);
    const link = screen.getByRole("link", { name: /open @jane on INSTAGRAM/i });
    expect(link).toHaveAttribute("href", "https://www.instagram.com/jane/");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
    expect(link).toHaveTextContent("@jane");
  });

  it("links a TikTok handle to the @-prefixed TikTok profile", () => {
    render(<AccountHandle account={{ platform: "TIKTOK", username: "joe" }} />);
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "https://www.tiktok.com/@joe",
    );
  });

  it("clicking the handle does NOT trigger the surrounding row's onSelect", () => {
    const rowClick = vi.fn();
    render(
      <div onClick={rowClick} data-testid="row">
        <AccountHandle account={{ platform: "INSTAGRAM", username: "jane" }} />
      </div>,
    );
    fireEvent.click(screen.getByRole("link"));
    expect(rowClick).not.toHaveBeenCalled();
  });

  it("renders a NON-link chip when the username can't resolve a URL", () => {
    render(<AccountHandle account={{ platform: "INSTAGRAM", username: "" }} />);
    expect(screen.queryByRole("link")).toBeNull();
  });
});
