import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * The project's custom font-size scale (tailwind.config.ts § fontSize).
 *
 * tailwind-merge only knows Tailwind's DEFAULT scale. Every name below is a
 * bespoke `text-*` utility, and an unconfigured `twMerge` cannot tell
 * `text-micro` (a SIZE) from `text-themed-muted` (a COLOUR) — it assumes any
 * unknown `text-*` is a colour and drops the earlier one as a conflict. That
 * silently deleted the size from every `cn("… text-micro …", "text-…colour…")`
 * call in the app, so those elements rendered at the INHERITED size instead.
 *
 * That is what produced the oversized all-caps filter row on the alerts page:
 * `tabClass("segmented", …)` asked for 11px micro and shipped `uppercase` at
 * root size. Registering the scale here is the fix; `text-size-drift` in
 * `__tests__/design/typography-hierarchy.test.ts` keeps this list identical to
 * the config so the two can never diverge again.
 */
export const FONT_SIZE_UTILITIES = [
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
] as const;

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: [...FONT_SIZE_UTILITIES] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
