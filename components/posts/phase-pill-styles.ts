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
 * ═══ WHY THE TINTS ARE 12% (AND EDITING 22%) ═══════════════════════════════
 * A Codex review flagged contrast here, and measuring it proved the claim —
 * narrowly. The plate is a tint OF THE TEXT COLOUR, so it drags the background
 * toward the foreground and eats the very margin each token was chosen for.
 * `--color-success` is documented as 5.54:1 on bg; at a 16% self-tint the text
 * saw only 4.42:1 against its own plate. The label is 11px `text-micro` —
 * normal-size text, so AA is 4.5:1. That is a real failure, not a rounding
 * quibble, and the whole set sat between 4.42 and 4.75 — one token nudge from
 * failing together.
 *
 * Measured worst case across BOTH themes, mixed into `--surface` (the literal
 * second argument of the `color-mix`, so it is the only base that matters —
 * an opaque plate cannot be affected by what it sits on) at the values below:
 *
 *   FILMING  --link     12%  ->  5.78:1
 *   EDITING  --link     22%  ->  4.83:1   (link tops out ~24%, which is 4.62:1)
 *   FEEDBACK --warning  12%  ->  4.82:1
 *   ERROR    --danger   12%  ->  4.90:1
 *   POSTED   --success  12%  ->  4.68:1
 *
 * Filming/Editing keep a 1.20-1.22:1 plate separation, so the pair still reads
 * as two steps of one hue.
 *
 * ═══ WHY THE PLATE IS OPAQUE (mixed with --surface, NOT transparent) ══════
 * The first fix mixed with `transparent`, so the plate was TRANSLUCENT and the
 * row underneath bled through. A second Codex review caught that the measured
 * bases were wrong: pills also sit on `--surface-hover`, `--surface-secondary`
 * and `--sel`, which are themselves translucent overlays. Recomputed against
 * every real base, NO tint works — at 8%, the lowest that still reads as a
 * plate, light-theme `--surface-hover` still gives warning 4.42:1 and success
 * 4.30:1. The tint was never the variable; the transparency was.
 *
 * Mixing with `var(--surface)` makes the plate OPAQUE, so the label's
 * background is the plate itself and row state cannot affect it. Contrast
 * becomes a property of the pill instead of a property of what it happens to
 * be sitting on. Worst case across both themes at the values below:
 *
 *   FILMING/EDITING --link     10% / 18%  ->  5.09:1 / 4.51:1
 *   FEEDBACK        --warning  14%        ->  4.86:1
 *   ERROR           --danger   14%        ->  4.93:1
 *   POSTED          --success  14%        ->  4.73:1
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
      "bg-[color-mix(in_srgb,var(--link)_10%,var(--surface))] text-[var(--link)]",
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
      "bg-[color-mix(in_srgb,var(--color-warning)_14%,var(--surface))] text-[var(--color-warning)]",
  },
  ERROR: {
    label: "Publish error",
    className:
      "bg-[color-mix(in_srgb,var(--color-danger)_14%,var(--surface))] text-[var(--color-danger)]",
  },
  POSTED: {
    label: "Posted",
    className:
      "bg-[color-mix(in_srgb,var(--color-success)_14%,var(--surface))] text-[var(--color-success)]",
  },
};
