// @vitest-environment jsdom
import fs from "node:fs"
import path from "node:path"

import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"

import { Button } from "@/components/shadcn/button"
import { Card } from "@/components/shadcn/card"
import { Checkbox } from "@/components/shadcn/checkbox"
import { Input } from "@/components/shadcn/input"
import { RadioGroup, RadioGroupItem } from "@/components/shadcn/radio-group"
import { Switch } from "@/components/shadcn/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/shadcn/tabs"
import { Textarea } from "@/components/shadcn/textarea"
import { Toggle } from "@/components/shadcn/toggle"

/**
 * RIPPLE x LINEAR redesign (docs/design/RIPPLE-LINEAR-SPEC.md).
 *
 * Two guards the kit could not hold without a test:
 *
 *  1. A visible KEYBOARD FOCUS state on every interactive primitive. This is
 *     an accessibility floor, not a style choice, and it is invisible in a
 *     screenshot, so nothing else catches its removal.
 *
 *  2. No Tailwind opacity modifier on a var-backed theme colour. Tailwind
 *     3.4 cannot resolve `bg-primary/90` when `primary` is `var(--primary)`:
 *     it emits NOTHING, silently. That is how this kit shipped with dead
 *     button hovers, an invisible progress track, invisible skeletons and a
 *     borderless destructive alert. color-mix() is the replacement.
 */

const ACCENT_RING = "focus-visible:ring-ring"

describe("every interactive primitive has a blue keyboard focus ring", () => {
  it.each([
    ["button/default", <Button key="a">Go</Button>, "button"],
    ["button/outline", <Button key="b" variant="outline">Go</Button>, "button"],
    ["button/ghost", <Button key="c" variant="ghost">Go</Button>, "button"],
    ["button/destructive", <Button key="d" variant="destructive">Go</Button>, "button"],
    ["input", <Input key="e" aria-label="f" />, "textbox"],
    ["textarea", <Textarea key="f" aria-label="f" />, "textbox"],
    ["checkbox", <Checkbox key="g" aria-label="f" />, "checkbox"],
    ["switch", <Switch key="h" aria-label="f" />, "switch"],
    ["toggle", <Toggle key="i" aria-label="f" />, "button"],
  ])("%s", (_name, node, role) => {
    const { unmount } = render(node as React.ReactElement)
    expect(screen.getAllByRole(role)[0].className).toContain(ACCENT_RING)
    unmount()
  })

  it("radio item", () => {
    render(
      <RadioGroup>
        <RadioGroupItem value="a" aria-label="r" />
      </RadioGroup>
    )
    expect(screen.getByRole("radio").className).toContain(ACCENT_RING)
  })

  it("tabs trigger", () => {
    render(
      <Tabs defaultValue="a">
        <TabsList>
          <TabsTrigger value="a">A</TabsTrigger>
        </TabsList>
      </Tabs>
    )
    expect(screen.getByRole("tab").className).toContain(ACCENT_RING)
  })
})

describe("Button asChild still slots onto exactly one child", () => {
  // The redesign added a `loading` slot to Button. Rendering it as
  // `{loader}{children}` gave Slot TWO children even when loading was false,
  // and Radix throws "Slot failed to slot onto its children" — an error
  // boundary on every <Button asChild> in the app.
  it("renders an anchor child without throwing", () => {
    render(
      <Button asChild>
        <a href="/planner">Open planner</a>
      </Button>
    )
    const link = screen.getByRole("link", { name: "Open planner" })
    expect(link.className).toContain("bg-primary")
  })

  it("ignores `loading` under asChild rather than injecting a second child", () => {
    render(
      <Button asChild loading>
        <a href="/planner">Still one child</a>
      </Button>
    )
    expect(screen.getByRole("link", { name: "Still one child" })).toBeTruthy()
  })
})

describe("elevation comes from hairlines, not shadows (spec 5)", () => {
  it("a Card has a border and no drop shadow", () => {
    render(<Card data-testid="c">x</Card>)
    const card = screen.getByTestId("c")
    expect(card.className).toContain("border")
    expect(card.className).not.toMatch(/(^|\s)shadow(-|\s|$)/)
  })

  it("a Button carries no shadow", () => {
    render(<Button>Go</Button>)
    expect(screen.getByRole("button").className).not.toMatch(
      /(^|\s)shadow(-|\s|$)/
    )
  })
})

describe("no opacity modifier on a var-backed theme colour", () => {
  // `black`/`white` are literal colours, so `bg-black/50` DOES compile — the
  // scrim on the modal overlays is allowed to use it.
  const THEME_COLORS = [
    "primary",
    "secondary",
    "muted",
    "accent",
    "destructive",
    "popover",
    "card",
    "background",
    "foreground",
    "border",
    "input",
    "ring",
  ].join("|")
  const DEAD = new RegExp(
    `\\b(?:bg|text|border|ring|fill|stroke|from|via|to|divide|outline|shadow|placeholder|caret|accent|decoration)-(?:${THEME_COLORS})(?:-foreground)?\\/\\d`,
    "g"
  )

  const dir = path.join(process.cwd(), "components", "shadcn")
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".tsx") || f.endsWith(".ts"))

  it.each(files)("%s", (file) => {
    const source = fs.readFileSync(path.join(dir, file), "utf8")
    // Strip block comments: the redesign notes quote the dead classes on
    // purpose so the next reader knows why they are gone.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
    expect(code.match(DEAD) ?? []).toEqual([])
  })
})
