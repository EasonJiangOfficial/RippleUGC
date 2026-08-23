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
 *     NO, and it is a stack of labelled fields  rule 2, <SettingsPair>
 *     NO, and it is one label + one control ..  rule 3, <SettingsShareRow>
 *
 * ── RULE 1 · FULL WIDTH ────────────────────────────────────────────────────
 * A card whose height is DATA-driven (a list editor, a roster, a toggle list
 * whose rows come from the org) or whose content is horizontal (a stat strip, a
 * row list, a wide field beside its action).
 *
 * These are NEVER paired. Two list editors look like peers in the markup and
 * are not peers in the product: this org has 8 statuses and 0 tracker phases,
 * and that row left a 363px dead column. The EMPTY variant is the one that
 * decides, and it is unbounded — no amount of balancing fixes a column that can
 * end 400px early. One column cannot end early, whatever the data does, and a
 * full-width row also wraps less text, so the card gets SHORTER, not taller.
 *
 * ── RULE 2 · A PAIRED ROW, PEERS ONLY ──────────────────────────────────────
 * Two cards side by side, and only between FORM PEERS: a fixed vertical stack
 * of labelled fields whose height is set by the MARKUP. Profile | About you.
 * Password | Email notifications. Program details | Brand colours.
 *
 * A form card never sits beside a single switch. That was the 400px void
 * beside Password, and the second one beside Auto editing.
 *
 * ── RULE 3 · A SHARE ROW ───────────────────────────────────────────────────
 * Short cards that are NOT guaranteed peers, for either of two reasons: one of
 * them can render `null` (Auto editing does, for a creator with no assigned
 * editor), or a control inside one can reveal more rows (Payout cycle grows a
 * day picker on "Specific days"; Post approval grows a destination radio group
 * when its toggle is on).
 *
 * They flex to an EQUAL SHARE of the row rather than sitting in fixed columns,
 * which gives the property a grid cannot: a card that renders null leaves NO
 * CELL BEHIND — the survivors simply take its share. A grid cell that empties
 * out is a hole, and that hole is what got reported twice.
 *
 * A short card whose height genuinely cannot vary may still use rule 2. When in
 * doubt use rule 3: it degrades to the same layout and cannot leave a hole.
 *
 * ── AND THE RULE UNDER ALL THREE ───────────────────────────────────────────
 * HEIGHTS ARE NEVER EQUALISED. Every row is `items-start`. A 400px card holding
 * one toggle is worse than the gap it was stretched to fill, and this has been
 * ruled twice. Only WIDTH is ever shared.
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
 * Rule 2. Two peers, side by side from `lg` up, stacked below it.
 * `items-start` — see the rule above; never `items-stretch`.
 */
export function SettingsPair({
  children,
  className,
  ...rest
}: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("grid grid-cols-1 items-start gap-4 lg:grid-cols-2", className)}
      {...rest}
    >
      {children}
    </div>
  );
}

/**
 * Rule 3. Short preference cards sharing a row in equal parts.
 *
 * `basis-72` is the width below which a card wraps to the next line and that
 * line's cards re-share the full width, so the row always ends flush — with
 * three cards, with two, with one, and with one of them rendering null.
 */
export function SettingsShareRow({
  children,
  className,
  ...rest
}: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-start gap-4 [&>*]:min-w-0 [&>*]:flex-1 [&>*]:basis-72",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}
