"use client";

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  HOW THE SETTINGS PAGES ARE LAID OUT. READ THIS BEFORE ADDING A CARD.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * This file is the rule. It is a MODULE and not a comment so the rule is a
 * thing you import rather than a thing you remember: every card on every facet
 * (Creator, Community, Brand) sits inside one of the three wrappers below, and
 * choosing one is the whole layout decision.
 *
 * WHY IT EXISTS. The settings pages were patched three times by three authors.
 * Each fixed the one gap they were shown and each invented a slightly different
 * scheme, so the owner kept finding new gaps. There was no rule to break, which
 * is exactly why it kept breaking. A fourth scheme is the failure mode; if the
 * card you are adding does not fit below, change this file, not one call site.
 *
 * ── THE TEST ───────────────────────────────────────────────────────────────
 *
 *   Ask: CAN THIS CARD'S HEIGHT CHANGE BECAUSE OF THE ORG'S DATA?
 *
 *     YES  ..................................  rule 1, <SettingsFullWidth>
 *     NO, and it is a card of labelled fields  rule 2, <SettingsColumns>
 *     NO, and it is a SHORT preference card .  rule 3, <SettingsShareRow>
 *
 * Rule 3 pairs by HEIGHT: two per line, and a card that is taller than its
 * would-be neighbour goes LAST so it takes a line alone. See rule 3.
 *
 * Rule 2 changed in this pass (it PACKS now, it does not pair). Rule 3 did
 * not change, because it was measured and it is already the better shape for
 * short cards — see the numbers under it.
 *
 * ── RULE 1 · FULL WIDTH ────────────────────────────────────────────────────
 * A card whose height is DATA-driven (a list editor, a roster, a toggle list
 * whose rows come from the org) or whose content is horizontal (a stat strip, a
 * row list, a wide field beside its action).
 *
 * These are NEVER packed with anything. Two list editors look like peers in the
 * markup and are not peers in the product: this org has 8 statuses and 0 tracker
 * phases, and that row left a 363px dead column. The EMPTY variant is the one
 * that decides, and it is unbounded — no amount of balancing fixes a column that
 * can end 400px early. One column cannot end early, whatever the data does, and
 * a full-width row also wraps less text, so the card gets SHORTER, not taller.
 * Guarded by __tests__/list-editor-row-guard.ts.
 *
 * ── RULE 2 · PACKING ───────────────────────────────────────────────────────
 * Everything else goes in a <SettingsColumns> group, in reading order. The
 * browser splits the group into two balanced columns and a column CONTINUES
 * with the next card rather than waiting for its neighbour.
 *
 * WHY THIS REPLACED TWO WRAPPERS. The gaps were reported three times.
 *
 *   Report 1 was answered by STRETCHING the short card. A 400px card holding
 *   one toggle is worse than the gap it filled, and that was ruled out.
 *   Report 2 (#1442) was answered by banning the stretch and splitting the
 *   cards between a fixed 2-col grid (SettingsPair) and an equal-share flex
 *   row (SettingsShareRow). Banning the stretch was right and is NOT reverted.
 *   But both of those wrappers start every row LEVEL, and inside a level row
 *   a short card has exactly two fates: it stretches, or it ends early. So
 *   #1442 accepted the ragged bottom as the price. Report 3 is the owner
 *   declining to pay it.
 *
 * The third option is to stop having rows at all. A CSS multi-column flow has
 * no rows to start level, so nothing is stretched AND nothing ends early: the
 * air under Brand Colors is taken by the card that used to sit below the pair.
 *
 * It also inherits the property rule 3 was built for. A card that renders
 * `null` (Auto editing with no assigned editor; the creator-alert card for a
 * manager) is simply absent from a flow — no cell is left behind. And a
 * control that reveals more rows just makes its own column taller.
 *
 * WHEN TO FOLD SHORT CARDS INTO A RULE-2 GROUP. Packing cannot help a group
 * of TWO cards: with two, "balanced" and "one per column" are the same split,
 * so a dominant card still leaves its neighbour short. The Brand facet is
 * exactly that — Program Details is 867px beside Brand Colors at 467px, a
 * 400px void, the worst on any facet. The fix is to give column 2 more to
 * continue with, so Brand's three short program cards join the SAME group
 * rather than sitting in their own row below it: 1124 and 1151, a 26px void.
 * Community does the same with its one short creator-alert card.
 *
 * So: a short card joins the rule-2 group when a neighbouring form card
 * dominates it. Short cards that stand ALONE as a row stay in rule 3.
 *
 * Order still matters, because packing does not reorder: put the cards in the
 * order you want them READ. Below `lg` the group is a single column and the
 * order is exactly the document order, which is why 390 is unaffected.
 *
 * ── AND THE RULE UNDER BOTH ────────────────────────────────────────────────
 * HEIGHTS ARE NEVER EQUALISED. Only WIDTH is ever shared. A stretched hollow
 * card has been ruled out twice and packing does not bring it back — every
 * card in a column flow is its own natural height.
 *
 * DENSITY DOES NOT LOOSEN. `gap-4` between cards, `p-4` inside them, and the
 * Creator facet measures 3290px at 1440. Those are floors that have been paid
 * for; a change that gives any of them back has regressed.
 */

import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * The page-level stack every facet renders into. `gap-4`, and nothing else —
 * the rows below own their own internal spacing.
 */
export function SettingsStack({
  children,
  className,
  ...rest
}: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("space-y-4", className)} {...rest}>
      {children}
    </div>
  );
}

/**
 * Rule 1. A pass-through: full width IS the default, and this wrapper exists so
 * the choice is visible in the JSX rather than being the absence of one. It
 * renders no element, so it costs no DOM node.
 */
export function SettingsFullWidth({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

/**
 * Rule 2. The packing group: one CSS multi-column flow.
 *
 * `columns-1 lg:columns-2` — a single column on mobile (document order, so 390
 * is exactly what it was) and two balanced columns from `lg` up.
 *
 * `break-inside-avoid` on every child is what makes this safe. Without it a
 * card can be SPLIT across the column break, and half a card at the bottom of
 * column 1 is worse than the gap this replaced.
 *
 * The vertical rhythm is `mb-4` on each child rather than `space-y-4`, because
 * `space-y` skips the first child in DOM order and a column flow has two "first
 * children" on screen — the second column would have started 16px high.
 *
 * `[&>*:last-child]:mb-0` and NOT a compensating `-mb-4` on the group. Both
 * target the same trailing margin and only one of them is correct:
 *
 *   `-mb-4` is wrong. In a MULTI-column flow the browser already trims the
 *   trailing margin at the bottom of a column, so the group's height never
 *   included it — measured in Chromium, a 760px card beside 520+140 reports
 *   exactly 760. Subtracting a margin that was never there then collapses
 *   against the next row's `space-y-4` (16 + -16 = 0) and the next full-width
 *   card ends up touching this group with no gap at all.
 *
 *   `mb-0` on the last child is right, and it is needed for the SINGLE-column
 *   case at 390, where the browser does NOT trim it: every group was 16px
 *   taller than it should be and left a 32px double gap below itself. At
 *   `lg` and up it is a no-op, because that margin was already being trimmed.
 *
 * NEVER a grid here. A grid row starts level, which is the whole defect: see
 * PACKING above, and __tests__/settings-columns-packing.test.tsx which fails
 * the moment a `grid-cols-2` comes back.
 */
export function SettingsColumns({
  children,
  className,
  ...rest
}: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "columns-1 gap-4 lg:columns-2 [&>*]:mb-4 [&>*]:break-inside-avoid",
        "[&>*:last-child]:mb-0",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

/**
 * Rule 3. A row of short preference cards, TWO to a line, sharing the width.
 *
 * KEPT, but the basis changed in report 4 and that is the whole fix for the
 * band the owner photographed under Appearance. A share row is still a ROW:
 * whatever sits on a line together must end level or end ragged. At
 * `basis-72` all three Creator preference cards fitted on ONE line, so the
 * tallest set the height and the other two ended early — Appearance 118,
 * Auto editing 185.5, Setup Guide 133.9, a 67.5px ragged bottom under two of
 * the three.
 *
 * At `basis-[28rem]` (448px) only TWO fit on a 1088px line, so the row wraps
 * and the fix becomes an ORDERING one, which is free: put the cards of
 * SIMILAR height on the same line and let the odd tall one take a line of its
 * own, where it is the only card and cannot be ragged against anything. It
 * also gets the full width, so its description stops wrapping and the card
 * gets SHORTER — Auto editing goes 185.5 to about 100.
 *
 * Creator, measured at 1440 with e2e/visual/tools/settingsgap.mjs:
 *
 *   three-up at basis-72 ......  67.5px ragged, largest hole 43 498px²
 *   two-up, tall card last ....   0px ragged,   largest hole 18 106px²
 *
 * Total air on the facet fell from 216 888px² to 163 130px². The page is
 * 60px taller, and that is the trade being made on purpose: 60px of honest
 * height in exchange for the dead band, because a card that is 118px tall
 * beside 60px of nothing reads as a hole and a card that is simply 118px
 * tall does not.
 *
 * Packing these three as rule 2 is still WRONG and was re-measured in this
 * pass. Folded into the Creator form group the CSS column balancer had no
 * good break point and came apart completely: 388.9px of column spread and a
 * 223 505px² hole, five times the defect it was meant to fix. A multi-column
 * balancer can only break BETWEEN cards, so a group of large unbreakable
 * blocks has no split near the half — see rule 2, and do not retry this
 * without re-running the tool.
 *
 * Wrapping is also what keeps the row safe when a card renders null (Auto
 * editing with no assigned editor): the remaining cards re-share the line and
 * the row still ends flush. A `columns-3` flow would leave a column empty.
 */
export function SettingsShareRow({
  children,
  className,
  ...rest
}: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-start gap-4 [&>*]:min-w-0 [&>*]:flex-1 [&>*]:basis-[28rem]",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}
