// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the semantics under the paint.
 *
 * Every other design-language guard on this branch measures COLOUR, GEOMETRY
 * or TYPE: contrast ratios, the wave train's coordinates, the type scale, the
 * radius law. None of them reads the accessibility tree, so the page can be
 * pixel-perfect and still be a wall of unlabelled boxes:
 *
 *   - a specimen input whose `htmlFor` no longer matches its `id` (the ids are
 *     hand-written `dl-in-1..3` — renaming one is a two-character edit),
 *   - a duplicated `id` anywhere on a 943-line page, which silently re-points
 *     a <label> at the FIRST match and leaves the other control nameless,
 *   - the error message's `aria-describedby` pointing at nothing,
 *   - the modal's `aria-labelledby` pointing at nothing,
 *   - the Day/Night group losing `aria-pressed`, which is its ONLY state cue
 *     (the fill that shows it is pure CSS),
 *   - a decorative part — a status dot, the echo, the scrim, a wave — losing
 *     `aria-hidden`, so a screen reader reads "POSTED" twice and announces
 *     five empty graphics.
 *
 * This page is the specimen sheet the product's real components get copied
 * from, so a specimen that models bad semantics propagates.
 */
import React from "react";
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

describe("design-language — the specimen controls are named", () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = render(<DesignLanguageClient initialTheme="light" />).container;
  });

  it("renders labelled specimen inputs at all — a page with none would pass vacuously", () => {
    expect(container.querySelectorAll(".dl-field").length).toBeGreaterThanOrEqual(3);
  });

  it("resolves every <label for=…> to the control it names", () => {
    const labels = Array.from(container.querySelectorAll<HTMLLabelElement>("label[for]"));
    expect(labels.length).toBeGreaterThan(0);
    for (const l of labels) {
      const target = container.querySelector(`#${CSS.escape(l.htmlFor)}`);
      expect(target, `<label for="${l.htmlFor}"> names nothing`).toBeTruthy();
      expect(["INPUT", "SELECT", "TEXTAREA"]).toContain(target!.tagName);
    }
  });

  it("gives every specimen form control an accessible name", () => {
    const controls = Array.from(
      container.querySelectorAll<HTMLElement>("input:not([type=hidden]), select"),
    );
    expect(controls.length).toBeGreaterThan(0);
    for (const c of controls) {
      const named =
        c.getAttribute("aria-label") ||
        (c.id && container.querySelector(`label[for="${CSS.escape(c.id)}"]`)) ||
        c.closest("label");
      expect(named, `an ${c.tagName} on the page carries no accessible name`).toBeTruthy();
    }
  });

  it("uses every id once — a duplicate re-points a label at the wrong control", () => {
    const ids = Array.from(container.querySelectorAll<HTMLElement>("[id]")).map((e) => e.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBe(new Set(ids).size);
  });

  it("points aria-describedby / aria-labelledby at elements that exist", () => {
    const refs = Array.from(
      container.querySelectorAll<HTMLElement>("[aria-describedby], [aria-labelledby]"),
    );
    expect(refs.length).toBeGreaterThan(0);
    for (const el of refs) {
      const tokens = [
        ...(el.getAttribute("aria-describedby") ?? "").split(/\s+/),
        ...(el.getAttribute("aria-labelledby") ?? "").split(/\s+/),
      ].filter(Boolean);
      for (const t of tokens) {
        expect(container.querySelector(`#${CSS.escape(t)}`), `${t} resolves to nothing`).toBeTruthy();
      }
    }
  });

  it("carries the error copy on the element the invalid input describes", () => {
    const bad = screen.getByLabelText("Account");
    expect(bad.getAttribute("aria-invalid")).toBe("true");
    const msg = container.querySelector(`#${CSS.escape(bad.getAttribute("aria-describedby")!)}`);
    expect(msg!.textContent).toMatch(/reconnected/i);
  });
});

describe("design-language — the modal specimen is a real dialog", () => {
  it("names itself from a node inside itself, so the dialog is announced", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const id = dialog.getAttribute("aria-labelledby")!;
    const title = within(dialog).getByText(/delete this post/i);
    expect(title.id).toBe(id);
  });
});

describe("design-language — the Day/Night group states itself, not just paints itself", () => {
  it("marks exactly one button pressed, and it is the theme the page opened on", () => {
    render(<DesignLanguageClient initialTheme="dark" />);
    const day = screen.getByRole("button", { name: "Day" });
    const night = screen.getByRole("button", { name: "Night" });
    expect([day, night].filter((b) => b.getAttribute("aria-pressed") === "true")).toEqual([night]);
  });

  it("moves the pressed state with the click, in both directions", async () => {
    const user = userEvent.setup();
    render(<DesignLanguageClient initialTheme="light" />);
    const day = screen.getByRole("button", { name: "Day" });
    const night = screen.getByRole("button", { name: "Night" });

    expect(day.getAttribute("aria-pressed")).toBe("true");
    await user.click(night);
    expect(night.getAttribute("aria-pressed")).toBe("true");
    expect(day.getAttribute("aria-pressed")).toBe("false");
    await user.click(day);
    expect(day.getAttribute("aria-pressed")).toBe("true");
    expect(night.getAttribute("aria-pressed")).toBe("false");
  });

  it("groups the pair under one label, so the buttons are not two loose 'Day'/'Night'", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const group = container.querySelector<HTMLElement>('[role="group"]')!;
    expect(group.getAttribute("aria-label")).toBe("Theme");
    expect(within(group).getAllByRole("button")).toHaveLength(2);
  });
});

describe("design-language — decoration stays out of the accessibility tree", () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = render(<DesignLanguageClient initialTheme="light" />).container;
  });

  const hiddenFrom = (root: HTMLElement, el: Element) => {
    for (let n: Element | null = el; n && n !== root; n = n.parentElement) {
      if (n.getAttribute("aria-hidden") === "true") return true;
    }
    return false;
  };

  it.each([
    [".dl-echo", "the hover echo"],
    [".dl-modal-scrim", "the modal scrim"],
    [".dl-checkbox", "the painted checkbox"],
    [".dl-status i", "the status dot"],
    ["svg", "the plotted wave and the tick glyph"],
  ])("hides %s (%s) from a screen reader", (selector) => {
    const parts = Array.from(container.querySelectorAll(selector));
    expect(parts.length, `no ${selector} rendered — this check would be vacuous`).toBeGreaterThan(0);
    for (const p of parts) {
      expect(hiddenFrom(container, p), `${selector} is announced`).toBe(true);
    }
  });

  it("announces each status once — the dot is the label's twin, not a second reading", () => {
    const posted = Array.from(container.querySelectorAll(".dl-status")).filter((s) =>
      s.textContent?.trim().startsWith("POSTED"),
    );
    expect(posted.length).toBeGreaterThan(0);
    for (const s of posted) {
      expect(s.textContent!.trim()).toBe("POSTED");
    }
  });
});

describe("design-language — the section index is a real running order", () => {
  it("numbers the sections uniquely and in ascending order", () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const idx = Array.from(container.querySelectorAll(".dl-sechead .dl-idx")).map((e) =>
      e.textContent!.trim(),
    );
    expect(idx.length).toBeGreaterThanOrEqual(10);
    expect(idx.every((n) => /^\d{2}$/.test(n))).toBe(true);
    expect(new Set(idx).size).toBe(idx.length);
    expect(idx.map(Number)).toEqual([...idx.map(Number)].sort((a, b) => a - b));
  });

  it("keeps one h1 above the h2s, so the page has a single document title", () => {
    render(<DesignLanguageClient initialTheme="light" />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole("heading", { level: 2 }).length).toBeGreaterThanOrEqual(10);
  });
});
