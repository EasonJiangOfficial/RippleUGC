/**
 * Icon colour is IDENTITY — the guard on the meaning-to-colour map.
 *
 * docs/design/NOTION-LAYER.md adds a family of `--icon-MEANING` tokens whose
 * job is the opposite of the accent cast's: a foreground STROKE rather than a
 * surface FILL. That difference is the whole reason this file exists next to
 * __tests__/design/accent-cast-contrast.test.ts rather than inside it. A cast
 * hue is held to a body floor of 1.5:1 because a full-bleed panel only has to
 * be visible; a 1.5px glyph has to be READ, so it is held to WCAG 1.4.11's
 * 3:1 for non-text content. --accent-marigold is the proof: a perfectly good
 * panel at 1.70:1 on the canvas, and an invisible dollar sign.
 *
 * Like the cast guard, the family is DISCOVERED from app/globals.css rather
 * than listed here. A hardcoded list can only guard what someone remembered
 * to add to it, so the token most likely to break a rule — a new one, added
 * later, by someone who did not read this file — is exactly the one it would
 * miss. That is not hypothetical: re-adding --accent-signal once left the cast
 * guard silent because "signal" was not in its array.
 *
 * Every assertion is a FLOOR. Pushing a hue further from its ground, or
 * further from the action blue, stays legal and silent.
 */
import { describe, it, expect } from "vitest"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

import {
  ICON_MEANINGS,
  ICON_MEANING_SCOPE,
  iconMeaningColor,
  iconMeaningTint,
} from "@/lib/design/icon-meaning"

const ROOT = join(__dirname, "..", "..")
const CSS = readFileSync(join(ROOT, "app", "globals.css"), "utf8")
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "")

function block(startMarker: string): Record<string, string> {
  const i = CSS.indexOf(startMarker)
  if (i < 0) throw new Error(`globals.css: cannot find block ${startMarker}`)
  const end = CSS.indexOf("\n  }", i)
  const body = stripComments(CSS.slice(i, end))
  const out: Record<string, string> = {}
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim()
  return out
}

const DAY = block("  :root,\n  .light {")
const NIGHT = block("  .dark {")

type RGB = readonly [number, number, number]

function parseHex(hex: string): RGB | null {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim())
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null
}

const srgb = (c: number) => {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
}
const luminance = ([r, g, b]: RGB) => 0.2126 * srgb(r) + 0.7152 * srgb(g) + 0.0722 * srgb(b)
const contrast = (a: RGB, b: RGB) => {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}
function lab([r, g, b]: RGB): [number, number, number] {
  const [R, G, B] = [srgb(r), srgb(g), srgb(b)]
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047
  const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B
  const Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883
  const t = (v: number) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116)
  return [116 * t(Y) - 16, 500 * (t(X) - t(Y)), 200 * (t(Y) - t(Z))]
}
const chroma = (c: RGB) => {
  const [, a, b] = lab(c)
  return Math.hypot(a, b)
}
/** CIE76 dE with the L* term dropped — the axis a HUE lives on. */
const chromaticDeltaE = (x: RGB, y: RGB) => {
  const [, a1, b1] = lab(x)
  const [, a2, b2] = lab(y)
  return Math.hypot(a1 - a2, b1 - b2)
}
const hueAngle = (c: RGB) => {
  const [, a, b] = lab(c)
  return ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360
}
const hueGap = (x: RGB, y: RGB) => {
  const d = Math.abs(hueAngle(x) - hueAngle(y))
  return Math.min(d, 360 - d)
}

function hex(theme: Record<string, string>, token: string, label: string): RGB {
  const raw = theme[token]
  if (raw === undefined) throw new Error(`${label}: token ${token} missing from globals.css`)
  const rgb = parseHex(raw)
  if (!rgb) throw new Error(`${label}: token ${token} is not a hex value (${raw})`)
  return rgb
}

/**
 * WCAG 1.4.11 non-text contrast. An icon is a graphical object, not text, so
 * 3:1 is the correct floor and 4.5 would be the wrong one — it would force
 * every hue dark enough to lose the chroma that makes it legible AS a colour,
 * which is the mirror failure the cast guard's header describes.
 */
const GLYPH_FLOOR = 3
/** It has to still be a COLOUR. Below this it is a grey with a hint. */
const CHROMA_FLOOR = 20
/** Separation from the ACTION blue, in the a*b* plane only. Same floor and
 *  same reasoning as the accent cast: a coloured icon must never make a
 *  non-interactive thing look pressable. */
const ACTION_SEPARATION_FLOOR = 38
/** Light-to-dark drift. The dark family is a re-lightening of the light one. */
const HUE_DRIFT_CEILING = 12
/** Money-green against success-green. See the describe block. */
const MONEY_SUCCESS_HUE_FLOOR = 15

/** Every ground an icon actually lands on: canvas, card, and the white top
 *  rung. A glyph that works on one and vanishes on another is still broken. */
const GROUNDS = ["--background", "--surface", "--surface-secondary"] as const

/**
 * Every `--icon-NAME` token actually DEFINED in a theme block, discovered
 * rather than listed. See the header for why this is not an array.
 */
function discoverIconFamily(theme: Record<string, string>): string[] {
  return Object.keys(theme)
    .filter((k) => k.startsWith("--icon-"))
    .sort()
}

const THEMES = [
  ["Day", DAY],
  ["Night", NIGHT],
] as const

describe("every icon colour is legible on every surface behind it, in both themes", () => {
  for (const [themeName, theme] of THEMES) {
    it(`${themeName} discovers at least one icon token`, () => {
      expect(discoverIconFamily(theme).length).toBeGreaterThan(0)
    })

    it(`${themeName} the discovered family is exactly the map's meanings`, () => {
      expect(discoverIconFamily(theme)).toEqual(
        [...ICON_MEANINGS].map((m) => `--icon-${m}`).sort()
      )
    })

    for (const token of discoverIconFamily(DAY)) {
      it(`${themeName} ${token} clears ${GLYPH_FLOOR}:1 on every ground`, () => {
        const glyph = hex(theme, token, `${themeName} ${token}`)
        for (const ground of GROUNDS) {
          const bg = hex(theme, ground, `${themeName} ${ground}`)
          expect(contrast(glyph, bg), `${themeName} ${token} on ${ground}`)
            .toBeGreaterThanOrEqual(GLYPH_FLOOR)
        }
      })

      it(`${themeName} ${token} is still a colour (C* >= ${CHROMA_FLOOR})`, () => {
        expect(chroma(hex(theme, token, `${themeName} ${token}`)))
          .toBeGreaterThanOrEqual(CHROMA_FLOOR)
      })

      /* The tile is a wash of the same hue, so the glyph sits on its own
         colour. That composite is the ground it is actually read against on
         a tiled surface, and it is a DIFFERENT number from the bare card. */
      it(`${themeName} ${token} clears ${GLYPH_FLOOR}:1 on its own 12% tile`, () => {
        const glyph = hex(theme, token, `${themeName} ${token}`)
        for (const ground of GROUNDS) {
          const bg = hex(theme, ground, `${themeName} ${ground}`)
          const tile = glyph.map((v, i) => Math.round(v * 0.12 + bg[i] * 0.88)) as unknown as RGB
          expect(contrast(glyph, tile), `${themeName} ${token} on its tile over ${ground}`)
            .toBeGreaterThanOrEqual(GLYPH_FLOOR)
        }
      })
    }
  }

  for (const meaning of ICON_MEANINGS) {
    it(`--icon-${meaning} keeps its hue across the theme flip (<= ${HUE_DRIFT_CEILING} deg)`, () => {
      const token = `--icon-${meaning}`
      expect(hueGap(hex(DAY, token, `Day ${token}`), hex(NIGHT, token, `Night ${token}`)))
        .toBeLessThanOrEqual(HUE_DRIFT_CEILING)
    })
  }
})

/**
 * Blue is still the only ACTION accent (NOTION-LAYER.md conflict 2), and this
 * family is the most exposed thing yet built to breaking that rule. "Pick a
 * nice colour for each meaning" walks straight into it: the first drafts of
 * `people` and `idea` were indigo #4b4fa6 and violet #7245c4, which measure
 * 26.9 and 23.6 from the action blue — inside --accent-signal's territory
 * (22.2), the hue that was deleted for reading as a giant primary button.
 *
 * They were moved to rose (70.9) and a magenta-leaning purple (43.2) because
 * this guard failed them, which is exactly the sequence a documented-only rule
 * does not produce.
 */
describe("no icon colour impersonates the action blue", () => {
  for (const [themeName, theme] of THEMES) {
    it(`${themeName} no icon hue equals --color-primary`, () => {
      const primary = theme["--color-primary"]
      for (const token of discoverIconFamily(theme)) {
        expect(theme[token], `${themeName} ${token}`).not.toBe(primary)
      }
    })

    it(`${themeName} no icon hue reads as the action blue (>= ${ACTION_SEPARATION_FLOOR} in hue alone)`, () => {
      const action = hex(theme, "--color-primary", `${themeName} --color-primary`)
      const family = discoverIconFamily(theme)
      expect(family.length, `${themeName}: discovered no icon tokens at all`).toBeGreaterThan(0)
      for (const token of family) {
        expect(
          chromaticDeltaE(hex(theme, token, `${themeName} ${token}`), action),
          `${themeName} ${token} vs the action blue`
        ).toBeGreaterThanOrEqual(ACTION_SEPARATION_FLOOR)
      }
    })
  }
})

/**
 * MONEY IS GREEN, AND IT IS NOT THE SUCCESS GREEN.
 *
 * The owner asked for green money twice. The accent cast has no green on
 * purpose — green is the semantic success colour — so granting the request
 * creates a collision that has to be resolved rather than hoped away.
 *
 * Resolved two ways, and both are held here. By HUE: --color-success is a
 * FOREST green (147.4 deg light, 143.2 dark), --icon-money is an EMERALD
 * (166.8, 168.2). Side by side they read as two different greens rather than
 * one green doing two jobs. By JOB, which is a rule rather than a number:
 * success is a STATE and wears a badge, a dot or a status word; money is a
 * SUBJECT and wears the icon beside a money label.
 *
 * The floor is 15 degrees, not the 38 used against the action blue, and the
 * difference is deliberate. 38 in the a*b* plane says "these are different
 * COLOURS" — the right question for blue, where the whole point is that money
 * must not look clickable. Two greens cannot pass it and should not have to:
 * the question here is "are these distinguishable greens", which is a hue-angle
 * question. Demanding 38 would push money out of green entirely and lose the
 * owner's request to a rule.
 */
describe("money-green and success-green stay distinguishable", () => {
  for (const [themeName, theme] of THEMES) {
    it(`${themeName} --icon-money sits >= ${MONEY_SUCCESS_HUE_FLOOR} deg from --color-success`, () => {
      const money = hex(theme, "--icon-money", `${themeName} --icon-money`)
      const success = hex(theme, "--color-success", `${themeName} --color-success`)
      expect(hueGap(money, success)).toBeGreaterThanOrEqual(MONEY_SUCCESS_HUE_FLOOR)
    })

    it(`${themeName} --icon-money is a green at all`, () => {
      /* Between yellow-green and cyan. A "money" token that drifted blue
         would pass the separation test above by being a different colour
         entirely, which is not the failure this pair is guarding. */
      const h = hueAngle(hex(theme, "--icon-money", `${themeName} --icon-money`))
      expect(h, `${themeName} --icon-money hue angle`).toBeGreaterThan(120)
      expect(h, `${themeName} --icon-money hue angle`).toBeLessThan(200)
    })
  }
})

/**
 * The map is the SINGLE SOURCE. A call site names a MEANING, never a hue.
 *
 * This is the guard that keeps the system a system. Everything above stops a
 * BAD colour getting in; this one stops two hundred GOOD colours getting in
 * one file at a time, which is the failure that makes coloured icons worse
 * than the grey they replaced.
 */
describe("the meaning-to-colour map is the only place that names a hue", () => {
  const SOURCE_DIRS = ["app", "components", "lib"]
  const ALLOWED = new Set([
    "lib/design/icon-meaning.ts",
    "app/globals.css",
  ])

  function walk(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(join(ROOT, dir))) {
      if (entry === "node_modules" || entry === ".next" || entry.startsWith(".")) continue
      const rel = `${dir}/${entry}`
      if (statSync(join(ROOT, rel)).isDirectory()) walk(rel, out)
      else if (/\.(ts|tsx|css)$/.test(entry)) out.push(rel)
    }
    return out
  }

  const FILES = SOURCE_DIRS.flatMap((d) => walk(d))

  it("finds source files to scan at all", () => {
    expect(FILES.length).toBeGreaterThan(100)
  })

  it("no call site hardcodes an --icon- token", () => {
    const offenders = FILES.filter(
      (f) => !ALLOWED.has(f) && /--icon-[a-z]/.test(readFileSync(join(ROOT, f), "utf8"))
    )
    expect(offenders, `these files must go through lib/design/icon-meaning.ts`).toEqual([])
  })

  it("every meaning documents what it covers", () => {
    for (const meaning of ICON_MEANINGS) {
      expect(ICON_MEANING_SCOPE[meaning], `scope for ${meaning}`).toBeTruthy()
    }
  })

  it("the helpers return tokens, not literals", () => {
    for (const meaning of ICON_MEANINGS) {
      expect(iconMeaningColor(meaning)).toBe(`var(--icon-${meaning})`)
      expect(iconMeaningTint(meaning)).toContain(`var(--icon-${meaning})`)
      expect(iconMeaningTint(meaning)).not.toMatch(/#[0-9a-f]{3,6}/i)
    }
  })
})
