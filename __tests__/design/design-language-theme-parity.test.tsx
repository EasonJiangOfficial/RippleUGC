// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — Night is a repaint of Day, not a second page.
 *
 * Forty-odd guards on this branch render `initialTheme="light"` and read the
 * markup that comes back. That is only sound while the two themes render the
 * SAME markup. The component holds `theme` in React state and the JSX already
 * branches on it, so the door is open: one `{theme === "dark" && …}` — a dark
 * swatch panel, a Night-only caption, a specimen dropped because it "does not
 * read on black" — and Night ships a page nothing has ever looked at, while
 * every existing test stays green because every existing test is looking at
 * Day.
 *
 * `design-language-demo-state.test.tsx` flips the toggle and proves the demo
 * CONTROLS survive the flip. It compares three widgets, not the page. This
 * compares the page: same elements, same classes, same words, in the same
 * order, in both directions — with the root's own `dark` class the single
 * sanctioned difference, because that class IS the mechanism.
 *
 * Paint is deliberately out of scope: inline colours differ between the themes
 * by design (the Day/Night toggle paints its own active fill), and the contrast
 * guards already measure both themes. What is asserted here is structure.
 *
 * Asserted against the REAL component, rendered twice.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

/**
 * The page reduced to what it says and how it is built: one line per element,
 * in document order. The root's theme class is normalised out — it is the
 * repaint switch, not a structural difference.
 */
function signature(root: Element): string[] {
  return Array.from(root.querySelectorAll("*")).map((el) => {
    const classes = Array.from(el.classList)
      .filter((c) => !(el === root.firstElementChild && c === "dark"))
      .sort()
      .join(".");
    const own = Array.from(el.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => (n.textContent ?? "").trim())
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    return `${el.tagName.toLowerCase()}${classes ? "." + classes : ""}${own ? ` | ${own}` : ""}`;
  });
}

/** Rendered fresh per call — auto-cleanup empties the container between tests. */
const sigFor = (initialTheme: "light" | "dark") => {
  const { container } = render(<DesignLanguageClient initialTheme={initialTheme} />);
  return { sig: signature(container), container };
};

describe("design-language — Night renders the same page as Day, repainted", () => {
  it("renders a substantial page on both seeds at all — an empty pair would match vacuously", () => {
    const day = sigFor("light");
    expect(day.sig.length).toBeGreaterThan(200);
    expect(day.container.querySelector(".dl-root.dark")).toBeNull();

    const night = sigFor("dark");
    expect(night.container.querySelector(".dl-root.dark")).not.toBeNull();
  });

  it("shows the same elements, classes and words, in the same order", () => {
    const day = sigFor("light").sig;
    const night = sigFor("dark").sig;

    // Diffed as lists so a mismatch names the element that moved, not "241 !== 240".
    const onlyDay = day.filter((line, i) => night[i] !== line).slice(0, 5);
    expect({ count: night.length, first: onlyDay }).toEqual({ count: day.length, first: [] });
  });

  it("keeps them the same after a click, so the flip is a repaint and not a re-render into another page", async () => {
    const user = userEvent.setup();
    const seeded = sigFor("dark").sig;

    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const scope = screen.getAllByRole("group", { name: "Theme" }).pop()!;
    await user.click(scope.querySelector<HTMLButtonElement>('button[aria-pressed="false"]')!);

    expect(container.querySelector(".dl-root.dark")).not.toBeNull();
    expect(signature(container)).toEqual(seeded);
  });
});
