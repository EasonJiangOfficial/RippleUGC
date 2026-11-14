import { test as setup, expect } from '@playwright/test';
import { ADMIN_STORAGE_STATE, login } from './helpers';

setup('authenticate once as the local admin', async ({ page }) => {
  const email = process.env.TEST_ADMIN_EMAIL;
  const password = process.env.TEST_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD;
  setup.skip(!email || !password, 'No local admin credentials configured');
  await login(page, email!, password!, '/admin', { clearCookies: true });
  const response = await page.request.get('/api/auth/session');
  expect(response.ok()).toBe(true);
  const session = await response.json();
  expect(session.user?.email).toBe(email!.trim().toLowerCase());
  expect(session.user?.adminRole).toBe('ADMIN');
  await expect(page.getByRole('heading', { name: 'Admin', exact: true }).first()).toBeVisible();
  await page.context().storageState({ path: ADMIN_STORAGE_STATE });
});
