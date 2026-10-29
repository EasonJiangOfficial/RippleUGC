import { test, expect } from '@playwright/test';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { signUpCreator, startTrial, shot, withPrisma } from './lib';

// Sealed-env gap: production CSP is `connect-src 'self' https:`, which refuses the lane's
// http://localhost:9000 MinIO PUT (production S3 is https, so this is not a product defect).
// bypassCSP lets the browser reach the sealed bucket; nothing else about the page changes.
test.use({ storageState: { cookies: [], origins: [] }, bypassCSP: true });

const VIDEO = process.env.FLOWS_VIDEO!;
const s3 = new S3Client({ endpoint: process.env.S3_ENDPOINT, forcePathStyle: true, region: process.env.AWS_REGION ?? 'us-east-1' });

for (const vp of [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  test(`flow2 cover picker reads frames (${vp.name})`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: vp.width, height: vp.height });
    // Sealed-env gap #2: getPublicUrl (lib/storage-url.ts:219) emits
    // https://ripple-qa.s3.us-east-1.amazonaws.com/... (no MEDIA_CDN_URL in the lane), which the
    // railed browser cannot reach. Serve those exact object keys from the lane's MinIO bucket.
    const fromMinio = async (url: string) => {
      const key = decodeURIComponent(new URL(url).pathname.slice(1));
      try {
        const o = await s3.send(new GetObjectCommand({ Bucket: 'ripple-qa', Key: key }));
        const body = Buffer.from(await o.Body!.transformToByteArray());
        return { ok: true, status: 200, contentType: o.ContentType ?? 'application/octet-stream', body };
      } catch (e) {
        return { ok: false, status: 404, contentType: 'text/plain', body: Buffer.from(String(e)) };
      }
    };
    await page.context().route(/ripple-qa\.s3\.us-east-1\.amazonaws\.com/, async route => {
      const r = await fromMinio(route.request().url());
      await route.fulfill({ status: r.status, contentType: r.contentType, body: r.body });
    });
    const { id } = await signUpCreator(page, `f2${vp.name}`);
    await startTrial(page, id);
    await withPrisma(p => p.user.update({ where: { id }, data: { onboardingCompleted: true, roadmapMode: 'MANUAL' } }));
    await withPrisma(async p => {
      const deal = await p.campaign.create({ data: { userId: id, name: 'Cover test deal' } });
      // Fixture account (never a real credential) bound to the deal, same shape as e2e/helpers/connected-account.ts.
      await p.connectedAccount.create({ data: {
        userId: id, campaignId: deal.id, platform: 'INSTAGRAM', provider: 'META_DIRECT',
        platformUserId: `flows-f2-${Date.now()}`, username: 'flows_fixture_ig', accessToken: 'e2e-fixture-not-a-real-token',
      } });
    });

    // First visit after the trial choice shows the rollout guide once (AppLayout rolloutPending); see it, then go on.
    await page.goto('/roadmap', { waitUntil: 'commit', timeout: 30_000 }).catch(e => console.log('roadmap goto', String(e).slice(0, 80)));
    await page.waitForTimeout(4000);
    await page.goto('/posts/create');
    await page.waitForTimeout(4000);
    console.log('composer url', page.url());
    const rm = await page.request.get('/api/creator/onboarding-roadmap').then(r => r.json());
    console.log('roadmap', JSON.stringify({ mode: rm.mode ?? rm.roadmap?.mode, next: rm.nextStep?.href ?? rm.roadmap?.nextStep?.href, keys: Object.keys(rm) }));
    await shot(page, `f2-${vp.name}-0-composer`);
    console.log('composer text:', (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 700));

    const uploads: string[] = [];
    page.on('requestfailed', r => uploads.push(`FAILED ${r.method()} ${r.url().slice(0, 120)} ${r.failure()?.errorText}`));
    page.on('console', m => { if (m.type() === 'error') uploads.push(`CONSOLE ${m.text().slice(0, 200)}`); });
    page.on('request', r => { if (r.method() === 'PUT') uploads.push(`REQ PUT ${r.url().slice(0, 120)}`); });
    page.on('response', r => { if (/upload|videos|presign|s3|9000/.test(r.url())) uploads.push(`${r.request().method()} ${r.status()} ${r.url().slice(0, 140)}`); });
    await page.getByText('I have the video', { exact: false }).first().click();
    await page.waitForTimeout(1500);
    await shot(page, `f2-${vp.name}-0b-post-chosen`);
    console.log('after Post text:', (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 600));
    await page.getByText('Just one', { exact: true }).first().click();
    await page.waitForTimeout(1500);
    console.log('after Just one:', (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 900));
    await shot(page, `f2-${vp.name}-0c-just-one`);
    const fileInput = page.locator('input[type="file"][accept="video/*"]');
    for (let step = 0; step < 6 && (await fileInput.count()) === 0; step++) {
      await page.getByRole('button', { name: 'Continue', exact: true }).first().click();
      await page.waitForTimeout(1200);
      console.log(`step ${step}:`, (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 500));
    }
    await shot(page, `f2-${vp.name}-0d-upload-step`);
    await page.locator('input[type="file"][accept="video/*"]').first().setInputFiles(VIDEO, { timeout: 20_000 });

    // Wait for the composer to own a video row.
    const video = await expect.poll(() => withPrisma(p => p.video.findFirst({ where: { userId: id }, select: { id: true } })), { timeout: 90_000 }).not.toBeNull()
      .then(() => withPrisma(p => p.video.findFirstOrThrow({ where: { userId: id } })));
    console.log('video row', video.id, (video as Record<string, unknown>).status ?? '');
    console.log('uploads:\n' + uploads.join('\n'));
    await page.getByText('Cover image').first().waitFor({ timeout: 60_000 }).catch(async e => {
      console.log('uploads at failure:\n' + uploads.join('\n'));
      console.log('main text:', (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 800));
      throw e;
    });
    await page.getByText('Cover image').first().scrollIntoViewIfNeeded();
    await shot(page, `f2-${vp.name}-1-uploaded`);

    // Open the frame picker.
    const pick = page.getByRole('button', { name: /frame/i }).first();
    console.log('picker button:', await pick.innerText());
    await pick.click();
    await page.getByLabel('Loading frames').waitFor({ state: 'detached', timeout: 120_000 }).catch(() => undefined);
    const slider = page.getByLabel('Cover frame position');
    await slider.waitFor({ timeout: 120_000 });
    await page.waitForTimeout(1000);
    await slider.scrollIntoViewIfNeeded();
    await shot(page, `f2-${vp.name}-2-frames`);
    const strip = await page.request.get(`/api/videos/${video.id}/filmstrip`).then(r => r.json());
    console.log('filmstrip', JSON.stringify(strip));
    expect(strip.status).toBe('ready');
    const img = await fromMinio(strip.url);
    console.log('filmstrip image (same key, from MinIO)', img.status, img.contentType, img.body.length);
    expect(img.ok).toBe(true);
    const tileLoaded = await page.evaluate(() => [...document.querySelectorAll('img, [style*="background"]')]
      .map(el => (el as HTMLImageElement).currentSrc || getComputedStyle(el).backgroundImage).filter(v => /filmstrips/.test(v)));
    console.log('filmstrip referenced in DOM:', JSON.stringify(tileLoaded).slice(0, 300));

    // Pick a later frame and save.
    await slider.focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(500);
    await shot(page, `f2-${vp.name}-3-frame-chosen`);
    const [save] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith(`/api/videos/${video.id}/cover`) && r.request().method() === 'POST'),
      page.getByRole('button', { name: 'Use this frame' }).click(),
    ]);
    const saved = await save.json();
    console.log('save', save.status(), JSON.stringify(saved));
    expect(save.status()).toBe(200);
    expect(typeof saved.frameMs).toBe('number');
    expect(saved.frameMs).toBe(strip.offsetsMs[3]);
    await page.getByTestId('cover-current-frame').waitFor();
    await page.getByTestId('cover-current-frame').scrollIntoViewIfNeeded();
    await shot(page, `f2-${vp.name}-4-saved`);
    console.log('current frame line:', await page.getByTestId('cover-current-frame').innerText());

    // Read it back: API and DB.
    const back = await page.request.get(`/api/videos/${video.id}/cover`).then(r => r.json());
    console.log('GET cover', JSON.stringify(back));
    expect(back.frameMs).toBe(saved.frameMs);
    const row = await withPrisma(p => p.video.findUniqueOrThrow({ where: { id: video.id } }));
    const coverCols = Object.fromEntries(Object.entries(row).filter(([k]) => /cover/i.test(k)));
    console.log('DB video cover columns', JSON.stringify(coverCols));

    // Extra seam (#1862, sharp/libvips in the cover route): an uploaded image WITH a crop
    // is re-cut by sharp at save time. Desktop only, after the frame read-back above.
    if (vp.name === 'desktop') {
      const png = await page.screenshot({ clip: { x: 0, y: 0, width: 360, height: 640 } });
      const up = await page.request.post(`/api/videos/${video.id}/cover`, {
        multipart: { cover: { name: 'c.png', mimeType: 'image/png', buffer: png }, crop: JSON.stringify({ z: 1.5, x: 0.2, y: -0.1 }) },
      });
      const upBody = await up.json();
      console.log('sharp crop upload', up.status(), JSON.stringify(upBody));
      const row2 = await withPrisma(p => p.video.findUniqueOrThrow({ where: { id: video.id }, select: { coverImagePath: true, coverCrop: true } }));
      console.log('DB after crop upload', JSON.stringify(row2));
    }
  });
}
