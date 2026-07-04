// @vitest-environment jsdom
/**
 * RippleField (TASK #192) — the CSP-safe pixel-grid ripple canvas used by the
 * auth pages.
 *
 * Locks the safety contract of the decorative field:
 *  1. It renders exactly one <canvas>, marked aria-hidden (purely decorative,
 *     invisible to AT).
 *  2. CSP: it never renders <script>, <iframe> or any element with a src/href
 *     pointing off-origin — the animation must be driven ONLY by this bundled
 *     module (script-src 'self' 'nonce-…' 'strict-dynamic' in middleware.ts
 *     would block anything else).
 *  3. jsdom has no 2D canvas context — the component must mount and unmount
 *     cleanly anyway (graceful degradation to the static themed background).
 *  4. className passthrough works (AuthShell positions it absolutely).
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { RippleField } from "@/components/auth/RippleField";

describe("RippleField", () => {
  it("renders a single decorative aria-hidden canvas", () => {
    const { container } = render(<RippleField />);
    const canvases = container.querySelectorAll("canvas");
    expect(canvases).toHaveLength(1);
    expect(canvases[0]).toHaveAttribute("aria-hidden", "true");
  });

  it("emits no script-executing or embedding elements (CSP safety)", () => {
    const { container } = render(<RippleField />);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector("object")).toBeNull();
    expect(container.querySelector("embed")).toBeNull();
    // Nothing references an external origin.
    for (const el of Array.from(container.querySelectorAll("[src], [href]"))) {
      const url = el.getAttribute("src") ?? el.getAttribute("href") ?? "";
      expect(url).not.toMatch(/^https?:\/\//);
    }
  });

  it("mounts and unmounts cleanly without a 2D context (jsdom)", () => {
    // jsdom's canvas.getContext returns null / throws "not implemented";
    // the component must degrade to its static background without crashing.
    const { unmount } = render(<RippleField />);
    expect(() => unmount()).not.toThrow();
  });

  it("passes className through to the canvas", () => {
    const { container } = render(<RippleField className="absolute inset-0" />);
    const canvas = container.querySelector("canvas");
    expect(canvas).toHaveClass("absolute");
    expect(canvas).toHaveClass("inset-0");
  });
});
