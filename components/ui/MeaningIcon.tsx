import type { ComponentType, SVGProps } from "react"

import {
  iconMeaningColor,
  iconMeaningTint,
  type IconMeaning,
} from "@/lib/design/icon-meaning"
import { cn } from "@/lib/utils"

type LucideLike = ComponentType<SVGProps<SVGSVGElement>>

/**
 * The shared way to apply the meaning-to-colour map.
 *
 * A call site names a MEANING and gets the right colour. It does not pick a
 * hue, and it must not: see lib/design/icon-meaning.ts and the guard in
 * __tests__/design/icon-meaning-colour.test.ts.
 *
 *     <MeaningIcon meaning="money" icon={DollarSign} />        bare glyph
 *     <MeaningIcon meaning="money" icon={DollarSign} tile />   Notion tile
 *
 * DENSITY IS UNCHANGED. This is colour, not layout. The tile defaults to the
 * 28px square the compact panels already use for their icon wells; nothing
 * grows because it gained a colour. If a surface has its own tile geometry,
 * pass `tile={false}` and colour the glyph in place.
 *
 * IT IS NOT A BUTTON. No hover state, no cursor change, no ring. Blue
 * (--color-primary) remains the only ACTION accent and a coloured icon must
 * never make a non-interactive thing look pressable. If the icon really is
 * the affordance, it belongs inside a real <button>, which brings its own
 * interaction styling with it.
 */
export function MeaningIcon({
  meaning,
  icon: Icon,
  tile = false,
  size = 16,
  tileSize = 28,
  className,
  tileClassName,
}: {
  meaning: IconMeaning
  icon: LucideLike
  tile?: boolean
  size?: number
  tileSize?: number
  className?: string
  tileClassName?: string
}) {
  const glyph = (
    <Icon
      aria-hidden="true"
      width={size}
      height={size}
      style={{ color: iconMeaningColor(meaning) }}
      className={cn("shrink-0", className)}
    />
  )

  if (!tile) return glyph

  return (
    <span
      aria-hidden="true"
      style={{
        width: tileSize,
        height: tileSize,
        backgroundColor: iconMeaningTint(meaning),
      }}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-md",
        tileClassName
      )}
    >
      {glyph}
    </span>
  )
}
