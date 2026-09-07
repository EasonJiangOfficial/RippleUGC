import { expect, type Page } from '@playwright/test';

/** Admin projects share a real password/2FA session, not thirteen fresh logins. */
export async function assertAdminSession(page: Page): Promise<void> {
  const response = await page.request.get('/api/auth/session');
  expect(response.ok()).toBe(true);
  const session = await response.json();
  expect(session.user?.email).toBe(process.env.TEST_ADMIN_EMAIL?.trim().toLowerCase());
  expect(session.user?.adminRole).toBe('ADMIN');
}
