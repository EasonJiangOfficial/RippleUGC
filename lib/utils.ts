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
const TYPE_SCALE = [
  'display',
  'hero',
  'heading-1',
  'heading-2',
  'heading-3',
  'body-lg',
  'body',
  'body-sm',
  'caption',
  'control',
  'label',
  'micro',
  'mono-data',
];

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: TYPE_SCALE }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
