import { test, expect, type Page } from '@playwright/test';
import { signUpCreator, startTrial, shot, withPrisma, SHOTS } from './lib';

test.use({ storageState: { cookies: [], origins: [] } });

const STUB = process.env.QA_STUB_BASE!;
const ORIGIN = process.env.QA_ORIGIN!;
const CALLBACK = `${ORIGIN}/api/oauth/post-for-me/callback`;

/** Mint a YouTube channel on the creator's Post for Me user WITHOUT the app seeing the
 *  callback: the "older channels PFM still lists" from the owner's bug. */
async function mintPfmChannelOutsideApp(userId: string): Promise<string> {
  const a = await fetch(`${STUB}/pfm/v1/social-accounts/auth-url`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ platform: 'youtube', external_id: userId, redirect_url_override: CALLBACK }),
  }).then(r => r.json());
  const r = await fetch(a.url, { redirect: 'manual' });
  return new URL(r.headers.get('location')!).searchParams.get('accountIds')!;
}

async function dealYouTubeRows(dealId: string) {
  return withPrisma(p => p.connectedAccount.findMany({
    where: { campaignId: dealId, platform: 'YOUTUBE', disconnectedAt: null },
    select: { id: true, platformUserId: true, providerAccountId: true, provider: true, username: true },
  }));
}

async function connectYouTubeFromDeal(page: Page, dealId: string, nav: string[], tag: string, sameAccountId?: string) {
  await page.goto(`/campaigns/${dealId}`);
  await page.waitForTimeout(3000);
  const empty = page.getByRole('button', { name: 'Connect YouTube →' }).first();
  // With a channel already on the deal the card keeps only its header "+ Connect" (cards: IG, TikTok, YouTube, FB).
  const btn = (await empty.isVisible().catch(() => false)) ? empty : page.getByRole('button', { name: 'Connect', exact: true }).nth(2);
  console.log('connect control:', tag, await btn.innerText());
  await btn.click();
  const warm = page.getByRole('button', { name: 'I understand, continue' });
  await warm.waitFor({ timeout: 10_000 });
  await shot(page, `f3-${VP}-${tag}-0-warmup-modal`);
  const [maybePopup] = await Promise.all([page.context().waitForEvent('page', { timeout: 8_000 }).catch(() => null), warm.click()]);
  // Desktop opens a popup; mobile (redirect transport) navigates this page itself.
  const popup = maybePopup ?? page;
  if (maybePopup) popup.on('framenavigated', f => { if (f === popup.mainFrame()) nav.push(`popup: ${f.url()}`); });
  // Any confirm / account-choice interstitial in the popup: press its primary action.
  for (let i = 0; i < 6 && !popup.isClosed(); i++) {
    await popup.waitForTimeout(2000).catch(() => undefined);
    if (popup.isClosed() || nav.some(u => u.includes('/api/oauth/post-for-me/callback'))) break;
    const text = await popup.locator('body').innerText().catch(() => '');
    console.log(`popup[${i}] ${popup.url()} :: ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
    await popup.screenshot({ path: `${SHOTS}/f3-${VP}-${tag}-popup-${i}.png` }).catch(() => undefined);
    const cont = popup.getByRole('button').or(popup.getByRole('link')).filter({ hasText: /continue|connect|add|yes/i }).first();
    if (await cont.isVisible().catch(() => false)) {
      const href = await cont.getAttribute('href').catch(() => null);
      console.log('interstitial ->', await cont.innerText(), href);
      if (sameAccountId && href) {
        // Run the app's real start hop (sets its state/cookies), but answer as PFM does on a
        // re-auth of ONE channel: the same social account id. The stub would mint a new one.
        const start = await popup.request.get(new URL(href, popup.url()).toString(), { maxRedirects: 0 });
        console.log('start hop', start.status(), (start.headers()['location'] ?? '').slice(0, 120));
        const cb = new URL(CALLBACK);
        cb.searchParams.set('accountIds', sameAccountId);
        cb.searchParams.set('isSuccess', 'true');
        await popup.goto(cb.toString()).catch(e => console.log('cb goto', String(e).slice(0, 120)));
        break;
      }
      await cont.click().catch(() => undefined);
    }
  }
  if (popup === page) { await page.waitForURL(`**/campaigns/${dealId}**`, { timeout: 30_000 }).catch(() => undefined); return; }
  if (!popup.isClosed()) {
    await popup.waitForTimeout(2000).catch(() => undefined);
    if (!popup.isClosed()) {
      console.log('popup final', popup.url(), (await popup.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300));
      await popup.screenshot({ path: `${SHOTS}/f3-${VP}-${tag}-popup-final.png` }).catch(() => undefined);
    }
  }
}

let VP = 'desktop';
for (const vp of [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
]) test(`flow3 YouTube connect attaches only the chosen channel; reconnect keeps it (${vp.name})`, async ({ page }) => {
  test.setTimeout(300_000);
  VP = vp.name;
  await page.setViewportSize({ width: vp.width, height: vp.height });
  const nav: string[] = [];
  page.on('framenavigated', f => { if (f === page.mainFrame()) nav.push(f.url()); });

  const { id } = await signUpCreator(page, `f3${vp.name}`);
  await startTrial(page, id);
  const deal = await withPrisma(async p => {
    await p.user.update({ where: { id }, data: { onboardingCompleted: true, roadmapMode: 'MANUAL' } });
    return p.campaign.create({ data: { userId: id, name: 'YouTube channel deal' } });
  });
  await page.goto('/roadmap', { waitUntil: 'commit', timeout: 30_000 }).catch(e => console.log('roadmap goto', String(e).slice(0, 80))); await page.waitForTimeout(3000); // rollout guide shown once

  await fetch(`${STUB}/qa/knobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pfm: { oauthCallbackUrl: CALLBACK } }) });
  const older = [await mintPfmChannelOutsideApp(id), await mintPfmChannelOutsideApp(id)];
  console.log('older PFM channels (not picked):', older);

  // 1) Connect: the stub's authorize mints the picked channel B.
  await connectYouTubeFromDeal(page, deal.id, nav, 'connect');
  console.log('nav:\n' + nav.join('\n'));
  await page.waitForTimeout(15000); // let the deal page's connect polls (sync-from-pfm?attach=true) run
  await shot(page, `f3-${vp.name}-1-after-connect`);
  const pfmAccounts = await fetch(`${STUB}/qa/recorded`).then(r => r.json()).catch(() => null);
  const cbUrl = nav.find(u => u.includes('/api/oauth/post-for-me/callback'))?.replace(/^popup: /, '');
  const picked = cbUrl ? new URL(cbUrl).searchParams.get('accountIds') : null;
  console.log('picked (callback accountIds):', picked, 'recorded entries:', Array.isArray(pfmAccounts?.requests ?? pfmAccounts) ? (pfmAccounts.requests ?? pfmAccounts).length : '?');
  let rows = await dealYouTubeRows(deal.id);
  console.log('deal YouTube rows after connect:', JSON.stringify(rows));
  const allYt = await withPrisma(p => p.connectedAccount.findMany({ where: { userId: id, platform: 'YOUTUBE' }, select: { campaignId: true, disconnectedAt: true } }));
  console.log('all creator YouTube rows:', JSON.stringify(allYt));
  const blocks = await page.locator('body').innerText();
  console.log('deal page text:', blocks.replace(/\s+/g, ' ').slice(0, 900));
  expect(picked).toBeTruthy();
  expect(rows).toHaveLength(1);
  expect(rows[0].providerAccountId).toBe(picked);
  for (const o of older) expect(rows.some(r => r.providerAccountId === o)).toBe(false);

  // 2) Reconnect the SAME channel: real app start route + callback; only the provider's
  //    answer is pinned to "the same account id" (what PFM returns on re-auth of one channel).
  nav.length = 0;
  await connectYouTubeFromDeal(page, deal.id, nav, 'reconnect', picked!);
  console.log('reconnect nav:\n' + nav.join('\n'));
  await page.waitForTimeout(15000);
  await shot(page, `f3-${vp.name}-2-after-reconnect`);
  rows = await dealYouTubeRows(deal.id);
  console.log('deal YouTube rows after reconnect:', JSON.stringify(rows));
  expect(rows).toHaveLength(1);
  expect(rows[0].providerAccountId).toBe(picked);
});
