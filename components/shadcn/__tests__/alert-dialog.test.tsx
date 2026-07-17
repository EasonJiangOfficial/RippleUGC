// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/shadcn/alert-dialog"

/**
 * AlertDialogAction renders its OWN button (bypassing the app Button), so its
 * variant must be explicit: a confirm action stays primary, but a destructive
 * confirm (Delete/Remove/Disconnect…) must carry the semantic red/danger token
 * — never the default blue. G2 regression: a variant-less Action rendered blue
 * for destructive confirmations.
 */
function renderAction(label: string, node: React.ReactNode) {
  return render(
    <AlertDialog defaultOpen>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Are you sure?</AlertDialogTitle>
          <AlertDialogDescription>Confirm the action.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>{node}</AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

describe("AlertDialogAction — variant", () => {
  it("defaults to the primary (non-destructive) button token", () => {
    renderAction("Confirm", <AlertDialogAction>Confirm</AlertDialogAction>)
    const btn = screen.getByRole("button", { name: "Confirm" })
    expect(btn.className).toContain("bg-primary")
    expect(btn.className).not.toContain("bg-destructive")
  })

  it("renders the semantic destructive (red/danger) token when variant='destructive'", () => {
    renderAction(
      "Delete",
      <AlertDialogAction variant="destructive">Delete</AlertDialogAction>
    )
    const btn = screen.getByRole("button", { name: "Delete" })
    // Must be the danger token, NOT the default blue primary.
    expect(btn.className).toContain("bg-destructive")
    expect(btn.className).toContain("text-destructive-foreground")
    expect(btn.className).not.toContain("bg-primary")
  })
})
