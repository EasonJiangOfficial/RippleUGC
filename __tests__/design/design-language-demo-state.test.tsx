// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the demo state survives a theme flip.
 *
 * The whole point of the Day/Night toggle is that a reviewer sets the page up
 * the way they want to judge it — switch off, checkbox cleared, a real caption
 * typed into the input — and THEN flips the theme to see that same state in
 * the other palette. Every control in section 04 is uncontrolled or holds its
 * own useState, so all of it lives in React's tree, not in a prop.
 *
 * That only holds while the theme is a className on an otherwise stable tree.
 * Two edits break it, both of which look like tidying:
 *
 *   - keying the root on the theme (`<div key={theme} className=...>`), the
 *     usual "force a re-paint" reflex, or
 *   - lifting the theme onto a wrapper that re-mounts <DesignLanguageClient/>.
 *
 * Either one remounts the subtree: the sample switch snaps back to on, the
 * checkbox back to checked, and the caption the reviewer typed is gone. The
 * existing theme tests all flip the theme on a PRISTINE page, so they pass
 * through both edits — nothing today touches a control first.
 */
import React from "react";
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

const root = (c: HTMLElement) => c.querySelector<HTMLElement>(".dl-root")!;
const caption = () => screen.getByLabelText("Post caption") as HTMLInputElement;
const autoPost = () => screen.getByRole("switch", { name: "Auto-post" });
const alsoTikTok = () => screen.getByLabelText("Also post to TikTok") as HTMLInputElement;

describe("design-language — a reviewer's demo state survives the Day/Night flip", () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = render(<DesignLanguageClient initialTheme="light" />).container;
  });

  it("finds the controls at all — a page with no demo controls would pass vacuously", () => {
    expect(autoPost()).toBeTruthy();
    expect(alsoTikTok().checked).toBe(true);
    expect(caption().value).toBe("");
  });

  it("keeps the switch, the checkbox and the typed caption across a flip to Night", async () => {
    const user = userEvent.setup();

    await user.click(autoPost());
    await user.click(alsoTikTok());
    await user.type(caption(), "Morning routine hook v3");

    expect(autoPost().getAttribute("aria-checked")).toBe("false");
    expect(alsoTikTok().checked).toBe(false);
    expect(caption().value).toBe("Morning routine hook v3");

    await user.click(screen.getByRole("button", { name: "Night" }));

    // The theme really moved...
    expect(root(container).className).toContain("dark");
    // ...and nothing the reviewer set was thrown away with it.
    expect(autoPost().getAttribute("aria-checked")).toBe("false");
    expect(alsoTikTok().checked).toBe(false);
    expect(caption().value).toBe("Morning routine hook v3");
  });

  it("keeps it across the round trip back to Day, so the comparison is two-way", async () => {
    const user = userEvent.setup();

    await user.click(autoPost());
    await user.type(caption(), "Morning routine hook v3");
    await user.click(screen.getByRole("button", { name: "Night" }));
    await user.click(screen.getByRole("button", { name: "Day" }));

    expect(root(container).className).not.toContain("dark");
    expect(autoPost().getAttribute("aria-checked")).toBe("false");
    expect(caption().value).toBe("Morning routine hook v3");
  });
});
