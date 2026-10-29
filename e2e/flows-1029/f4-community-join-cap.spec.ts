import { test, expect, type Page } from '@playwright/test';
import { signUpCreator, shot, withPrisma } from './lib';

test.use({ storageState: { cookies: [], origins: [] } });

async function seedMaster(orgType: 'BRAND' | 'COMMUNITY', tag: string) {
  return withPrisma(async p => {
    const org = await p.user.create({
      data: {
        email: `flows-org-${tag}-${Date.now()}@test-autoposter.com`,
        name: `QA ${orgType} ${tag}`, role: 'BRAND', orgType, brandName: `QA ${orgType === 'COMMUNITY' ? 'Community' : 'Brand'} ${tag}`,
        emailVerified: true,
      },
    });
    const code = `flows${orgType.toLowerCase()}${Date.now()}`;
    const master = await p.campaign.create({
      data: { userId: org.id, brandId: org.id, name: `QA ${orgType} program ${tag}`, inviteCode: code },
    });
    return { orgId: org.id, masterId: master.id, code };
  });
}

async function visibleText(page: Page) {
  return page.locator('body').innerText();
}

for (const vp of [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  test(`flow4 community join skips the deal cap (${vp.name})`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const { id } = await signUpCreator(page, `f4${vp.name}`);

    // New Lite (1 UGC deal), decided, with one active deal of its own: AT the cap.
    await withPrisma(async p => {
      await p.user.update({
        where: { id },
        data: { plan: 'LITE', stripeSubscriptionId: 'admin-override', trialDecisionMade: true, onboardingCompleted: true },
      });
      await p.campaign.create({ data: { userId: id, name: 'My only deal' } });
    });
    const community = await seedMaster('COMMUNITY', vp.name);

    // Control: the account IS at its cap — creating a second own UGC deal is refused.
    // (Current main also exempts every program/brand replica from the cap, see
    // lib/campaign/join-campaign.ts countsTowardDealCap, so a brand join is not a control.)
    const ctrl = await page.request.post('/api/campaigns', { data: { name: 'Second own deal' } });
    const ctrlBody = await ctrl.json();
    console.log('control own-deal create', ctrl.status(), JSON.stringify(ctrlBody).slice(0, 300));
    expect(ctrl.status()).toBe(403);
    expect(String(ctrlBody.error)).toMatch(/includes 1 UGC Deal/);
    expect(String(ctrlBody.error)).not.toMatch(/\bfree\b/i);

    // The community join.
    await page.goto(`/invite/${community.code}`);
    const join = page.getByRole('button', { name: /^Join /i });
    await join.waitFor();
    const before = await visibleText(page);
    await shot(page, `f4-${vp.name}-1-community-invite`);
    const [res] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/campaigns/connect')),
      join.click(),
    ]);
    const body = await res.json();
    console.log('community join', res.status(), JSON.stringify(body).slice(0, 400));
    const toast = page.getByText(/Joined|linked/i).first();
    await toast.waitFor({ timeout: 10_000 }).catch(() => undefined);
    const toastText = await toast.innerText().catch(() => '(no toast text found)');
    console.log('toast:', toastText);
    await shot(page, `f4-${vp.name}-2-after-join-toast`);
    await page.waitForURL(`**/community-view/${community.orgId}**`, { timeout: 30000 });
    await page.waitForTimeout(2500);
    await shot(page, `f4-${vp.name}-3-community-view`);
    const after = await visibleText(page);
    console.log('community-view text:', after.replace(/\s+/g, ' ').slice(0, 800));

    expect(res.status()).toBe(201);
    expect(body.upgradeRequired).toBeUndefined();
    expect(body.redirectTo).toBe(`/community-view/${community.orgId}`);
    for (const t of [before, toastText, after, JSON.stringify(body)]) expect(t).not.toMatch(/\bfree\b/i);
    expect(after).not.toMatch(/UGC deal.*(limit|cap)|includes 1 UGC Deal/i);

    const rows = await withPrisma(p => p.campaign.findMany({
      where: { userId: id, archivedAt: null }, select: { name: true, brandId: true },
    }));
    console.log('creator active campaigns', JSON.stringify(rows));
    expect(rows.some(r => r.brandId === community.orgId)).toBe(true);
  });
}
