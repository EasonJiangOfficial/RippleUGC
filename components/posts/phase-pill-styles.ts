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
 * bug-fix commit.
 *
 * ═══ WHY THE TINTS ARE 12% (FILMING 6%, EDITING 14%) ═══════════════════════
 * A Codex review flagged contrast here, and measuring it proved the claim —
 * narrowly. The plate is a tint OF THE TEXT COLOUR, so it drags the background
 * toward the foreground and eats the very margin each token was chosen for.
 * The label is 11px `text-micro` — normal-size text, so AA is 4.5:1.
 *
 * RETUNED 2026-08-13 for production's own semantic-token AA pass (see
 * app/globals.css and __tests__/design/palette-contrast.test.ts): the
 * imported --link/--color-warning/--color-danger/--color-success values are
 * production's own darkened tokens, not feat/ripple-v2-hyper-credits',
 * because production's --background/--surface differ from that branch's.
 * FILMING/EDITING originally shared a 12%/22% split (V2's --link only needed
 * to hold 4.5:1 up to ~24%); ported unchanged, EDITING measured 4.30:1 on
 * production's --surface with production's darker --link. Retuned to 6%/14%
 * — still an 8-point split (the floor
 * `components/posts/__tests__/phase-pill-contrast.test.ts` enforces so the
 * two phases stay visually distinct) — which is what production's --link
 * actually clears past 15%.
 *
 * Measured worst case across BOTH themes and both plausible bases
 * (`--surface` and `--background`) at the values below:
 *
 *   FILMING  --link      6%  ->  5.16:1
 *   EDITING  --link     14%  ->  4.57:1   (production's --link tops out ~15%)
 *   FEEDBACK --warning  12%  ->  4.73:1
 *   ERROR    --danger   12%  ->  4.72:1
 *   POSTED   --success  12%  ->  4.75:1
 *
 * ⚠️ These numbers are RE-COMPUTED, not trusted, by
 * `components/posts/__tests__/phase-pill-contrast.test.ts` — it parses the
 * percentages out of the classes below and the hexes out of `app/globals.css`.
 * Raising a tint or darkening a token fails that test with the real ratio.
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
      "bg-[color-mix(in_srgb,var(--link)_6%,transparent)] text-[var(--link)]",
  },
  EDITING: {
    label: "Editing",
    className:
      "bg-[color-mix(in_srgb,var(--link)_14%,transparent)] text-[var(--link)]",
  },
  FEEDBACK: {
    label: "Feedback",
    className:
      "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]",
  },
  ERROR: {
    label: "Publish error",
    className:
      "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)]",
  },
  POSTED: {
    label: "Posted",
    className:
      "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]",
  },
};
