# Testing Guide — RippleUGC / Auto-Poster

Three-tier test stack. Each tier answers a different question, so they're
run independently. CI runs all three; locally you usually only need one.

| Tier | Tooling | Where | What it validates |
|------|---------|-------|-------------------|
| 1 — E2E             | Playwright + Chromium                   | `e2e/`                                              | Cross-cutting user flows in the real running app |
| 2 — Component       | Vitest + jsdom + React Testing Library  | `__tests__/components/*.component.test.tsx`         | Visible behaviour of a single component         |
| 3 — API integration | Vitest (node env) + module-level mocks  | `__tests__/api/*.test.ts`                           | Route handler logic with prisma/queue/SDK mocked |
| 4 — Unit            | Vitest (node env)                       | `__tests__/lib/`, `lib/__tests__/`, `__tests__/worker/` | Pure helpers, schema, worker logic |

## Quick start

```bash
npm test                  # all vitest tests (unit + integration + component)
npm run test:component    # Tier 2 only — jsdom + RTL
npm run test:integration  # Tier 3 only — API route handlers
npm run test:unit         # pure helpers + worker logic
npm run test:e2e          # Tier 1 — Playwright browser tests
npm run test:coverage     # vitest with coverage report
```

## Tier 1 — Playwright E2E (`e2e/`)

Browser-driven tests that click through the actual Next.js app via Chromium.
Covers cross-cutting user flows that span auth, DB, queues, and UI.

**Pre-requisites:**
- Postgres running with `DATABASE_URL` set (use `.env.local`).
- Next.js dev server running on `http://localhost:3000` (`npm run dev`),
  OR set `BASE_URL` to a deployed environment.
- Test user seeded automatically by `e2e/global-setup.ts` (reads
  `TEST_USER_EMAIL` / `TEST_USER_PASSWORD`; falls back to
  `e2e-test@example.com` / `TestPassword123!`).

**Run:**
```bash
npm run dev          # in one terminal
npm run test:e2e     # in another
npm run test:e2e:ui  # interactive watch mode
```

**Coverage matrix (Tier 1):**

| Flow                                    | Spec                                    |
|-----------------------------------------|-----------------------------------------|
| Auth — register / login / verify        | `e2e/auth.spec.ts`                      |
| Post Planner — render, sections, slots  | `e2e/post-planner.spec.ts`              |
| Posts list, create, schedule            | `e2e/posts.spec.ts`                     |
| Dashboard render + metrics              | `e2e/dashboard.spec.ts`                 |
| Campaigns CRUD                          | `e2e/campaigns.spec.ts`                 |
| Admin panel + security                  | `e2e/admin*.spec.ts`                    |
| Calendar grid + filters                 | `e2e/calendar.spec.ts`                  |
| Account connection flows                | `e2e/accounts.spec.ts`                  |
| Tutorial / onboarding                   | `e2e/tutorial.spec.ts`                  |
| Finances / payouts                      | `e2e/finances.spec.ts`                  |
| Responsive layout breakpoints           | `e2e/responsive.spec.ts`                |
| YouTube settings flow                   | `e2e/youtube.spec.ts`                   |

Helpers live in `e2e/helpers.ts` (login, register, navigateTo). External APIs
(Stripe, RapidAPI, PFM) are NOT mocked at this tier — Playwright tests are
sanity checks for happy-path flows against the real app. Use Tier 3 for
detailed mutation paths.

## Tier 2 — Component tests (`__tests__/components/*.component.test.tsx`)

React Testing Library + jsdom. Single component under test, dependencies
stubbed. Verifies visible-from-the-DOM behaviour — what the user sees and
how they interact.

**File naming convention:** any test file that needs jsdom + RTL MUST end
in `.component.test.tsx` and include the directive `// @vitest-environment jsdom`
on the very first line. Other test files keep the fast `node` environment.

**Run:**
```bash
npm run test:component
```

**Coverage matrix (Tier 2):**

| Component                              | Test                                                   |
|----------------------------------------|--------------------------------------------------------|
| `StatusPicker` (creative-phase picker) | `__tests__/components/StatusPicker.component.test.tsx` |
| `ReferenceVideoCell` (link / unlink)   | `__tests__/components/ReferenceVideoCell.component.test.tsx` |
| `SlideoutPanel` (primitive)            | `__tests__/components/SlideoutPanel.component.test.tsx` |
| `KeepLiveForm` (mock-Stripe checkout)  | `__tests__/components/KeepLiveForm.component.test.tsx` |
| `NicheFilterChips` (inspiration page)  | `__tests__/components/NicheFilterChips.component.test.tsx` |

Plus the existing pure-logic component tests (no `.component.` suffix):
- `__tests__/components/PostPlanner.test.ts`
- `__tests__/components/PostPlannerTable.test.ts`
- `__tests__/components/SlideoutPanel.test.ts`
- `__tests__/components/BatchDriveModal.test.ts`
- `__tests__/components/EmptyStatusRow.test.ts`
- `__tests__/components/portfolio-*.test.ts` (scaffold contract tests)

The pure-logic tests extract helpers and unit-test them. The
`.component.test.tsx` files render with RTL and assert on the rendered
DOM. Use the former for fast, deterministic logic coverage; use the
latter when behaviour depends on actual React state, effects, or DOM
event propagation.

## Tier 3 — API integration tests (`__tests__/api/*.test.ts`)

Direct invocation of `app/api/.../route.ts` handlers with `NextRequest`
inputs. Prisma + external APIs are mocked at the module level via
`vi.mock(...)`, so handler logic is exercised end-to-end without
touching real DB or third-party services.

**Run:**
```bash
npm run test:integration
```

**Coverage matrix (Tier 3 — added in this PR):**

| Route                                                     | Test file                                                  |
|-----------------------------------------------------------|------------------------------------------------------------|
| `POST   /api/posts/draft`                                 | `__tests__/api/posts-draft-route.test.ts`                  |
| `POST   /api/posts/draft` (schema)                        | `__tests__/api/posts-draft-schema.test.ts` (existing)      |
| `PATCH  /api/posts/[id]`                                  | `__tests__/api/posts-id-route.test.ts`                     |
| `DELETE /api/posts/[id]`                                  | `__tests__/api/posts-id-route.test.ts`                     |
| `PATCH  /api/posts/[id]/reference-video`                  | `__tests__/api/posts-reference-video-route.test.ts`        |
| `GET    /api/inspiration/niches`                          | `__tests__/api/inspiration-niches-route.test.ts`           |
| `GET    /api/inspiration/videos`                          | `__tests__/api/inspiration-videos-route.test.ts`           |
| `POST   /api/admin/trending-formats/[id]/videos/[videoId]/refetch` | `__tests__/api/admin-trending-formats-refetch-route.test.ts` |
| `POST   /api/portfolio/[id]/checkout`                     | `__tests__/api/portfolio-checkout.test.ts` (existing)      |
| `POST   /api/portfolio/[id]/keep`                         | `__tests__/api/portfolio-keep.test.ts` (existing)          |
| `POST   /api/stripe/webhook` (portfolio branch)           | `__tests__/api/portfolio-webhook-payment.test.ts` (existing) |
| `POST   /api/admin/inspiration` (add creator)             | `__tests__/api/admin-inspiration-add-creator.test.ts` (existing) |
| `GET    /api/admin/usage`                                 | `__tests__/api/admin-usage.test.ts` (existing)             |
| `POST   /api/dashboard` (refresh cap)                     | `__tests__/api/refresh-views-cap.test.ts` (existing)       |
| Portfolio builder (overview/brands/settings/regen/logs)   | `__tests__/api/portfolio-builder-*.test.ts` (existing)     |

External API mocking patterns: see `__tests__/api/portfolio-checkout.test.ts`
for the canonical pattern — mock the lib boundary (not the SDK), use
`vi.fn()` references at module scope, and `vi.clearAllMocks()` in
`beforeEach`. Error classes that the handler does `instanceof` checks
against must be declared INSIDE the `vi.mock(...)` factory and then
re-imported via `await import(...)` — see
`__tests__/api/posts-reference-video-route.test.ts` for the pattern.

Note: an earlier draft of this PR added `msw` as a dependency for
network-layer mocking, but every test in the current Tier-3 set mocks
at the lib boundary (cheaper, more deterministic) and Tier 2 stubs
`global.fetch` directly. `msw` was removed before merge. Re-add it the
first time a test genuinely needs HTTP-level interception (e.g. when
testing a third-party SDK we can't easily mock at the module level).

## Tier 4 — Unit / worker / lib (`__tests__/lib`, `__tests__/worker`, `lib/__tests__`)

Pure-helper tests with no DOM, no mocks. Fast (< 100ms per file).
Run by default with `npm test`.

## Baseline known failures

`__tests__/lib/portfolio-cli-runtime.test.ts` has 2 pre-existing failures
unrelated to the test infrastructure work. The `DEFAULT_CLI_TIMEOUT_MS`
constant was changed from 25m → 40m without updating the test. Track in
the issue queue; not in scope for the test-infra PR.

## Adding a new test

| Want to test...                              | Use                                          |
|----------------------------------------------|----------------------------------------------|
| A pure function / helper                     | `__tests__/lib/foo.test.ts` (node env)       |
| A zod schema or other validation             | `__tests__/api/foo-schema.test.ts` (node)    |
| A route handler with mocked deps             | `__tests__/api/foo-route.test.ts` (node)     |
| A component's visible behaviour              | `__tests__/components/Foo.component.test.tsx` (jsdom + RTL) |
| A full user flow across pages                | `e2e/foo.spec.ts` (Playwright)               |

For RTL/jsdom tests, ALWAYS prefix the file with
`// @vitest-environment jsdom` — otherwise the test runs in `node` and
`window` is undefined.

## CI integration

The three tiers should ideally run as separate CI jobs so a failure in
one (e.g. Playwright flakiness on a slow runner) doesn't mask failures
in the other two:

```yaml
# Pseudo-GitHub Actions
- run: npm run test:unit
- run: npm run test:integration
- run: npm run test:component
- run: npm run test:e2e   # only after a successful Vercel preview deploy
```
