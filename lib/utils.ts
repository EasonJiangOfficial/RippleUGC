import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * tailwind-merge, taught about this repo's NAMED TYPE SCALE.
 *
 * RIPPLE x LINEAR redesign (docs/design/RIPPLE-LINEAR-SPEC.md §3). The scale
 * ships as eleven named utilities in app/globals.css — `.text-caption`,
 * `.text-control`, `.text-label` and friends — each of which sets size, weight,
 * line-height and tracking together.
 *
 * tailwind-merge classifies `text-*` by shape: a t-shirt size or an arbitrary
 * length (`text-sm`, `text-[13px]`) is a FONT SIZE, and anything else is a TEXT
 * COLOUR. Every one of our names falls in the "anything else" bucket, so
 * `cn("text-control", "text-themed-muted")` read them as two colours, kept the
 * last one, and SILENTLY DROPPED THE SIZE — the element fell back to the
 * inherited 16px. Measured on the sidebar nav: 13px specified, 16px painted,
 * with `text-control` absent from the rendered class attribute entirely.
 *
 * Nothing warns about this, it only bites inside `cn()` (a plain className
 * string is never merged), and it silently mis-sizes any component that mixes a
 * scale class with a colour class. Naming the scale as font sizes here fixes it
 * once for all ~650 components instead of at each call site.
 */
/**
 * The project's NAMED TYPE SCALE, exported.
 *
 * ⬅️ Renamed from the local `TYPE_SCALE` in the V2 catch-up merge. V2 exported
 * the same list as `FONT_SIZE_UTILITIES` so the guard in
 * __tests__/design/typography-hierarchy.test.ts can hold it identical to
 * `tailwind.config.ts § fontSize`; a local const gave that guard nothing to
 * read, and the two silently diverging is the exact failure the list exists to
 * prevent.
 */
export const FONT_SIZE_UTILITIES = [
  // ── tailwind.config.ts § fontSize (the NAMED ROLE scale) ──────────────────
  'display-1',
  'display-2',
  'heading-1',
  'heading-2',
  'heading-3',
  'body',
  'body-sm',
  'mono-data',
  'control',
  'micro',
  // ── app/globals.css named classes (production's V2.2 redesign scale) ──────
  // A UNION, not a replacement: both sets ship, both are `text-*` utilities
  // tailwind-merge cannot recognise on its own, and leaving either out makes
  // `cn("<size>", "<colour>")` silently drop the size — the 16px-instead-of-13px
  // sidebar bug this list exists to prevent.
  'display',
  'hero',
  'body-lg',
  'caption',
  'label',
  // `.text-fluid-heading` (a clamp() display size) was defined in globals.css
  // and never registered here, so `cn("text-fluid-heading", "<colour>")` threw
  // the size away and the heading rendered at the inherited size — the exact
  // bug this list exists to prevent, found by the guard 2026-08-26.
  'fluid-heading',
];

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: FONT_SIZE_UTILITIES }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
