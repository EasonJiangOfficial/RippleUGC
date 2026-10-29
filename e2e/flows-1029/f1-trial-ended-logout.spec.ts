import { test, expect } from '@playwright/test';
import { signUpCreator, startTrial, fillLogin, shot, withPrisma } from './lib';

test.use({ storageState: { cookies: [], origins: [] } });

const DAY = 86_400_000;

for (const vp of [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  test(`flow1 trial ended -> decide -> log out (${vp.name})`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: vp.width, height: vp.height });

    const { email, id } = await signUpCreator(page, `f1${vp.name}`);
    await startTrial(page, id);
    // End the trial: accepted 8 days ago, so both clocks are in the past.
    await withPrisma(p => p.user.update({
      where: { id },
      data: { creatorTrialAcceptedAt: new Date(Date.now() - 8 * DAY), trialEndsAt: new Date(Date.now() - DAY) },
    }));
    const plan = await page.request.get('/api/user/plan').then(r => r.json());
    console.log('plan.needsDecision', plan.needsDecision);

    // Log in from the landing page, as the owner did.
    await page.context().clearCookies();
    await page.goto('/');
    await shot(page, `f1-${vp.name}-0-landing`);
    let loginLink = page.getByRole('link', { name: /^(log ?in|sign ?in)$/i }).first();
    if (!(await loginLink.isVisible().catch(() => false))) {
      const menu = page.getByRole('button', { name: /menu/i }).first();
      if (await menu.isVisible().catch(() => false)) await menu.click();
      loginLink = page.getByRole('link', { name: /^(log ?in|sign ?in)$/i }).first();
    }
    await loginLink.click();
    await page.waitForURL('**/login**');
    await fillLogin(page, email);
    await page.waitForURL('**/pricing/decide', { timeout: 30000 });
    await page.getByRole('button', { name: 'Log out' }).first().waitFor();
    await page.waitForTimeout(1500);
    await shot(page, `f1-${vp.name}-1-decide`);

    const text = await page.locator('body').innerText();
    console.log(`---- decide text (${vp.name}) ----\n${text}\n----`);
    for (const label of ['Lite', 'Pro', 'Max']) {
      await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
    }
    // The page opens on Yearly ($24/mo billed annually); Monthly is the $29 list price.
    const sw = page.getByRole('switch', { name: 'Toggle yearly billing' });
    await expect(sw).toBeChecked();
    await sw.click();
    await expect(sw).not.toBeChecked();
    await page.waitForTimeout(500);
    await shot(page, `f1-${vp.name}-1b-decide-monthly`);
    const monthly = await page.locator('body').innerText();
    console.log(`---- monthly text (${vp.name}) ----\n${monthly.slice(0, 900)}\n----`);
    expect(monthly).toMatch(/Lite[\s\S]*?\$29\s*\/mo/);
    expect(monthly).not.toMatch(/credit/i);
    expect(monthly).not.toMatch(/How many videos do you make/i);
    expect(text).toMatch(/1 UGC deal\b/i);
    expect(text).toMatch(/5 posts a day/i);
    expect(text).not.toMatch(/How many videos do you make/i);
    expect(text).not.toMatch(/\b0?\d\s*\/\s*10\b/);
    expect(text).not.toMatch(/credit/i);

    // Log out ends the session.
    await page.getByRole('button', { name: 'Log out' }).first().click();
    await page.waitForURL('**/login**', { timeout: 30000 });
    await shot(page, `f1-${vp.name}-2-after-logout`);
    const session = await page.request.get('/api/auth/session').then(r => r.json());
    expect(session?.user).toBeFalsy();
    await page.goto('/posts/create');
    await page.waitForURL('**/login**', { timeout: 30000 });
    await shot(page, `f1-${vp.name}-3-protected-redirect`);
    console.log('protected page landed on', page.url());
  });
}
