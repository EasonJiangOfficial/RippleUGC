# Component Guidelines

This document codifies one simple rule: **reuse the canonical UI primitive,
don't fork it.** Every time an agent or contributor invents a new
button/toggle/badge "because the existing one didn't have a `tone` prop", we
end up with 4 visually-different versions of the same control and at least
one of them ships broken. This actually happened — the original Portfolio
Maker and admin-redesign passes both forked the toggle and shipped a
"knob extends past pill edge" bug. The fix was deleting every duplicate.

## Canonical primitives

When you need one of these, import the file listed. If the design needs
something the canonical doesn't support, **extend it with a new variant
prop** — do not copy-paste it into a new component.

| Primitive | Canonical file              | Variants today                                  |
|-----------|-----------------------------|-------------------------------------------------|
| Toggle    | `components/ui/Toggle.tsx`  | `tone`: emerald/blue/danger/amber; `size`: sm/md|
| Button    | `components/ui/Button.tsx`  | `variant`: primary/secondary/ghost/danger       |
| Badge     | `components/ui/Badge.tsx`   | see file                                        |
| Input     | `components/ui/Input.tsx`   | see file                                        |
| Modal     | `components/ui/Modal.tsx`   | see file                                        |

## The rule, restated

1. Need a toggle? `import { Toggle } from "@/components/ui/Toggle"`.
   Do NOT write `<button role="switch">` or a `<div className="h-6 w-11
   rounded-full">` from scratch — they will drift and ship broken.
2. The canonical not enough? **Add a prop** (`tone`, `size`, `variant`)
   and use it everywhere. Land that change in one PR.
3. Same applies to Button, Badge, Input, Modal.

## Why this matters (concrete examples we already paid for)

- **Toggle thumb overflow**: 4+ subtly different toggles existed
  (pricing, pricing-decide, landing, admin primitives, portfolio-builder
  settings, PaymentIntegrationsCard, PlannerSlideout, TikTokPostSettings).
  Several mixed `absolute top-0.5` thumbs without `left-0`, others mixed
  `mt-0.5` on the thumb instead of `items-center` on the track. Result:
  visible misalignment on pricing-decide and admin Settings. Fixed by
  collapsing all of them onto `components/ui/Toggle.tsx` and codifying
  the geometry there (see the comment block at the top of that file).

## Adding a new variant — checklist

When extending a canonical component:

- [ ] Add the variant prop to the component's prop interface, with a
      JSDoc comment explaining when to use it.
- [ ] Use it in all migrated call sites.
- [ ] Add or update a snapshot/render test in the component's `__tests__/`.
- [ ] Update this file's variants column.

## Linting / reviewers

If you spot a `role="switch"` outside of `components/ui/Toggle.tsx`, that's
a regression — convert it. Same for any `<div className="…h-6 w-11
rounded-full…">` toggle-track-shaped element.
