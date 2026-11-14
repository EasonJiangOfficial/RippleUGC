/**
 * Phase pill styling — and WHY IT LIVES UNDER `components/` RATHER THAN `lib/`.
 *
 * ═══ THE BUG THIS FILE EXISTS TO FIX ═══════════════════════════════════════
 * This map used to sit in `lib/planner/creative-phase.ts`. `tailwind.config.ts`
 * scans `./app/**` and `./components/**` and NOTHING ELSE, so a class literal
 * written under `lib/` is only emitted if the identical string also appears in
 * a scanned file. Measured on 2026-08-10, before this move:
 *
 *   bg-blue-500/15     2 files in scanned paths  -> emitted  -> Filming had a pill
 *   bg-amber-500/15    1 file                    -> emitted  -> Feedback had a pill
 *   bg-purple-500/15   0 files                   -> PURGED   -> Editing rendered bare
 *   bg-red-500/15      0 files                   -> PURGED   -> Publish error bare
 *   bg-emerald-500/15  0 files                   -> PURGED   -> Posted bare
 *
 * So three phases had never rendered a pill in their lives, and the three that
 * worked did so BY ACCIDENT — because unrelated components happened to use the
 * same colour. The owner reported it as "fix the colors on this"; the colours
 * were fine, the CSS was never generated.
 *
 * Moving the literals into a scanned path is the fix. A safelist entry would
 * also have worked and would have been worse: it re-arms the same trap for the
 * next person, because the map would still live where Tailwind cannot see it.
 * This is the same failure the redesign plan warns about by name ("Class
 * literals in `lib/` are silently purged — this already bit the admin plan
 * badge, fixed by relocating the module").
 *
 * ⚠️ DO NOT MOVE THIS BACK INTO `lib/`. Guarded by
 * `components/posts/__tests__/phase-pill-styles-are-scannable.test.ts`.
 *
 * ═══ ON THE COLOURS THEMSELVES ═════════════════════════════════════════════
 * Rewritten onto the V2.1 semantic tokens rather than raw Tailwind palette
 * numbers, so the pills track the theme instead of pinning six hexes that both
 * themes then have to live with. Three phases map cleanly onto tokens that
 * already exist (`--color-warning`, `--color-danger`, `--color-success`).
 *
 * Filming and Editing have no semantic token, and inventing two is a change to
 * the visual spec, not a bug fix — so they are derived from `--link`, the
 * language's one accent, separated by tint strength rather than by hue. That
 * keeps the left-to-right read (neutral -> working -> working -> needs you ->
 * broken -> done) without smuggling two new brand colours in through a
 * bug-fix commit. Tint strength alone turned out not to be enough to tell
 * them apart at 11px, so EDITING also wears a hairline outline — see the
 * note on it below.
 *
 * ═══ WHY THE PLATE IS OPAQUE (mixed with --surface, NOT transparent) ══════
 * #1291 backported an EARLIER form of this file that mixed with `transparent`
 * — `bg-[color-mix(in_srgb,var(--link)_6%,transparent)]`. That makes the
 * plate TRANSLUCENT, so whatever the row is painted with (`--surface`,
 * `--surface-hover`, `--surface-secondary`, `--sel` — all themselves
 * translucent overlays) bleeds through, and the contrast figures computed
 * against an assumed `--surface` base were never the contrast the label
 * actually got. The V2 branch hit this exact bug and fixed it: mixing with
 * `var(--surface)` instead of `transparent` makes the plate OPAQUE, so the
 * label's background is the plate itself — a fixed, fully-opaque colour —
 * and row state cannot affect it. Contrast becomes a property of the pill,
 * not of whatever it happens to be sitting on.
 *
 * ═══ WHY THE TINTS ARE 12% (FILMING 5%, EDITING 13%) ═══════════════════════
 * Recomputed for PRODUCTION's own tokens — not V2's 14%/24%, which were tuned
 * against V2's `--link: #002FA7`, a much darker blue than production's
 * `--link: #1556e4`. Percentages are chosen against production's tokens only.
 * The plate is a tint OF THE TEXT COLOUR mixed into `--surface`, so it drags
 * the background toward the foreground and eats the very margin each token
 * was chosen for. The label is 11px `text-micro` — normal-size text, so AA is
 * 4.5:1. FILMING/EDITING keep an 8-point split — the floor
 * `components/posts/__tests__/phase-pill-contrast.test.ts` enforces so the
 * two phases stay visually distinct — which is as much as production's
 * `--link` clears while both ends still hold 4.5:1 in dark mode (the binding
 * theme: dark `--link` fails AA above ~15%).
 *
 * Measured worst case across BOTH themes, mixed into `--surface` (the literal
 * second argument of the `color-mix`, so it is the only base that matters —
 * an opaque plate cannot be affected by what it sits on) at the values below:
 *
 *   FILMING  --link      5%  ->  5.24:1
 *   EDITING  --link     13%  ->  4.70:1
 *   FEEDBACK --warning  12%  ->  5.03:1
 *   ERROR    --danger   12%  ->  4.73:1
 *   POSTED   --success  12%  ->  5.06:1
 *
 * ⚠️ These numbers are RE-COMPUTED, not trusted, by
 * `components/posts/__tests__/phase-pill-contrast.test.ts` — it parses the
 * percentages out of the classes below and the hexes out of `app/globals.css`,
 * and asserts the mix base is `--surface`, never `transparent`. Raising a
 * tint, darkening a token, or reverting to a transparent mix fails that test
 * with the real ratio (or the opacity assertion, respectively).
 */
import type { CreativePhase } from "@/lib/planner/creative-phase";

export interface PhasePillStyle {
  readonly label: string;
  /** Pill background + text classes (no border). */
  readonly className: string;
}

export const PHASE_PILL_STYLES: Readonly<Record<CreativePhase, PhasePillStyle>> = {
  NOT_STARTED: {
    label: "Not started",
    className: "bg-black/5 text-themed-muted dark:bg-white/10 dark:text-themed-muted",
  },
  FILMING: {
    label: "Filming",
    className:
      "bg-[color-mix(in_srgb,var(--link)_5%,var(--surface))] text-[var(--link)]",
  },
  EDITING: {
    label: "Editing",
    // The 8-point tint split below is the CONTRAST guard's idea of
    // "distinguishable", and measured on screen at 11px it is not one: a
    // 5% and a 13% wash of the same blue read as one colour, so two states
    // wore one treatment. The hue stays exactly where it was — inventing a
    // second brand blue is still not a thing a bug fix gets to do — and the
    // separation is carried by SHAPE instead: Filming is a flat wash,
    // Editing is a wash with a hairline outline. `outline` (not `border`,
    // not `ring`) on purpose: it costs no layout box, so the two pills stay
    // the same size, and it cannot collide with the `ring-transparent` the
    // planner row already puts on this pill for its hover affordance.
    className:
      "bg-[color-mix(in_srgb,var(--link)_13%,var(--surface))] text-[var(--link)] outline outline-1 outline-[var(--link)]",
  },
  FEEDBACK: {
    label: "Feedback",
    className:
      "bg-[color-mix(in_srgb,var(--color-warning)_12%,var(--surface))] text-[var(--color-warning)]",
  },
  ERROR: {
    label: "Publish error",
    className:
      "bg-[color-mix(in_srgb,var(--color-danger)_12%,var(--surface))] text-[var(--color-danger)]",
  },
  POSTED: {
    label: "Posted",
    className:
      "bg-[color-mix(in_srgb,var(--color-success)_12%,var(--surface))] text-[var(--color-success)]",
  },
};

/**
 * Solid fill per phase for bar charts (the dashboard's "Videos by status").
 * A pill's 5-13% wash is invisible as a bar segment, so a bar takes the pill's
 * TEXT colour instead: the same tokens, in the same order, so the dashboard
 * and the planner name and colour a phase the same way. Filming is the pill's
 * blue at reduced strength, which keeps it apart from Editing without a new hue.
 * Inline-style values, not Tailwind classes, so the scan rule above does not
 * apply to them.
 */
export const PHASE_BAR_FILL: Readonly<Record<CreativePhase, string>> = {
  NOT_STARTED: "var(--glass-text-muted)",
  FILMING: "color-mix(in srgb, var(--link) 45%, var(--surface))",
  EDITING: "var(--link)",
  FEEDBACK: "var(--color-warning)",
  ERROR: "var(--color-danger)",
  POSTED: "var(--color-success)",
};
