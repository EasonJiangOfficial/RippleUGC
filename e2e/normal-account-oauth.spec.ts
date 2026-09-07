import { test, expect } from '@playwright/test';
import { register, uniqueEmail, TEST_USER_PASSWORD, fetchVerificationCode } from './helpers';
import { withPrisma } from './helpers/db';
import { completeCreatorSetup } from './helpers/onboarding';

test.use({ storageState: { cookies: [], origins: [] } });
test('normal TikTok OAuth callback binds only the authenticated owner and replays once', async ({ page }, testInfo) => {
  test.setTimeout(60000);
  const email = uniqueEmail();
  const sentAfter = Date.now() - 1000;
  await register(page, email, TEST_USER_PASSWORD, 'Normal OAuth fixture');
  await page.getByLabel('6-digit code').fill(await fetchVerificationCode(email, sentAfter));
  await page.getByRole('button', { name: 'Verify & Sign In', exact: true }).click();
  await page.waitForURL('**/pricing/decide');
  expect((await page.request.post('/api/pricing/decision/trial')).status()).toBe(200);
  // Use the supported manual checklist actions, not synthetic Discord
  // membership. Real Discord OAuth is outside this provider fixture.
  await completeCreatorSetup(page);
  const stub = process.env.QA_STUB_BASE!;
  const callback = `${process.env.QA_ORIGIN}/api/oauth/post-for-me/callback`;
  const owner = await withPrisma(prisma => prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } }));
  const initial = await withPrisma(prisma => prisma.connectedAccount.findMany({ where: { userId: owner.id }, select: { id: true } }));
  // Reconcile may retire missing provider accounts. Refuse to run this scoped
  // provider fixture against an identity that already has any PFM history.
  expect(await withPrisma(prisma => prisma.connectedAccount.count({ where: { userId: owner.id, provider: 'POST_FOR_ME' } }))).toBe(0);
  let providerAccountId: string | null = null;
  const arm = async (oauthCallbackUrl: string | null) => {
    const response = await fetch(`${stub}/qa/knobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pfm: { oauthCallbackUrl } }) });
    expect(response.status).toBe(200);
  };
  try {
    await arm(callback);
    // The start is real and writes the app's own transport/return cookies.
    const start = await page.request.get('/api/oauth/tiktok?pfm_confirm_account=1&transport=redirect', { maxRedirects: 0 });
    expect(start.status()).toBe(307);
    const providerUrl = start.headers().location;
    expect(new URL(providerUrl).origin).toBe(new URL(stub).origin);
    const authorized = await page.request.get(providerUrl, { maxRedirects: 0 });
    expect(authorized.status()).toBe(302);
    const returned = new URL(authorized.headers().location);
    expect(returned.origin + returned.pathname).toBe(callback);
    providerAccountId = returned.searchParams.get('accountIds');
    expect(providerAccountId).toMatch(/^sa_qa/);
    // Query-string identity never grants authority over a different creator.
    returned.searchParams.set('uid', 'qa-unrelated-owner');
    const completed = await page.request.get(returned.toString(), { maxRedirects: 0 });
    expect(completed.status()).toBe(303);
    expect(completed.headers().location).toContain('success=tiktok');
    const read = () => withPrisma(prisma => prisma.connectedAccount.findMany({ where: { providerAccountId }, select: { id: true, userId: true, provider: true, platform: true, campaignId: true, disconnectedAt: true } }));
    const linked = await read();
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({ userId: owner.id, provider: 'POST_FOR_ME', platform: 'TIKTOK', campaignId: null, disconnectedAt: null });
    // Completion consumes the OAuth cookies; a bare repeat is correctly
    // refused by the crawler/unsolicited-callback guard, with no DB change.
    expect((await page.request.get(returned.toString(), { maxRedirects: 0 })).status()).toBe(404);
    expect(await read()).toEqual(linked);
    // Restart through the real start route to verify reconciliation itself is
    // idempotent with a valid connection context and the same provider ID.
    expect((await page.request.get('/api/oauth/tiktok?pfm_confirm_account=1&transport=redirect', { maxRedirects: 0 })).status()).toBe(307);
    const replay = await page.request.get(returned.toString(), { maxRedirects: 0 });
    expect(replay.status()).toBe(303);
    expect(await read()).toEqual(linked);
    const foreign = new URL(returned);
    foreign.searchParams.set('accountIds', 'sa_qa_unrelated');
    expect((await page.request.get('/api/oauth/tiktok?pfm_confirm_account=1&transport=redirect', { maxRedirects: 0 })).status()).toBe(307);
    const refused = await page.request.get(foreign.toString(), { maxRedirects: 0 });
    expect(refused.status()).toBe(303);
    expect(refused.headers().location).toContain('error=');
    expect(await read()).toEqual(linked);
    await page.goto(completed.headers().location);
    await expect(page.getByRole('heading', { name: 'Your accounts', exact: true })).toBeVisible();
    await expect(page.getByText('qa_tiktok_business', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Connecting TikTok account/)).not.toBeVisible({ timeout: 30000 });
    await page.waitForTimeout(2000);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: testInfo.outputPath(`normal-account-${width}.png`), fullPage: true });
    }
  } finally {
    await arm(null);
    if (providerAccountId) await withPrisma(prisma => prisma.connectedAccount.deleteMany({ where: { userId: owner.id, provider: 'POST_FOR_ME', providerAccountId, id: { notIn: initial.map(row => row.id) } } }));
  }
});
