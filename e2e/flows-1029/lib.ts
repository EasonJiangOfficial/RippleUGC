import { expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { register, fetchVerificationCode, TEST_USER_PASSWORD } from '../helpers';
import { withPrisma } from '../helpers/db';

export const SHOTS = path.resolve(__dirname, '../visual/screenshots/flows');
fs.mkdirSync(SHOTS, { recursive: true });

export async function shot(page: Page, name: string): Promise<string> {
  const file = path.join(SHOTS, `${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  return file;
}

/** Record a lane-only test credential in the gitignored creds file (never in output). */
export function recordCred(label: string, email: string): void {
  const file = path.resolve(__dirname, '../../.env.e2eflows-creds');
  fs.appendFileSync(file, `${label}_EMAIL=${email}\n${label}_PASSWORD=${TEST_USER_PASSWORD}\n`);
}

/** Real signup + email verification through the app; returns the user id. */
export async function signUpCreator(page: Page, label: string): Promise<{ email: string; id: string }> {
  const email = `flows-${label}-${Date.now()}@test-autoposter.com`;
  const sentAfter = Date.now() - 1000;
  await register(page, email, TEST_USER_PASSWORD, `Flows ${label}`);
  await page.getByLabel('6-digit code').fill(await fetchVerificationCode(email, sentAfter));
  await page.getByRole('button', { name: 'Verify & Sign In', exact: true }).click();
  await page.waitForURL('**/pricing/decide', { timeout: 30000 });
  recordCred(label.toUpperCase(), email);
  const id = await withPrisma(p => p.user.findUniqueOrThrow({ where: { email }, select: { id: true } })).then(u => u.id);
  return { email, id };
}

export async function startTrial(page: Page, id: string): Promise<void> {
  await page.goto('/pricing/decide');
  await page.getByRole('button', { name: 'Start my free trial', exact: true }).click();
  await expect.poll(() => withPrisma(p => p.user.findUniqueOrThrow({ where: { id }, select: { creatorTrialAcceptedAt: true } })).then(u => u.creatorTrialAcceptedAt), { timeout: 15000 }).not.toBeNull();
}

/** Email + password sign-in on /login (2FA is off in .env.qa). */
export async function fillLogin(page: Page, email: string): Promise<void> {
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(TEST_USER_PASSWORD);
  await page.locator('button[type="submit"]:visible').click();
}

export { withPrisma, TEST_USER_PASSWORD };
