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

### ⚠️ The harness renders UNAUTHENTICATED — read this before judging a capture

There is no session here, ever. That is the point (no DB, no credentials), but
it changes the shell every screenshot is taken inside, so a capture can look
broken for a reason that does not exist in the product:

- `isShellLessRoute()` (`lib/route-classification.ts:217`) returns true whenever
  `status === "unauthenticated"` — on its own, before any `/review/*` rule. So
  `AppLayout` takes its **shell-less** branch (`AppLayout.tsx:291`): a bare
  `<main className="min-h-screen w-full relative z-10">`, no page gutter, no
  sidebar. Authenticated production takes the other branch
  (`AppLayout.tsx:353-354`) instead.
- **The page gutter is restored** by `app/review/harness/layout.tsx`, which is a
  verbatim copy of AppLayout's authenticated content wrapper
  (`mx-auto max-w-[1600px] px-4 sm:px-6 lg:px-10 xl:px-14 2xl:px-20 py-6 lg:py-8 2xl:py-10`).
  Without it, a page that correctly carries no `px-*` of its own — it is
  *supposed* to inherit the gutter — screenshots with its H1 flush at pixel
  column 0 and its header buttons clipped by the right edge. Two "blocker"
  findings were filed against exactly that artifact. **If AppLayout's gutter
  ever changes, change the harness layout too.**
- Some harness pages also carry their own `px-*`/`p-*` wrapper (23 of 65 at the
  time of writing), from before that layout existed. Those now sit inside the
  gutter and read slightly narrower than production. Harmless, but do not add
  new padding to a new harness page — the layout already gives you production's.
- **The sidebar is NOT reproduced, deliberately.** Production puts a 240px
  `hidden lg:flex` rail beside the content (`AppLayout.tsx:345-352`), with a
  `lg:hidden` Sheet drawer below `lg`. The harness has none, so **every capture
  at ≥1024px has ~240px more content width than production**. Judge desktop
  widths with that in mind, and never conclude "the sidebar does not collapse"
  from a harness shot.
- Following from that: a harness page that mounts `<Sidebar />` **bare**
  (`sidebar-resources-nav`, `sidebar-referrals-menu`) is testing the sidebar's
  own internals only. It says nothing about AppLayout's responsive shell —
  AppLayout, not `Sidebar`, owns the `hidden lg:flex` / Sheet-drawer switch.
- Anything else `AppLayout` renders only for a session — impersonation and
  preview-role banners, `TrialGate`, `ReconcileGate`, `HelpWidget` — is absent
  here too.
- Every harness page (`app/review/harness/**/page.tsx`) opens with
  `if (process.env.NODE_ENV === "production") notFound();`. `next build` /
  `next start` / every Vercel deploy always run with `NODE_ENV=production`,
  so **this route tree cannot render in a deployed environment, ever** — it
  only exists under `next dev`. That is the whole security story: no auth
  check needed because there is no reachable production URL.
- Fixture data lives in `e2e/visual/fixtures/*.ts` (plain objects, typed to
  mirror the real component's props — never a live query).
- Rendering components live in `e2e/visual/harness-components/*.tsx`, and are
  scanned by Tailwind (`tailwind.config.ts` `content`). They were not, once —
  any class used only in a harness component was purged, so the harness
  screenshotted the surface unstyled and reported a defect it had created
  itself. Three fidelity levels, used deliberately:
  1. **Verbatim snapshot** — an exact copy of a component that takes no data
     via fetch (props in, callback out). **Last resort, and now unused**: the
     one snapshot this repo had (`PayStructureFormSnapshot.tsx`) is deleted,
     because it drifted exactly as predicted. It kept hardcoded
     blue/emerald/amber/red utilities long after the real
     `components/campaigns/PayStructureForm.tsx` had moved to the themed
     `--color-*` tokens, and it kept a JOIN-wizard lock rule the product had
     since made conditional — so the harness was reviewing a UI that no longer
     shipped. Prefer level 3.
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
- **A level-1/2 copy is a snapshot, not an import.** The source branches
  (`feat/popular-creator-manual-promote`, `fix/inspiration-picker-tabs`,
  `feat/pay-flat-rate-and-freeze-default`) had not merged to `origin/main`
  when this harness was built, so the real files didn't exist on this branch.
  Once a source branch merges, import the real component directly and delete
  the copy — it will otherwise silently drift from the real UI, and then every
  finding raised against it is a finding about dead code.
  `feat/pay-flat-rate-and-freeze-default` has merged and `pay-flat-rate` now
  imports the real form. The two remaining recreations still need this check.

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
2. Add a rendering component under `e2e/visual/harness-components/` — import
   the real one and stub only its transport (level 3) unless that is genuinely
   unreachable; a faithful recreation of just the part under test is the
   fallback, headed with source file + branch + SHA.
3. Add `app/review/harness/<slug>/page.tsx` — copy the `notFound()` gate from
   any existing harness page. Do NOT add a `px-*`/`p-*` wrapper: the page
   gutter comes from `app/review/harness/layout.tsx`, which mirrors what
   AppLayout gives an authenticated page.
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
- Not the source of truth for the components it recreates — see the fidelity
  note above. Once a source branch merges, the harness copy must be replaced
  with a real import.
- **Not the authenticated app shell.** No session, no sidebar, no session-only
  chrome — see the unauthenticated warning above before filing a layout defect
  from a capture.
