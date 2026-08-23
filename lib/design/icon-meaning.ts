/**
 * Icon colour is IDENTITY — the meaning-to-colour map.
 *
 * See docs/design/NOTION-LAYER.md, "Icon colour is identity". This module is
 * the SINGLE SOURCE for that map and the only place in the app allowed to
 * name an `--icon-` token. A call site asks for a MEANING and is handed a
 * colour; it never asks for a hue.
 *
 * That indirection is the whole point. Two hundred individually-chosen icon
 * colours is worse than the grey it replaces, and the way you get there is
 * one call site at a time deciding that its dollar sign would look nicer in
 * a slightly different green. `__tests__/design/icon-meaning-colour.test.ts`
 * fails the build if any other file names an `--icon-` token.
 *
 * ONE COLOUR PER MEANING. Do not rotate hues for variety — a colour that
 * varies carries no information, and the spec bans decoration that carries
 * no information.
 *
 * NOT EVERY ICON GETS A COLOUR. Toolbar verbs (edit, delete, search, filter,
 * upload, close) and chrome stay `--text-muted`, and status icons keep the
 * semantic trio. Colouring every icon is the same as colouring none: the
 * colour only means something while most of the page is quiet.
 */

/** The meanings, in the order they appear on the design-lab harness. */
export const ICON_MEANINGS = [
  "money",
  "schedule",
  "people",
  "content",
  "performance",
  "idea",
  "brand",
] as const

export type IconMeaning = (typeof ICON_MEANINGS)[number]

/**
 * What each meaning covers, and what it deliberately does NOT. Read as
 * documentation and as the harness's captions; the guard asserts every
 * meaning has an entry.
 */
export const ICON_MEANING_SCOPE: Record<IconMeaning, string> = {
  money:
    "Payouts, revenue, earnings, balances, invoices, pricing, budget. NOT success — see the note below.",
  schedule:
    "Calendars, posting times, deadlines, queues, anything with a clock on it.",
  people:
    "Creators, members, roster, invites, assignment, audience-as-people.",
  content: "Videos, clips, drafts, posts, images — the thing being made.",
  performance:
    "Views, reach, engagement, trends, leaderboards, analytics that is not money.",
  idea: "Inspiration, AI assistance, suggestions, templates, anything generative.",
  brand: "Organisations, UGC deals, workspaces, the client side of the product.",
}

/**
 * The glyph colour. Foreground stroke, guarded to 3:1 (WCAG 1.4.11 non-text)
 * on the canvas, on a card and on white, in both themes.
 */
export function iconMeaningColor(meaning: IconMeaning): string {
  return `var(--icon-${meaning})`
}

/**
 * The tile fill behind the glyph — the Notion device. A wash of the same
 * hue, so the tile and the glyph are the same decision made once.
 *
 * `color-mix` rather than an opacity suffix: Tailwind 3.4 compiles
 * `bg-[var(--x)]` with a slash-opacity suffix to ZERO CSS, silently. This
 * repo already uses the color-mix form for its semantic plates.
 */
export function iconMeaningTint(meaning: IconMeaning, percent = 12): string {
  return `color-mix(in srgb, var(--icon-${meaning}) ${percent}%, transparent)`
}

/**
 * WHY MONEY IS NOT `--color-success`, restated where an author will hit it.
 *
 * Both are green. They are held apart by hue — forest #136c33 at 147.4 deg
 * versus emerald #06795b at 166.8 — and by JOB: success is a STATE and wears
 * a badge, a dot or a status word; money is a SUBJECT and wears the icon
 * beside a money label. Never use one to say the other's thing.
 */
