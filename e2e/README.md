# E2E Tests — Auto-Poster

End-to-end tests using [Playwright](https://playwright.dev) for the Auto-Poster Next.js application.

## Setup

```bash
# Install Playwright as a dev dependency
npm install -D @playwright/test

# Install Chromium browser binary
npx playwright install chromium
```

## Running Tests

```bash
# Run all E2E tests
npx playwright test

# Run a specific test file
npx playwright test e2e/auth.spec.ts
npx playwright test e2e/dashboard.spec.ts

# Run tests with browser UI visible
npx playwright test --headed

# Run in debug mode (step through tests)
npx playwright test --debug
```

## Viewing Reports

```bash
npx playwright show-report
```

## Environment Variables

| Variable            | Required | Default                      | Description                      |
| ------------------- | -------- | ---------------------------- | -------------------------------- |
| `BASE_URL`          | No       | this checkout's `.next/dev/lock` | App URL to test against       |
| `TEST_USER_EMAIL`   | Yes      | `e2e-test@example.com`       | Pre-registered test user email   |
| `TEST_USER_PASSWORD`| Yes      | `TestPassword123!`           | Test user password               |
| `TEST_USER_NAME`    | No       | `E2E Test User`              | Test user display name           |
| `ADMIN_PASSWORD`    | No       | _(empty — admin tests skip)_ | Admin panel password             |

## Test Structure

| File                  | Coverage                                         |
| --------------------- | ------------------------------------------------ |
| `auth.spec.ts`        | Registration, login, logout, rate limiting        |
| `accounts.spec.ts`    | Connected accounts page, OAuth redirect buttons   |
| `campaigns.spec.ts`   | Campaign CRUD, list view                         |
| `posts.spec.ts`       | Create post form, filters, upload modes           |
| `dashboard.spec.ts`   | Dashboard stats, greeting, refresh button         |
| `calendar.spec.ts`    | Calendar views (month/week/day), navigation       |
| `finances.spec.ts`    | Finances summary, CSV export, campaign filter     |
| `admin.spec.ts`       | Admin password gate, settings tab                 |
| `responsive.spec.ts`  | Mobile viewport rendering, no horizontal overflow |
| `security.spec.ts`    | Unauthenticated redirects, API 401 responses      |

## Prerequisites

The test suite requires a running instance of the application with:

1. A database with at least one pre-registered test user matching `TEST_USER_EMAIL`/`TEST_USER_PASSWORD`
2. **This worktree's own `npm run dev` running.** The suite no longer guesses
   `http://localhost:3000`: every worktree on this machine runs its own dev
   server and whichever booted first owns 3000, so that guess silently drove a
   *different* branch's app and blamed this one for its failures. Playwright
   now reads `.next/dev/lock` — which `next dev` writes per directory — and
   refuses to start if it is missing or names a dead pid. Set `BASE_URL` only
   to aim somewhere deliberate (a preview deploy, a production build).

Start the app before running tests:

```bash
npm run dev
```
