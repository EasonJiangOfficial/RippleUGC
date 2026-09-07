import { test, expect } from '@playwright/test';
import { register, uniqueEmail, TEST_USER_PASSWORD, fetchVerificationCode } from './helpers';
import { withPrisma } from './helpers/db';

// Actual local registration, email verification, authentication, decision and
// trial routes. Only provider boundaries are stubbed by the sealed QA lane.
test.use({ storageState: { cookies: [], origins: [] } });

test('fresh creator starts the seven-day grant only after an explicit trial choice', async ({ page }, testInfo) => {
  const email = uniqueEmail();
  const sentAfter = Date.now() - 1000;
  await register(page, email, TEST_USER_PASSWORD, 'Fresh creator trial fixture');
  await expect(page.getByText('Verify Email', { exact: true })).toBeVisible();
  const read = () => withPrisma(async prisma => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: {
      id: true, emailVerified: true, plan: true, trialEndsAt: true,
      creatorTrialOfferAt: true, creatorTrialAcceptedAt: true,
    } });
    const account = await prisma.creditAccount.findUnique({ where: { userId: user.id }, select: { balanceCredits: true } });
    const grants = await prisma.creditLedgerEntry.findMany({ where: { userId: user.id, type: 'GRANT', refType: 'TRIAL' }, select: { amountCredits: true } });
    return { user, balance: Number(account?.balanceCredits ?? 0), grants: grants.map(grant => Number(grant.amountCredits)) };
  });
  const registered = await read();
  expect(registered.user.emailVerified).toBe(false);
  expect(registered.user.plan).toBe('FREE');
  expect(registered.user.trialEndsAt).toBeNull();
  expect(registered.user.creatorTrialAcceptedAt).toBeNull();
  expect(registered.balance).toBe(0);
  expect(registered.grants).toEqual([]);
  await page.getByLabel('6-digit code').fill(await fetchVerificationCode(email, sentAfter));
  const [verification] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/auth/verify-email') && response.request().method() === 'POST'),
    page.getByRole('button', { name: 'Verify & Sign In', exact: true }).click(),
  ]);
  expect(verification.status()).toBe(200);
  await page.waitForURL('**/pricing/decide', { timeout: 30000 });
  const session = await page.request.get('/api/auth/session');
  expect(session.ok()).toBe(true);
  expect((await session.json()).user?.email).toBe(email);
  const beforeChoice = await read();
  expect(beforeChoice.user.emailVerified).toBe(true);
  expect(beforeChoice.user.trialEndsAt).toBeNull();
  expect(beforeChoice.balance).toBe(0);
  const editorJobs = await page.request.get('/api/editor/jobs');
  expect(editorJobs.status()).toBe(403);
  const editing = await page.request.get('/api/editing/requests');
  expect(editing.status()).toBe(200);
  expect((await editing.json()).gate).toMatchObject({ plan: 'FREE', planEligible: false, creditMetered: false, balanceCredits: 0 });
  const balance = await page.request.get('/api/credits/balance');
  expect(balance.status()).toBe(200);
  expect(await balance.json()).toEqual({ metered: false, plan: 'FREE' });
  // Walk the actual questionnaire; never seed its saved-answer shortcut.
  for (let question = 1; question <= 20; question += 1) {
    await expect(page.getByRole('group', { name: new RegExp(`^Question ${question} of \\d+:`) })).toBeVisible();
    const finish = page.getByRole('button', { name: "See what you'd make", exact: true });
    if (await finish.isVisible()) {
      await finish.click();
      break;
    }
    await page.getByRole('button', { name: 'Next', exact: true }).click();
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByRole('button', { name: 'Start my free trial', exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`fresh-decide-${width}.png`), fullPage: true });
  }
  const choiceStarted = Date.now();
  const [accepted] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/pricing/decision/trial') && response.request().method() === 'POST'),
    page.getByRole('button', { name: 'Start my free trial', exact: true }).click(),
  ]);
  expect(accepted.status()).toBe(200);
  const replay = await page.request.post('/api/pricing/decision/trial');
  expect(replay.status()).toBe(200);
  const afterChoice = await read();
  expect(afterChoice.balance).toBe(30);
  expect(afterChoice.grants).toEqual([30]);
  expect(afterChoice.user.creatorTrialAcceptedAt!.getTime()).toBeGreaterThanOrEqual(choiceStarted);
  expect(afterChoice.user.trialEndsAt!.getTime() - afterChoice.user.creatorTrialAcceptedAt!.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
  await expect(page.getByRole('heading', { name: 'Onboarding', exact: true })).toBeVisible({ timeout: 30000 });
  const roadmap = await page.request.get('/api/creator/onboarding-roadmap');
  expect(roadmap.ok()).toBe(true);
  expect((await roadmap.json()).steps.length).toBeGreaterThan(0);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    // The rollout receipt refreshes the authenticated shell once. Let that
    // transition settle before judging the actual page instead of its loader.
    await page.waitForTimeout(2000);
    await expect(page.getByRole('heading', { name: 'Onboarding', exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`fresh-roadmap-${width}.png`), fullPage: true });
  }
});

test('editor signup reaches the application without claiming a creator trial', async ({ page }) => {
  const email = uniqueEmail();
  const sentAfter = Date.now() - 1000;
  await register(page, email, TEST_USER_PASSWORD, 'Editor application fixture', '/become-editor');
  await page.getByLabel('6-digit code').fill(await fetchVerificationCode(email, sentAfter));
  const [verification] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/auth/verify-email') && response.request().method() === 'POST'),
    page.getByRole('button', { name: 'Verify & Sign In', exact: true }).click(),
  ]);
  expect(verification.status()).toBe(200);
  await page.waitForURL('**/become-editor', { timeout: 30000 });
  await expect(page.getByRole('heading', { name: 'Edit for Ripple', exact: true })).toBeVisible();
  const application = await page.request.get('/api/become-editor');
  expect(application.status()).toBe(200);
  expect((await application.json()).state).toBe('none');
  const state = await withPrisma(async prisma => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: {
      id: true, emailVerified: true, plan: true, trialEndsAt: true, creatorTrialAcceptedAt: true,
    } });
    const account = await prisma.creditAccount.findUnique({ where: { userId: user.id }, select: { balanceCredits: true } });
    const grantCount = await prisma.creditLedgerEntry.count({ where: { userId: user.id, type: 'GRANT', refType: 'TRIAL' } });
    return { user, balance: Number(account?.balanceCredits ?? 0), grantCount };
  });
  expect(state.user.emailVerified).toBe(true);
  expect(state.user.plan).toBe('FREE');
  expect(state.user.trialEndsAt).toBeNull();
  expect(state.user.creatorTrialAcceptedAt).toBeNull();
  expect(state.balance).toBe(0);
  expect(state.grantCount).toBe(0);
  // The application destination is not a creator-workspace entitlement bypass.
  await page.goto('/posts/create');
  await page.waitForURL('**/pricing/decide', { timeout: 30000 });
});
