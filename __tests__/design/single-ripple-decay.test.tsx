// @vitest-environment jsdom
/**
 * One check for the loader candidate: the props other code depends on keep
 * working, the reduced-motion branch is a real mark rather than an empty span,
 * and no colour is hardcoded.
 */
import fs from "node:fs"
import path from "node:path"

import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

import { SingleRippleDecay } from "@/components/shadcn/single-ripple-decay"

const SRC = path.join(process.cwd(), "components/shadcn/single-ripple-decay.tsx")

function setReducedMotion(reduced: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: reduced && query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  )
}

describe("SingleRippleDecay", () => {
  it("keeps the API 260 call sites rely on", () => {
    setReducedMotion(false)
    const { rerender } = render(<SingleRippleDecay />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-variant", "inline")
    expect(screen.getByRole("status")).toHaveAttribute("aria-label", "LOADING")
    expect(screen.getByText("LOADING")).toBeInTheDocument()

    rerender(<SingleRippleDecay size={48} color="current" hideLabel label="SAVING" />)
    expect(screen.queryByText("SAVING")).not.toBeInTheDocument()
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("aria-hidden", "true")

    rerender(<SingleRippleDecay variant="drop" className="absolute" />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-managed", "false")
  })

  it("reduced motion still paints a mark, and paints no animation", () => {
    setReducedMotion(true)
    render(<SingleRippleDecay hideLabel />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-reduced", "true")
    // A real frozen frame, not an empty span: both packets plus the impact point.
    expect(screen.getByTestId("ripple-still")).toBeInTheDocument()
    expect(screen.getAllByTestId("ripple-crest")).toHaveLength(2)
    expect(screen.queryByTestId("ripple-drop")).not.toBeInTheDocument()
  })

  it("takes every colour from a token and never spins", () => {
    const src = fs.readFileSync(SRC, "utf8")
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(src).not.toMatch(/\brgba?\(/)
    expect(src).not.toContain("animate-spin")
    // Tailwind 3.4 compiles bg-[var(--x)]/NN to zero CSS.
    expect(src).not.toMatch(/\[var\(--[a-z0-9-]+\)\]\/\d/)
    expect(src).toContain("@media (prefers-reduced-motion: reduce)")
  })
})
