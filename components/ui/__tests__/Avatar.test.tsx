// @vitest-environment jsdom
/**
 * Avatar (plan unit 0.3) — `avatarInitials` is the whole of the logic, so it
 * gets the pure-helper treatment; the component itself only has one branch
 * worth pinning (image vs monogram).
 *
 * The empty-string case is the reason this helper exists: the eleven copies it
 * generalises all wrote `name ?? email`, which keeps an EMPTY name and renders
 * a blank plate for any user whose record has `name: ""`. `||` is the fix, and
 * the first test below is what stops a future "tidy-up" reverting it.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { Avatar, avatarInitials } from "@/components/ui/Avatar";

afterEach(cleanup);

describe("avatarInitials", () => {
  it("falls back to the secondary identity when the name is EMPTY, not just missing", () => {
    expect(avatarInitials("", "jane@example.com")).toBe("JA");
    expect(avatarInitials("   ", "jane@example.com")).toBe("JA");
    expect(avatarInitials(null, "jane@example.com")).toBe("JA");
    expect(avatarInitials(undefined, "jane@example.com")).toBe("JA");
  });

  it("takes one initial from each of the first two words", () => {
    expect(avatarInitials("Jane Doe")).toBe("JD");
    expect(avatarInitials("jane  van  doe")).toBe("JV");
  });

  it("takes the first two characters of a single token", () => {
    expect(avatarInitials("Rachel")).toBe("RA");
    expect(avatarInitials("x")).toBe("X");
  });

  it("returns a placeholder rather than an empty plate when there is nothing to draw", () => {
    expect(avatarInitials()).toBe("?");
    expect(avatarInitials("", "")).toBe("?");
    expect(avatarInitials(null, null)).toBe("?");
  });
});

describe("Avatar", () => {
  it("renders the monogram when there is no image, and stays decorative", () => {
    const { container } = render(<Avatar name="Jane Doe" fallback="jane@example.com" />);
    const plate = container.firstElementChild as HTMLElement;
    expect(plate.textContent).toBe("JD");
    expect(plate.getAttribute("aria-hidden")).toBe("true");
    expect(plate.getAttribute("title")).toBe("Jane Doe");
    expect(plate.style.width).toBe("36px");
  });

  it("renders the image instead when one is given, with an empty alt", () => {
    const { container } = render(
      <Avatar name="Jane Doe" src="https://cdn.example.com/j.jpg" size={48} />,
    );
    const img = container.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("https://cdn.example.com/j.jpg");
    expect(img.getAttribute("alt")).toBe("");
    expect(container.firstElementChild!.textContent).toBe("");
    expect((container.firstElementChild as HTMLElement).style.height).toBe("48px");
  });
});
