import { type Page, expect } from '@playwright/test';

// ─── Test user credentials (env vars with fallbacks) ────────────────────────

export const TEST_USER_EMAIL = process.env.TEST_USER_EMAIL || 'e2e-test@example.com';
export const TEST_USER_PASSWORD = process.env.TEST_USER_PASSWORD || 'TestPassword123!';
export const TEST_USER_NAME = process.env.TEST_USER_NAME || 'E2E Test User';
export const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

// ─── Unique email generator for registration tests ─────────────────────────

export function uniqueEmail(): string {
  const ts = Date.now();
  return `e2e-${ts}@test-autoposter.com`;
}

// ─── Login helper ───────────────────────────────────────────────────────────
// Fills the login form at /login and submits. The login page uses:
//   - placeholder="Email address" (type=email)
//   - placeholder="Password" (type=password)
//   - Button text "Sign In"

export async function login(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  // Login page uses placeholder="you@domain.com" for the email field
  // and "Enter dashboard →" for the submit button (updated from "Sign In")
  const emailInput = page.getByPlaceholder('you@domain.com').or(page.getByPlaceholder('Email address'));
  await emailInput.fill(email);
  const passwordInput = page.getByPlaceholder('••••••••').or(page.getByPlaceholder('Password'));
  await passwordInput.fill(password);
  const submitBtn = page.getByRole('button', { name: /Enter dashboard|Sign In/i });
  await submitBtn.click();
}

// ─── Register helper ────────────────────────────────────────────────────────
// Registration page at /register uses:
//   - Role selector buttons ("I'm a Creator" / "I'm a Brand")
//   - placeholder="Full Name" or "Company Name" depending on role
//   - placeholder="Email address"
//   - placeholder="Password"
//   - Button text "Continue"
// After submitting, it moves to a verification step.

export async function register(
  page: Page,
  email: string,
  password: string,
  name: string,
): Promise<void> {
  await page.goto('/register');
  // Default role is CREATOR — "I'm a Creator" is pre-selected
  await page.getByPlaceholder('Full Name').fill(name);
  await page.getByPlaceholder('Email address').fill(email);
  await page.getByPlaceholder('Password').fill(password);
  await page.getByRole('button', { name: 'Continue' }).click();
}

// ─── Toast helper ───────────────────────────────────────────────────────────
// The toast system renders in a fixed container at top-right with role-based
// divs. Toast text appears in a <p> inside the toast component.

export async function waitForToast(page: Page, text?: string): Promise<void> {
  if (text) {
    await expect(page.locator('text=' + text).first()).toBeVisible({ timeout: 10_000 });
  } else {
    // Wait for any toast to appear (fixed top-4 right-4 container)
    await expect(
      page.locator('.fixed.top-4.right-4 >> visible=true').first(),
    ).toBeVisible({ timeout: 10_000 });
  }
}

// ─── Navigate helper ────────────────────────────────────────────────────────

export async function navigateTo(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: 'networkidle' });
}

// ─── Wait for app to load (spinner gone) ────────────────────────────────────

export async function waitForPageReady(page: Page): Promise<void> {
  // Wait for the main loading spinner to disappear
  await page.waitForLoadState('networkidle');
}
