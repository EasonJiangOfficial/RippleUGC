// @vitest-environment jsdom
/**
 * E2 — a reduced-motion user must still SEE that something is loading.
 *
 * The inline loader's reduced-motion branch dropped every animated element and
 * fell back to the text caption alone. With `hideLabel` — which every migrated
 * `Spinner` and every `Button isLoading` passes — that caption is suppressed
 * too, so the branch rendered a completely EMPTY span. Once the media query
 * resolved after mount, the page's only loading indicator vanished and left a
 * blank area (reproduced on the portfolio editor, whose PortfolioEditView
 * passes hideLabel). App-wide, not one page: a regression from #1175/#1179.
 *
 * "Reduce motion" means no motion, not no indicator. The fallback is now a
 * static, unanimated ripple glyph that renders in BOTH hideLabel modes.
 *
 * On the accessibility half of the review's claim, see the assertions at the
 * bottom: `hideLabel` deliberately keeps `aria-hidden`, because this loader is
 * mounted INSIDE controls that already carry their own accessible name.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

import { RippleLoader } from "@/components/shadcn/ripple-loader"

function setReducedMotion(matches: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia
}

beforeEach(() => setReducedMotion(true))
afterEach(() => setReducedMotion(false))

describe("inline loader under prefers-reduced-motion", () => {
  it("renders a visible static indicator when the label is hidden", () => {
    render(<RippleLoader hideLabel />)

    const fade = screen.getByTestId("ripple-fade")
    expect(fade).toHaveAttribute("data-reduced", "true")

    // The whole point: SOMETHING is painted.
    const still = screen.getByTestId("ripple-still")
    expect(still).not.toBeNull()
    expect(fade).toContainElement(still)

    // …and it is genuinely static — no animationName on the glyph.
    expect(still.getAttribute("style") ?? "").not.toMatch(/animation-name|animationName/i)
    expect(still.querySelectorAll("[style*='animation-name']")).toHaveLength(0)
  })

  it("renders the same static indicator alongside the caption when the label shows", () => {
    render(<RippleLoader label="LOADING" />)
    expect(screen.getByTestId("ripple-still")).not.toBeNull()
    expect(screen.getByText("LOADING")).not.toBeNull()
  })

  it("drops every animated ripple element", () => {
    render(<RippleLoader hideLabel />)
    expect(screen.queryByTestId("ripple-drop")).toBeNull()
    expect(screen.queryByTestId("ripple-splash")).toBeNull()
    expect(screen.queryByTestId("ripple-crest")).toBeNull()
  })

  it("scales the static indicator with `size`, like the animated one", () => {
    const { container } = render(<RippleLoader hideLabel size={36} />)
    const still = container.querySelector<HTMLElement>('[data-testid="ripple-still"]')!
    expect(still.style.transform).toMatch(/scale\(2\)/)
  })

  it("uses currentColor when color='current' so it stays visible on any button", () => {
    const { container } = render(<RippleLoader hideLabel color="current" />)
    const still = container.querySelector<HTMLElement>('[data-testid="ripple-still"]')!
    // jsdom lower-cases the keyword when it reserializes the style attribute.
    expect(still.outerHTML).toMatch(/currentcolor/i)
  })
})

describe("accessibility contract is unchanged by the fix", () => {
  it("keeps hideLabel out of the accessibility tree (it sits inside a named control)", () => {
    // NOT a defect: role=status + aria-label on a descendant of a <Button> is
    // pulled into that button's computed accessible name by the accname
    // "name from content" algorithm, turning "Remove" into "Loading Remove".
    // The surrounding control's own label is the accessible name; this glyph
    // is decorative. See components/shadcn/ripple-loader.tsx.
    render(<RippleLoader hideLabel />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("aria-hidden", "true")
    expect(screen.queryByRole("status")).toBeNull()
  })

  it("exposes role=status with the label when it stands alone", () => {
    render(<RippleLoader label="SAVING" />)
    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("role", "status")
    expect(loader).toHaveAttribute("aria-label", "SAVING")
  })
})

describe("without reduced motion nothing changes", () => {
  it("still renders the animated droplet and no static fallback", () => {
    setReducedMotion(false)
    render(<RippleLoader hideLabel />)
    expect(screen.getByTestId("ripple-drop")).not.toBeNull()
    expect(screen.queryByTestId("ripple-still")).toBeNull()
  })
})
