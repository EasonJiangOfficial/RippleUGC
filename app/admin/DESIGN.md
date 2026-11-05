# Admin surface design

This file records the implemented admin page's organization and controls. The project root `DESIGN.md` remains the visual authority; `app/globals.css` and `tailwind.config.ts` remain the token sources. The admin uses Ripple's existing Inter UI type, themed surfaces, fine borders, and semantic state colors. These are page patterns, not a new palette or token set.

## Overview

The admin is an operations surface. Lead with work needing attention, keep the five section choices visible, and place detail inside the relevant section or person record. The five labels are **Overview, People, Work, Money, Platform**. They group the existing destinations; they do not rename their URL slugs or widen a staff member's grants.

## Layout

The page uses a compact Admin heading above a five-column section control. A section with several destinations shows local tabs below it. On small screens, Platform uses a labeled native select because its longer list is easier to scan there; its local tabs appear at larger widths. The selected section always follows the active destination, including a saved `?tab=` link.

Overview places **Needs Attention** before the four business totals. Queue items are compact, full-width rows that open the exact destination. Detailed statistics stay behind an explicit disclosure. People uses compact creator rows and opens person-level history in a sheet; organization creation stays in two side-by-side cards on wider screens and one column on mobile.

## Typography

Admin text is Inter: names, emails, labels, eyebrows, table headers, chips, buttons, counts, money, dates, timestamps, and pagination. Numbers that sit in columns, stat tiles, or counters add `.nums` (tabular lining numerals); they never use mono for alignment. Small uppercase labels and table headers use the root eyebrow style, `text-[11px] font-semibold uppercase tracking-[0.14em]`.

**Mono (`font-mono`): technical strings only: raw IDs, keys, code, keyboard shortcuts, file paths. Never metric values, timestamps, handles, labels or card stats; those are Inter, with numbers in `.nums`.** In the admin that means user and entity IDs, temporary passwords, env var names, alert source paths and error codes, request URLs, JSON context, log and stack output, and build workdir listings. Owner, 2026-11-04: *"For the UI, I'm not really sure why, but there's this weird mono font in some of the places. Look at the design doc and standardize the fonts when they are used throughout the UI elements. This mono font just doesn't look good on this page for the cards."*

## Components

### Navigation

The primary and local controls are keyboard-operable tabs with selected state and arrow/Home/End navigation. Section contents are filtered to destinations allowed by the existing grants, and the Platform alert badge is shown only when system health is available. The mobile Platform select uses the same destinations and does not change access rights.

### Attention rows and totals

Each attention row names its queue and links to it. Loading, failed, unavailable, and truncated counts have explicit text; absence of data never reads as zero. Business totals show a dash before data arrives and identify stale totals after a failed refresh. Use compact rows, short labels, tabular figures, and the established semantic tokens for status.

### People and settings

Person history opens from its creator row only when the credit review grant is present. Keep account actions with their person row and preserve confirmation for consequential actions. Settings has a sticky **Save site settings** control and an unsaved/saved state for site controls. Brand billing fields, creator onboarding, and the Discord feed save in their own cards; their edits must remain separate from the page-level save.

## Do's and Don'ts

- **Do** preserve original tab slugs and query context when regrouping destinations.
- **Do** show unknown, stale, failed, and limited queue reads explicitly.
- **Do** keep financial controls and account actions in their existing permission scope.
- **Don't** infer an all-clear from a failed or missing count.
- **Don't** apply the landing page's motion or decorative treatment to this operations surface.
- **Don't** set counts, money, dates, labels, or table headers in mono. Use Inter, with `.nums` where numbers align.
