// @vitest-environment jsdom
/**
 * THE THREE THINGS THAT MUST NOT ROT WHEN THE LOADER IS REDESIGNED AGAIN.
 *
 * The loading mark has now been replaced twice. Both times the risk was not
 * that the new animation looked bad — it is that a component with 148 importing
 * files quietly loses a prop, quietly stops honouring reduce, or quietly picks
 * up the one idiom the whole redesign exists to retire. None of those show up
 * in a screenshot.
 *
 *   1. `animate-spin` (and its hand-rolled equivalents) stay banned HERE.
 *      app/__tests__/boot-path-ripple-loader.test.tsx bans the class across
 *      the repo; this file bans the BEHAVIOUR in the shared component itself,
 *      which is the file a future redesign actually edits.
 *   2. `prefers-reduced-motion` is honoured, in CSS that ships in the markup
 *      so it holds before hydration, and it names every animated class the
 *      component emits — a new class that forgets to join the list is exactly
 *      how reduce dies silently.
 *   3. The public API surface is intact. Not "a sample of props works" —
 *      every prop NAME used at every real call site in the repo is read off
 *      disk and checked against the props the component declares, and every
 *      declared prop is proved to have an observable effect.
 *
 * Each assertion here was proved by breaking it: the prop-name scan fails when
 * `size` is dropped from the interface, the reduce assertions fail when the
 * @media block is deleted, and the animate-spin assertions fail when the class
 * is put back on the mark. See the commit message for the failing output.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"

import type * as React from "react"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"

import {
  ANIMATED_CLASSES,
  PANEL_PX,
  R0,
  RINGS,
  RippleLoader,
  strokePx,
} from "@/components/shadcn/ripple-loader"

const REPO_ROOT = path.resolve(process.cwd())
const LOADER_SRC = path.join(REPO_ROOT, "components/shadcn/ripple-loader.tsx")
const SCAN_ROOTS = ["app", "components", "lib", "e2e"]
const EXCLUDED_DIR_SEGMENTS = new Set(["node_modules", ".next", ".claude", "__tests__"])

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

beforeEach(() => setReducedMotion(false))
afterEach(() => setReducedMotion(false))

function listSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    if (EXCLUDED_DIR_SEGMENTS.has(entry)) continue
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...listSourceFiles(full))
    else if (/\.tsx$/.test(entry)) out.push(full)
  }
  return out
}

const ALL_TSX = SCAN_ROOTS.flatMap((root) => listSourceFiles(path.join(REPO_ROOT, root)))

/** Every prop name written on a <RippleLoader> anywhere in the repo. */
function propNamesAtCallSites(): { names: Set<string>; sites: number } {
  const names = new Set<string>()
  let sites = 0
  for (const file of ALL_TSX) {
    const source = readFileSync(file, "utf8")
    // `[^<>]` so the match cannot run past the tag into unrelated code, but
    // newlines ARE allowed: 16 of the call sites spread their props over
    // several lines, and a single-line regex silently skips every one.
    for (const m of source.matchAll(/<RippleLoader\b([^<>]*?)\/>/g)) {
      sites += 1
      // Take the valued props first and BLANK them, so words inside a label
      // string ("Setting things up…") are never mistaken for prop names.
      // Whatever bare identifiers survive are boolean shorthand (`hideLabel`).
      const bare = m[1].replace(
        /([a-zA-Z][a-zA-Z0-9]*)\s*=\s*(?:"[^"]*"|'[^']*'|\{(?:[^{}]|\{[^{}]*\})*\})/g,
        (_full, name: string) => {
          names.add(name)
          return " "
        }
      )
      for (const word of bare.matchAll(/[a-zA-Z][a-zA-Z0-9]*/g)) names.add(word[0])
    }
  }
  return { names, sites }
}

/** The prop names the component declares, read off its own source. */
function declaredPropNames(): Set<string> {
  const source = readFileSync(LOADER_SRC, "utf8")
  const block = source.match(/interface RippleLoaderProps \{([\s\S]*?)\n\}/)
  expect(block, "RippleLoaderProps interface not found").not.toBeNull()
  const names = new Set<string>()
  for (const m of block![1].matchAll(/^\s{2}([a-zA-Z][a-zA-Z0-9]*)\??:/gm)) names.add(m[1])
  return names
}

/* ── 1. the banned idiom ─────────────────────────────────────────────────── */

describe("GUARD 1 — animate-spin stays banned in the shared loading mark", () => {
  it("the component source contains no spin idiom at all", () => {
    const source = readFileSync(LOADER_SRC, "utf8")
    expect(source).not.toMatch(/animate-spin/)
    // the hand-rolled equivalents the same redesign retired
    expect(source).not.toMatch(/border-t-blue-\d/)
    expect(source).not.toMatch(/\brotate\s*\(/)
    expect(source).not.toMatch(/@keyframes\s+\w*spin/i)
  })

  it("neither variant renders a spinning element or ships a rotation keyframe", () => {
    for (const el of [
      <RippleLoader key="i" variant="inline" />,
      <RippleLoader key="d" variant="drop" className="absolute" />,
    ]) {
      const { container, unmount } = render(el)
      expect(container.querySelector(".animate-spin")).toBeNull()
      const css = container.querySelector("style")?.textContent ?? ""
      expect(css).not.toMatch(/rotate\(/)
      expect(css).not.toMatch(/animate-spin/)
      unmount()
    }
  })
})

/* ── 2. reduced motion ───────────────────────────────────────────────────── */

describe("GUARD 2 — prefers-reduced-motion is honoured", () => {
  it("the reduce rule ships in the markup, so it holds before hydration", () => {
    const { container } = render(<RippleLoader variant="inline" />)
    const css = container.querySelector("style")?.textContent ?? ""
    expect(css).toContain("@media (prefers-reduced-motion: reduce)")
  })

  it("it names EVERY animated class the component emits, in both variants", () => {
    for (const el of [
      <RippleLoader key="i" variant="inline" />,
      <RippleLoader key="d" variant="drop" className="absolute" />,
    ]) {
      const { container, unmount } = render(el)
      const css = container.querySelector("style")?.textContent ?? ""

      const used = new Set<string>()
      for (const node of Array.from(container.querySelectorAll("[class]"))) {
        for (const c of String(node.className).split(/\s+/)) {
          if (c.startsWith("rp-")) used.add(c)
        }
      }
      expect(used.size).toBeGreaterThan(0)
      for (const c of used) {
        expect(ANIMATED_CLASSES as readonly string[]).toContain(c)
        expect(css).toContain(`.${c}{animation:none !important`)
      }
      unmount()
    }
  })

  it("reduce leaves a real indicator behind, not an empty slot", () => {
    setReducedMotion(true)
    render(<RippleLoader hideLabel size={24} />)
    expect(screen.getByTestId("ripple-still")).toBeInTheDocument()
    expect(screen.getAllByTestId("ripple-crest")).toHaveLength(RINGS)
  })
})

/* ── 3. the public API ───────────────────────────────────────────────────── */

describe("GUARD 3 — the public API surface is intact", () => {
  const GUARDED_PROPS = ["variant", "label", "className", "bounded", "hideLabel", "color", "size"]

  it("the scan actually found the call sites (an empty scan proves nothing)", () => {
    const { sites } = propNamesAtCallSites()
    expect(ALL_TSX.length).toBeGreaterThan(500)
    expect(sites).toBeGreaterThan(200)
  })

  it("every prop written at a real call site is declared by the component", () => {
    const { names } = propNamesAtCallSites()
    // `key` is React's, not ours.
    const used = [...names].filter((n) => n !== "key").sort()
    const declared = declaredPropNames()
    expect([...declared].sort()).toEqual([...GUARDED_PROPS].sort())
    expect(used.filter((n) => !declared.has(n))).toEqual([])
  })

  it("every declared prop is actually exercised, so none is quietly dead", () => {
    const { names } = propNamesAtCallSites()
    // `bounded` is the explicit escape hatch from the className heuristic.
    // No app call site needs it today (they all pass className="absolute"),
    // so it is exercised by the loader's own suite instead — named here
    // rather than silently tolerated, so a SECOND unused prop still fails.
    const TEST_ONLY = new Set(["bounded"])
    expect(GUARDED_PROPS.filter((p) => !names.has(p) && !TEST_ONLY.has(p))).toEqual([])
  })

  it("variant selects the mark's home: inline in flow, drop as a full gate", () => {
    const inline = render(<RippleLoader variant="inline" />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-variant", "inline")
    inline.unmount()
    render(<RippleLoader variant="drop" className="absolute" />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-variant", "drop")
  })

  it("variant defaults to inline (28 call sites and the Spinner wrapper rely on it)", () => {
    render(<RippleLoader />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-variant", "inline")
  })

  it("label defaults to LOADING and is both the caption and the accessible name", () => {
    const def = render(<RippleLoader />)
    expect(screen.getByText("LOADING")).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveAttribute("aria-label", "LOADING")
    def.unmount()
    render(<RippleLoader label="SAVING" />)
    expect(screen.getByText("SAVING")).toBeInTheDocument()
    expect(screen.getByRole("status")).toHaveAttribute("aria-label", "SAVING")
  })

  it("className reaches the root of both variants", () => {
    const inline = render(<RippleLoader variant="inline" className="mr-2" />)
    expect(screen.getByTestId("ripple-loader").className).toContain("mr-2")
    inline.unmount()
    render(<RippleLoader variant="drop" className="absolute" />)
    expect(screen.getByTestId("ripple-loader").className).toContain("absolute")
  })

  it("bounded forces in-tree mode; without it a drop is managed by the overlay", () => {
    const forced = render(<RippleLoader variant="drop" bounded />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-managed", "false")
    forced.unmount()
    render(<RippleLoader variant="drop" />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-managed", "true")
  })

  it("hideLabel drops the caption and the role, in both variants", () => {
    const inline = render(<RippleLoader variant="inline" hideLabel label="SAVING" />)
    expect(screen.queryByText("SAVING")).toBeNull()
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("aria-hidden", "true")
    inline.unmount()
    render(<RippleLoader variant="drop" className="absolute" hideLabel label="SAVING" />)
    expect(screen.queryByText("SAVING")).toBeNull()
  })

  it("color=current swaps the brand token for currentColor throughout the mark", () => {
    const { container } = render(<RippleLoader variant="inline" color="current" hideLabel />)
    expect(container.innerHTML).toMatch(/currentcolor/i)
    for (const ring of screen.getAllByTestId("ripple-crest")) {
      expect(ring.style.borderColor).toMatch(/currentcolor/i)
    }
  })

  it("color defaults to primary and every colour comes from a token, never a hex", () => {
    const { container } = render(<RippleLoader variant="inline" hideLabel />)
    for (const ring of screen.getAllByTestId("ripple-crest")) {
      expect(ring.style.borderColor).toContain("var(--color-primary)")
    }
    // A hardcoded hex is a bug even when it looks right in one theme.
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{3,8}\b/i)
  })

  it("size sets a real layout box at every size the app asks for", () => {
    // Every distinct `size=` literal at a real call site, plus the default.
    for (const px of [10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 64]) {
      const { unmount } = render(<RippleLoader variant="inline" size={px} hideLabel />)
      const mark = screen.getByTestId("ripple-mark")
      expect(mark).toHaveStyle({ width: `${px}px`, height: `${px}px` })
      expect(mark.style.transform).toBe("")
      // …and the DRAWING re-resolves with it rather than one fixed mark being
      // scaled down. A transform:scale(12/96) would carry a 0.17px hairline;
      // these floors are why 12px is still a legible ring.
      const { birth, rim } = strokePx(px)
      expect(rim).toBeGreaterThanOrEqual(1)
      expect(birth).toBeGreaterThan(rim)
      // the newborn crest is a solid disc (the drop's footprint), never a
      // hollow ring and never a clamped square: its two border walls meet
      // exactly in the middle of its own diameter
      expect(2 * birth).toBeCloseTo(R0 * px, 6)
      for (const ring of screen.getAllByTestId("ripple-crest")) {
        expect(ring.style.getPropertyValue("--rp-w0")).toBe(`${birth}px`)
        expect(ring.style.getPropertyValue("--rp-w1")).toBe(`${rim}px`)
      }
      unmount()
    }
  })

  it("the drop gate always paints the panel-size mark, whatever size is passed", () => {
    render(<RippleLoader variant="drop" className="absolute" size={12} />)
    expect(screen.getByTestId("ripple-mark")).toHaveStyle({
      width: `${PANEL_PX}px`,
      height: `${PANEL_PX}px`,
    })
  })
})

/* ── 4. the route-level loading surfaces ─────────────────────────────────── */

/**
 * "Same with the other loading animations" — the owner's second line.
 *
 * These five files ARE the other loading animations, and the split between
 * them is deliberate, so it is pinned here rather than left to be re-derived:
 *
 *  - app/loading.tsx is the ROOT fallback: an unbounded `variant="drop"`, so
 *    it delegates to the body-mounted water overlay. That is "the realistic
 *    ripple page switching on" the owner explicitly excluded. It must STAY
 *    managed — converting it would delete the effect they like.
 *  - the four segment fallbacks are bounded (`className="absolute"`), which
 *    is the faint pale circle the owner called out. They now paint the mark.
 *
 * A soft navigation could not be used to photograph these: Next prefetches
 * the segment, so the loading boundary never renders, and stalling the
 * prefetch stops the navigation from committing at all. Rendering the module
 * is the honest check — it is the same component tree either way.
 */
describe("GUARD 4 — every route-level loading.tsx paints the right thing", () => {
  // Static imports: a template-literal dynamic import makes vite guess at the
  // module graph, and a route that silently failed to resolve would look like
  // a passing test.
  const BOUNDED_ROUTES: [string, () => Promise<{ default: React.ComponentType }>][] = [
    ["app/dashboard/loading.tsx", () => import("@/app/dashboard/loading")],
    ["app/campaigns/loading.tsx", () => import("@/app/campaigns/loading")],
    ["app/campaigns/[id]/loading.tsx", () => import("@/app/campaigns/[id]/loading")],
    ["app/posts/create/loading.tsx", () => import("@/app/posts/create/loading")],
  ]

  it("the root fallback stays MANAGED — the page-reveal the owner kept", async () => {
    const Root = (await import("@/app/loading")).default
    render(<Root />)
    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-variant", "drop")
    expect(loader).toHaveAttribute("data-managed", "true")
    // managed means the animation lives in the overlay, not in this tree
    expect(loader.querySelector('[data-testid="ripple-mark"]')).toBeNull()
  })

  it.each(BOUNDED_ROUTES)("%s paints the panel mark in-tree", async (_name, load) => {
    const Loading = (await load()).default
    render(<Loading />)
    const loader = screen.getByTestId("ripple-loader")
    expect(loader).toHaveAttribute("data-managed", "false")
    expect(screen.getByTestId("ripple-mark")).toHaveStyle({
      width: `${PANEL_PX}px`,
      height: `${PANEL_PX}px`,
    })
    expect(screen.getAllByTestId("ripple-crest")).toHaveLength(RINGS)
    expect(screen.getByText("LOADING")).toBeInTheDocument()
  })

  it("Spinner is not a second visual — it is the same mark in a fixed box", async () => {
    const { Spinner } = await import("@/components/ui/Spinner")
    render(<Spinner size="lg" />)
    expect(screen.getByTestId("ripple-loader")).toHaveAttribute("data-variant", "inline")
    expect(screen.getByTestId("ripple-mark")).toHaveStyle({ width: "48px", height: "48px" })
  })
})
