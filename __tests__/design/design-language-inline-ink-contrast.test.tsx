// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the ink written STRAIGHT INTO the markup.
 *
 * The page paints text two ways, and only one of them is measured today.
 *
 *  - Ink that arrives through a stylesheet class (`.dl-muted-t`, `.dl-label`,
 *    `.dl-error-msg`, `.dl-table th`) is swept by
 *    design-language-ground-contrast.test.tsx. That sweep filters on
 *    `inkOf(el).inline === false` and says so in its own comment: inline
 *    paints are "deliberately out of scope — the palette-panel, status and
 *    hard-coded-pair guards already own it".
 *  - They do not. Those three guards own three SUBTREES: `.dl-theme-panel`,
 *    `.dl-status`, and the literal-hex pairs. Every other `style={{ color:
 *    "var(--dl-…)" }}` on the page is measured by nothing:
 *
 *      · the masthead's "RIPPLE — VISUAL LANGUAGE V2.1" (--dl-muted)
 *      · the word "Klein." in the h1 (--dl-link)
 *      · the INACTIVE Day/Night toggle label (--dl-muted) — only the ACTIVE
 *        one is floored, and only against its own Klein fill
 *      · both section-05 tag labels (--dl-link, --dl-muted)
 *      · all three kill-grid headings — Kept (--dl-ok), Translated
 *        (--dl-warn), Killed (--dl-danger)
 *
 * design-language-inline-tokens.test.tsx walks the same attributes but only
 * asks whether each token RESOLVES, never what it resolves against. So the
 * defect that ships is a re-point, not a typo: darken --dl-muted a step for
 * the tables, or lift --dl-warn in Night for the status dots, and the whole
 * suite stays green while the masthead and the "Translated" heading fall
 * under AA. That is a live risk precisely because these tokens are shared —
 * every one of them is tuned somewhere else on the page for a different job.
 *
 * Grounds are resolved by ./dl-colour, the same cascade emulator the
 * class-driven sweep uses — jsdom has no cascade, so an assumed ground would
 * be measuring a wall that is not there.
 *
 * ONE floor, 4.5:1, for every leaf including the two display-size ones
 * (`Klein.` and the empty state's headline). Both clear it comfortably today,
 * so holding them to the normal-text floor costs nothing and spares this
 * guard a `clamp()` parser it would otherwise need to tell 104px from 11px.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";
import { AA, contrast, describeEl, groundOf, over, resolve } from "./dl-colour";

/** Text a reader sees, painted by this element's OWN inline `color`. */
function inlineInkLeaves(root: Element) {
  return Array.from(root.querySelectorAll<HTMLElement>(".dl-root [style]")).filter(
    (el) =>
      el.style.color &&
      Array.from(el.childNodes).some(
        (n) => n.nodeType === 3 && (n.textContent ?? "").trim().length > 0,
      ),
  );
}

const label = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();

describe.each(["light", "dark"] as const)(
  "design-language (%s) — ink written into the markup clears AA on its real ground",
  (theme) => {
    const mount = () => render(<DesignLanguageClient initialTheme={theme} />).container;

    it("reaches the leaves no other contrast guard measures — an empty sweep would pass vacuously", () => {
      const leaves = inlineInkLeaves(mount());
      expect(leaves.length).toBeGreaterThan(8);

      // Name the ones the class-driven sweep filters out and the three
      // subtree guards never see. If a refactor moves any of them onto a
      // class, this list is how we learn — not by silently measuring less.
      const seen = leaves.map(label);
      for (const text of ["Kept", "Translated", "Killed", "RIPPLE — VISUAL LANGUAGE V2.1"]) {
        expect({ text, found: seen.includes(text) }).toEqual({ text, found: true });
      }
      // The toggle label the ACTIVE-fill guard cannot reach.
      expect(seen).toContain(theme === "dark" ? "Day" : "Night");
    });

    it("reads every one of them against the surface really beneath it", () => {
      const failures: string[] = [];
      for (const el of inlineInkLeaves(mount())) {
        const ink = resolve(el.style.color, theme, el);
        // A colour this module cannot read is not a pass — it is a paint
        // nobody measured, which is the whole defect class above.
        expect({ at: describeEl(el), ink: el.style.color, read: ink !== null }).toEqual({
          at: describeEl(el),
          ink: el.style.color,
          read: true,
        });
        const ground = groundOf(el, theme);
        const painted = ink!.a >= 1 ? ink!.rgb : over(ink!.rgb, ink!.a, ground);
        const ratio = contrast(painted, ground);
        if (ratio < AA) {
          failures.push(`${describeEl(el)} "${label(el).slice(0, 40)}" — ${ratio.toFixed(2)}:1`);
        }
      }
      expect(failures).toEqual([]);
    });
  },
);
