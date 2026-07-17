// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"

import { Button } from "@/components/shadcn/button"
import { Input } from "@/components/shadcn/input"
import {
  Table,
  TableBody,
  TableCell,
  TableRow,
} from "@/components/shadcn/table"

describe("compact density variants (plan §1)", () => {
  it("default control height is 36px (h-9) for button and input", () => {
    render(<Button>Go</Button>)
    expect(screen.getByRole("button", { name: "Go" })).toHaveClass("h-9")

    render(<Input aria-label="field" />)
    expect(screen.getByLabelText("field")).toHaveClass("h-9")
  })

  it("compact button is 32px (h-8) and touch button is 44px (h-11)", () => {
    render(<Button size="compact">c</Button>)
    expect(screen.getByRole("button", { name: "c" })).toHaveClass("h-8")

    render(<Button size="touch">t</Button>)
    expect(screen.getByRole("button", { name: "t" })).toHaveClass("h-11")
  })

  it("dense table rows are 32px (h-8); default rows are not", () => {
    const { unmount } = render(
      <Table dense>
        <TableBody>
          <TableRow data-testid="dense-row">
            <TableCell>x</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    )
    expect(screen.getByTestId("dense-row")).toHaveClass("h-8")
    unmount()

    render(
      <Table>
        <TableBody>
          <TableRow data-testid="default-row">
            <TableCell>x</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    )
    expect(screen.getByTestId("default-row")).not.toHaveClass("h-8")
  })
})
