# Visual-verification harness

## Why this exists

The mandatory rule (root `CLAUDE.md`) is: any UI change is not done until it has
been SEEN rendered. But the authenticated app is unreachable locally by design:

- `components/layout/AppLayout.tsx` client-redirects any unauthenticated
  visitor of a non-public route to `/login` (`useSession` + `router.push`).
- The e2e `global-setup.ts` that `playwright.config.ts` wires up WRITES to the
  database to create a logged-in session — and in this repo, `.env.local`
  points at the PRODUCTION database. Running it locally is forbidden.

Three separate agents shipped auth-gated UI they could not visually verify
because of this gap. This harness closes it: a public, shell-less, dev-only
route prefix (`/review/harness/*`) that renders real (or faithfully-copied)
components against **stubbed fixture data** — never a database query, never
production credentials.

## How it works

- `/review/*` is already classified public + shell-less in
  `lib/route-classification.ts` (`isPublicReview`), for the anonymous review-
  link feature. `/review/harness/*` rides that same rule for free — no
  `AppLayout`/middleware changes needed.
- Every harness page (`app/review/harness/**/page.tsx`) opens with
  `if (process.env.NODE_ENV === "production") notFound();`. `next build` /
  `next start` / every Vercel deploy always run with `NODE_ENV=production`,
  so **this route tree cannot render in a deployed environment, ever** — it
  only exists under `next dev`. That is the whole security story: no auth
  check needed because there is no reachable production URL.
- Fixture data lives in `e2e/visual/fixtures/*.ts` (plain objects, typed to
  mirror the real component's props — never a live query).
- Rendering components live in `e2e/visual/harness-components/*.tsx`. Two
  different fidelity levels, used deliberately:
  1. **Verbatim snapshot** (`PayStructureFormSnapshot.tsx`) — an exact copy of
     a component that takes no data via fetch (props in, callback out). Full
     fidelity to the real component's logic and markup.
  2. **Faithful recreation** (`PopularCreatorRow.tsx`,
     `InspirationPickerTabs.tsx`) — the real component fetches its own data /
     owns more state than a screenshot needs, so only the JSX + Tailwind
     classes under test are copied, driven by props instead of fetch/state.
     Every copy's header comment names its source file, branch, and the exact
     SHA it was copied from.
  3. **Real import + stubbed transport** (`InlineVideoPlayerStates.tsx`) — the
     preferred option whenever it is reachable, because it CANNOT drift. The
     real component is imported and rendered; only `window.fetch` is stubbed,
     during the wrapper's render body so the stub is in place before the child
     fires its mount-time probe. Reach for this before writing a recreation.
- **These copies are snapshots, not imports.** The source branches
  (`feat/popular-creator-manual-promote`, `fix/inspiration-picker-tabs`,
  `feat/pay-flat-rate-and-freeze-default`) had not merged to `origin/main`
  when this harness was built, so the real files don't exist on this branch.
  Once a source branch merges, prefer importing the real component directly
  and delete (or re-sync) the corresponding harness copy — it will otherwise
  silently drift from the real UI.

## Running it

```bash
npx tsx e2e/visual/capture.ts             # every surface
npx tsx e2e/visual/capture.ts alert-groups  # just one (or several) by slug
```

This starts its own `next dev` on port 4173 (won't collide with a dev server
you already have running on 3000), launches Chromium (no bundled Playwright
browser is installed — the script hardcodes
`/Applications/Chromium.app/Contents/MacOS/Chromium`), and writes screenshots
to `e2e/visual/screenshots/*.png` (gitignored — regenerate, don't commit
images) for every `(surface, viewport, theme)` combination:

- Surfaces: `popular-creator-panel`, `pay-flat-rate`, `inspiration-picker-tabs`
  (3-tab, campaign case), `inspiration-picker-tabs-no-campaign` (2-tab case),
  `inline-video-player` (preparing / failed / unsupported shells), the anonymous
  review page in six states (`review-pending`, `review-already-published`,
  `review-approved`, `review-changes-requested`, `review-revoked`,
  `review-expired`, plus `review-after-deny` which drives the REAL Deny button),
  the share affordance (`review-link-share`, `-hover`, `-copied`), and
  `alert-groups` (grouped admin alert feed: collapsed, drilled-in, empty).
  Org Resources (#1165/#1166): `org-resources-library` (populated / empty /
  error), `org-resource-picker` (empty library, selected/unselected, long
  title, disabled, all-selected), `member-org-resources` (course lesson +
  roadmap step attachments — all four kinds, a signing-failure row, and a
  214-char title), `leader-attach-resources` (the picker inside the real
  course/roadmap builder rows), `sidebar-resources-nav` (community/brand
  nav, visible/hidden), and `sidebar-referrals-menu` (Referrals moved from the
  sidebar nav into the account dropdown — unlocked / onboarding-locked).
  `phase-pills` (the planner's six phase pills, on `--surface`, `--background`,
  and a hovered row's `--surface-hover`, in both themes — a REAL import of
  `PHASE_PILL_STYLES`, so it cannot drift; these six states are otherwise
  unseeable without seeding six posts in six phases, which is exactly how
  three of them shipped purged and unrendered. The plate mixes into
  `--surface` and is opaque, so all three rows should render identically —
  the `--surface-hover` row exists to prove row state can't bleed through,
  which is exactly how #1291 regressed this to a translucent mix).
- Viewports: 1440×900 (desktop), 390×900 (mobile).
- Themes: light, dark (seeded via `localStorage.setItem("theme", ...)` through
  `context.addInitScript`, same mechanism `lib/theme-context.tsx` reads).

It shuts its dev server down on exit (including Ctrl-C). Read the PNGs
afterward — the script only captures; a human/agent still has to look and
judge (spacing, contrast, truncation, wrapping, dark/light parity).

## Adding a new surface

1. Add a fixture file under `e2e/visual/fixtures/`.
2. Add a rendering component under `e2e/visual/harness-components/` (verbatim
   copy if the real component is fetch-free and props-driven; otherwise a
   faithful recreation of just the part under test, headed with source file +
   branch + SHA).
3. Add `app/review/harness/<slug>/page.tsx` — copy the `notFound()` gate from
   any existing harness page.
4. Add it to the `SURFACES` array in `e2e/visual/capture.ts` and to the index
   at `app/review/harness/page.tsx`.

A surface may also declare `action` (a Playwright callback driven before the
screenshot) and `viewports` (skip viewports where the state cannot exist). Use
`action` for states that only exist as a RESULT of interaction — a hover-revealed
control, a "Copied" confirmation, the screen after Approve/Deny. Driving the real
control proves the interaction produces the state; hand-feeding a different
fixture only proves the fixture renders.

## What this is NOT

- Not a Playwright *test* — it doesn't run under `npx playwright test` and
  doesn't touch `playwright.config.ts` or `e2e/global-setup.ts`. Nothing here
  writes to any database.
- Not the source of truth for the three components it currently covers — see
  the fidelity note above. Once the source branches merge, the harness copies
  should be re-synced or replaced with real imports.
