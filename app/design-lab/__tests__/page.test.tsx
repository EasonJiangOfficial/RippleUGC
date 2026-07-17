// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"

import DesignLabPage from "@/app/design-lab/page"

describe("/design-lab", () => {
  it("renders both the light and dark theme panels", () => {
    render(<DesignLabPage />)

    expect(
      screen.getByRole("heading", { name: "Design Lab", level: 1 })
    ).toBeInTheDocument()

    // Each ThemePanel labels itself; both must be present.
    expect(screen.getByText("light theme")).toBeInTheDocument()
    expect(screen.getByText("dark theme")).toBeInTheDocument()
  })

  it("renders shadcn primitives in both panels (rendered twice)", () => {
    render(<DesignLabPage />)
    // A representative primitive from each panel — button label appears in
    // both the light and dark Showcase, so there must be at least two.
    expect(screen.getAllByRole("button", { name: "Default" }).length).toBe(2)
    // The compact-density section is present in both panels.
    expect(screen.getAllByText("Compact 32px").length).toBe(2)
  })

  it("renders both RippleLoader variants in each panel", () => {
    render(<DesignLabPage />)
    // inline (in section + inside a disabled button) + drop preview, per panel.
    const loaders = screen.getAllByTestId("ripple-loader")
    expect(loaders.length).toBeGreaterThanOrEqual(4)
    expect(loaders.some((n) => n.getAttribute("data-variant") === "drop")).toBe(true)
    expect(loaders.some((n) => n.getAttribute("data-variant") === "inline")).toBe(true)
  })
})
