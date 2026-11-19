/**
 * MCP connector — the sealed-lane E2E (docs/plans/mcp-connector-spec.md §9.4).
 *
 *   MCP_ISSUER=<lane origin> TEST_ADMIN_EMAIL=… scripts/qa/infra/qa.sh playwright --project=setup-admin
 *   MCP_ISSUER=<lane origin> TEST_ADMIN_EMAIL=… scripts/qa/infra/qa.sh playwright --reporter=list e2e/mcp-connector.spec.ts
 *
 * ONE test, 28 named steps. A step that fails is recorded and the rest keep
 * going; a step whose input came from a failed step is recorded as BLOCKED.
 * The test fails at the end if any step did not pass, and the step table is
 * written to artifacts/mcp-e2e/steps.json. Screenshots go to the same folder.
 *
 * Seeding uses the real paths only: the CIMD cache key the app reads (no test
 * bypass in product code), Prisma rows, and a tiny MP4 in the lane's MinIO.
 * afterAll removes every row and object it created and restores the mode.
 */
import { test, expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import IORedis from 'ioredis';
import { ADMIN_STORAGE_STATE, STORAGE_STATE, TEST_USER_EMAIL } from './helpers';
import { withPrisma } from './helpers/db';
import { connectAccountForTestUser, disconnectAccountForTestUser } from './helpers/connected-account';
import { uploadBuffer, objectExists, deleteStorageObject } from '@/lib/storage';
import { getKeyPrefix } from '@/lib/redis-namespace';
import { CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS } from '@/lib/connected-account/forbidden-response-fields';

test.use({ trace: 'on' });

const ORIGIN = (process.env.QA_ORIGIN ?? '').replace(/\/+$/, '');
const RESOURCE = `${ORIGIN}/api/mcp`;
const CLIENT_ID = 'https://claude.ai/oauth/claude-code-client-metadata';
const REDIRECT = 'http://127.0.0.1:53682/callback';
const ART = path.resolve('artifacts/mcp-e2e');
const RUN = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
const MARK = `e2e-mcp-${RUN}`;
const PROTOCOL = '2025-11-25';
const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const KEY = (k: string) => `${getKeyPrefix()}${k}`;

type Outcome = { step: string; status: 'pass' | 'fail' | 'blocked'; detail?: string };
type Pair = { access_token: string; refresh_token: string; scope: string };

/** Offset-bearing local ISO time for an instant, in `tz`. */
function inZone(date: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23', timeZoneName: 'longOffset',
  }).formatToParts(date);
  const p = (t: string) => parts.find(x => x.type === t)!.value;
  const off = p('timeZoneName').replace('GMT', '') || '+00:00';
  return `${p('year')}-${p('month')}-${p('day')}T${p('hour')}:${p('minute')}:${p('second')}${off}`;
}
/** `days` from now, at 10:00 wall time in `tz`, with that day's offset. */
function tenAm(tz: string, days: number): string {
  const day = inZone(new Date(Date.now() + days * 86400_000), tz).slice(0, 10);
  const off = inZone(new Date(`${day}T15:00:00Z`), tz).slice(19);
  return `${day}T10:00:00${off}`;
}
function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}
/** Every tool name a snapshot file pins (spec §8: the four per-lens snapshots). */
function snapshotNames(file: string): string[] {
  return [...fs.readFileSync(path.resolve(file), 'utf8').matchAll(/"name": "([a-z_]+)",/g)].map(m => m[1]);
}
/** Every key path in a JSON value, for the forbidden-field walk. */
function keysDeep(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach(v => keysDeep(v, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { out.push(k); keysDeep(v, out); }
  return out;
}

test.describe('MCP connector — sealed QA lane (§9.4)', () => {
  test.describe.configure({ timeout: 15 * 60_000 });

  const seed = {
    userId: '', igId: '', tiktokId: '', trackingId: '', archivedIgId: '', dealId: '', archivedDealId: '',
    videoId: '', goneVideoId: '', storagePath: `videos/mcp-e2e/${RUN}.mp4`, priorMode: 'OFF', postIds: [] as string[], uploadVideoIds: [] as string[],
  };
  let redis: IORedis;

  test.beforeAll(async ({ playwright }) => {
    // The consent-page wait below can take up to 90 s, plus a first dev compile.
    // Keep the describe's 15-minute budget for this hook; do not lower it.
    test.setTimeout(15 * 60_000);
    expect(ORIGIN, 'QA_ORIGIN comes from scripts/qa/infra/env.sh').toMatch(/^http:\/\/localhost:\d+$/);
    fs.mkdirSync(ART, { recursive: true });
    redis = new IORedis(process.env.REDIS_URL!, { lazyConnect: true, maxRetriesPerRequest: 1 });
    await redis.connect();
    // §9.4 setup: the real CIMD cache path. Loopback matching ignores the port.
    await redis.set(KEY(`mcp:cimd:${sha(CLIENT_ID)}`), JSON.stringify({
      doc: { client_id: CLIENT_ID, redirect_uris: ['http://127.0.0.1/callback', 'http://localhost/callback'], token_endpoint_auth_method: 'none', client_name: 'Claude Code' },
      fetchedAt: Date.now(),
    }), 'EX', 3600);

    await connectAccountForTestUser();
    await uploadBuffer(seed.storagePath, Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex'), 'video/mp4');
    await withPrisma(async prisma => {
      const settings = await prisma.siteSettings.findUnique({ where: { id: 'default' }, select: { mcpConnectorMode: true } });
      seed.priorMode = settings?.mcpConnectorMode ?? 'OFF';
      await prisma.siteSettings.upsert({ where: { id: 'default' }, create: { id: 'default', mcpConnectorMode: 'ALL' }, update: { mcpConnectorMode: 'ALL' } });
      const user = await prisma.user.findUniqueOrThrow({ where: { email: TEST_USER_EMAIL } });
      seed.userId = user.id;
      // Stale grants from an aborted run would change the bubble and Settings states.
      await prisma.mcpGrant.deleteMany({ where: { userId: user.id } });
      const deal = await prisma.campaign.create({ data: { userId: user.id, name: `MCP E2E deal ${RUN}` } });
      const archived = await prisma.campaign.create({ data: { userId: user.id, name: `MCP E2E archived ${RUN}`, archivedAt: new Date() } });
      seed.dealId = deal.id; seed.archivedDealId = archived.id;
      const ig = await prisma.connectedAccount.findFirstOrThrow({ where: { userId: user.id, platformUserId: 'e2e-fixture-connected-account' } });
      await prisma.connectedAccount.update({ where: { id: ig.id }, data: { campaignId: deal.id } });
      seed.igId = ig.id;
      seed.tiktokId = (await prisma.connectedAccount.create({ data: {
        userId: user.id, platform: 'TIKTOK', provider: 'TIKTOK_DIRECT', platformUserId: `${MARK}-tt`, username: 'e2e_mcp_tiktok',
        accessToken: 'e2e-fixture-not-a-real-token', campaignId: deal.id,
      } })).id;
      seed.trackingId = (await prisma.connectedAccount.create({ data: {
        userId: user.id, platform: 'INSTAGRAM', provider: 'PUBLIC_HANDLE', platformUserId: `${MARK}-track`, username: 'e2e_mcp_tracking',
        accessToken: '', campaignId: deal.id,
      } })).id;
      // An account on the archived deal, so the archived-deal negative passes the
      // MCP's deal-account check and is refused by the route's plannable check.
      seed.archivedIgId = (await prisma.connectedAccount.create({ data: {
        userId: user.id, platform: 'INSTAGRAM', provider: 'META_DIRECT', platformUserId: `${MARK}-arch`, username: 'e2e_mcp_archived',
        accessToken: 'e2e-fixture-not-a-real-token', campaignId: archived.id,
      } })).id;
      seed.videoId = (await prisma.video.create({ data: {
        userId: user.id, filename: `${MARK}-ok.mp4`, storagePath: seed.storagePath, sizeBytes: BigInt(24), mimeType: 'video/mp4', durationSec: 1,
      } })).id;
      seed.goneVideoId = (await prisma.video.create({ data: {
        userId: user.id, filename: `${MARK}-gone.mp4`, storagePath: `videos/mcp-e2e/${RUN}-gone.mp4`, sizeBytes: BigInt(24), mimeType: 'video/mp4', clipsDeletedAt: new Date(),
      } })).id;
    });

    // The consent page reads the mode in mcpAvailableFor through getSiteSettings
    // (lib/site-settings.ts: a module-level cache, 30 s). The /api/mcp poll in
    // the test does not prove the page sees ALL. The lane's prior mode is OFF
    // (read 2026-11-18), so in round 3 /api/mcp answering 401 meant the route
    // saw ALL, and the consent page still refused with mode_off. The route and the page
    // hold separate copies of that cache, and the page's copy can still hold OFF
    // from before beforeAll (guess: from the setup project's sign-in). An
    // unauthenticated /api/mcp also answers 401 under ADMIN. So wait on the page
    // itself, as the test user: one authorize, then reload the consent page until
    // it renders the write toggle (a refusal card carries data-refusal instead).
    // The authorize route reads the same cache (503 while it holds OFF), so it
    // is polled too, until it issues one request id. 5 s apart: authorize
    // allows 30 a minute per IP and steps 3-5 authorize again right after.
    const probe = await playwright.request.newContext({ baseURL: ORIGIN, storageState: STORAGE_STATE });
    try {
      const { challenge } = pkce();
      const u = new URL('/api/mcp-oauth/authorize', ORIGIN);
      for (const [k, v] of Object.entries({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'probe', resource: RESOURCE })) u.searchParams.set(k, v);
      let consent: string | null = null;
      let last = 'no response';
      try {
        await expect.poll(async () => {
          if (!consent) {
            const az = await probe.get(u.toString(), { maxRedirects: 0, failOnStatusCode: false });
            last = `authorize HTTP ${az.status()}`;
            if (az.status() !== 302) return false;
            const loc = new URL(az.headers()['location'], ORIGIN);
            consent = `${loc.pathname}${loc.search}`;
          }
          const res = await probe.get(consent, { failOnStatusCode: false, timeout: 90_000 });
          const html = await res.text();
          last = `consent page HTTP ${res.status()}, data-refusal=${html.match(/data-refusal="([^"]*)"/)?.[1] ?? 'none'}`;
          return html.includes('consent-write-toggle');
        }, { timeout: 90_000, intervals: [5_000] }).toBe(true);
      } catch {
        throw new Error(`beforeAll: within 90 s the consent page never showed the connector enabled for the test user after mode ALL was written (last: ${last}). The site-settings cache or another refusal is in the way.`);
      }
      console.log(`[mcp-e2e] consent page sees the connector enabled (${last})`);
    } finally { await probe.dispose(); }
  });

  test.afterAll(async () => {
    await withPrisma(async prisma => {
      const posts = await prisma.scheduledPost.findMany({ where: { userId: seed.userId, OR: [{ id: { in: seed.postIds } }, { videoId: { in: [seed.videoId, seed.goneVideoId] } }] }, select: { id: true } });
      const ids = posts.map(p => p.id);
      await prisma.batchOperation.deleteMany({ where: { userId: seed.userId, batchRunId: { startsWith: 'mcp_' } } }).catch(e => console.warn('[mcp-e2e cleanup] batchOperation', e));
      await prisma.scheduledPost.deleteMany({ where: { id: { in: ids } } }).catch(e => console.warn('[mcp-e2e cleanup] posts', e));
      await prisma.mcpGrant.deleteMany({ where: { userId: seed.userId } });
      await prisma.video.deleteMany({ where: { id: { in: [seed.videoId, seed.goneVideoId, ...seed.uploadVideoIds].filter(Boolean) } } }).catch(e => console.warn('[mcp-e2e cleanup] videos', e));
      // A create_upload that made a row and then errored returns no id; catch it by name.
      if (seed.userId) await prisma.video.deleteMany({ where: { userId: seed.userId, filename: { startsWith: MARK } } }).catch(e => console.warn('[mcp-e2e cleanup] videos by name', e));
      await prisma.connectedAccount.deleteMany({ where: { platformUserId: { in: [`${MARK}-tt`, `${MARK}-track`, `${MARK}-arch`] } } });
      await prisma.campaign.deleteMany({ where: { id: { in: [seed.dealId, seed.archivedDealId].filter(Boolean) } } }).catch(e => console.warn('[mcp-e2e cleanup] campaigns', e));
      await prisma.siteSettings.update({ where: { id: 'default' }, data: { mcpConnectorMode: seed.priorMode } }).catch(() => undefined);
      await prisma.emailOutbox.deleteMany({ where: { to: TEST_USER_EMAIL, subject: { contains: 'connected to your RippleUGC' } } }).catch(() => undefined);
    });
    await disconnectAccountForTestUser();
    await deleteStorageObject(seed.storagePath).catch(() => undefined);
    await redis?.quit().catch(() => undefined);
  });

  test('connect, read, write, revoke — every §9.4 step', async ({ page, browser, playwright }) => {
    test.setTimeout(15 * 60_000);
    const outcomes: Outcome[] = [];
    async function step(name: string, needs: unknown[], fn: () => Promise<void>) {
      if (needs.some(v => v === undefined || v === null || v === '')) {
        outcomes.push({ step: name, status: 'blocked', detail: 'an input from an earlier failed step is missing' });
        await test.step(`${name} — BLOCKED`, async () => undefined);
        return;
      }
      try {
        await test.step(name, fn);
        outcomes.push({ step: name, status: 'pass' });
      } catch (error) {
        outcomes.push({ step: name, status: 'fail', detail: String((error as Error)?.message ?? error).replace(/\u001b\[\d+m/g, '').split('\n').filter(Boolean).slice(0, 8).join(' | ') });
      }
    }

    // A cookie-less client: /api/mcp refuses any Ripple cookie (C16).
    // `playwright.request.newContext` inherits the project's storageState, so
    // the empty state is explicit: /api/mcp refuses any Ripple cookie (C16).
    const NO_COOKIES = { cookies: [], origins: [] };
    const api: APIRequestContext = await playwright.request.newContext({ baseURL: ORIGIN, storageState: NO_COOKIES });
    let rpcId = 0;
    async function mcp(token: string | null, method: string, params: Record<string, unknown> = {}, protocol: string | null = PROTOCOL) {
      const res = await api.post('/api/mcp', {
        headers: {
          'content-type': 'application/json', accept: 'application/json, text/event-stream',
          ...(token ? { authorization: `Bearer ${token}` } : {}), ...(protocol ? { 'mcp-protocol-version': protocol } : {}),
        },
        data: { jsonrpc: '2.0', id: ++rpcId, method, params }, failOnStatusCode: false, maxRedirects: 0,
      });
      const text = await res.text();
      let body: any = null;
      try { body = text ? JSON.parse(text) : null; } catch { body = text; }
      return { status: res.status(), body, headers: res.headers() };
    }
    async function tool(token: string, name: string, args: Record<string, unknown>) {
      const r = await mcp(token, 'tools/call', { name, arguments: args });
      const result = r.body?.result;
      return {
        status: r.status, rpcError: r.body?.error ?? null,
        isError: result?.isError === true || Boolean(r.body?.error),
        data: (result?.structuredContent ?? {}) as Record<string, any>,
        text: String(result?.content?.[0]?.text ?? r.body?.error?.message ?? ''),
      };
    }
    const token = (form: Record<string, string>) => api.post('/api/mcp-oauth/token', { form, failOnStatusCode: false });
    const refresh = (rt: string) => token({ grant_type: 'refresh_token', refresh_token: rt, client_id: CLIENT_ID });
    function authorizeUrl(challenge: string, extra: Record<string, string> = {}) {
      const u = new URL('/api/mcp-oauth/authorize', ORIGIN);
      for (const [k, v] of Object.entries({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', resource: RESOURCE, ...extra })) u.searchParams.set(k, v);
      return u.toString();
    }
    /** Authorize inside `ctx` so the mcp_ar cookie lands in that browser. */
    async function authorizeIn(ctx: BrowserContext) {
      const { verifier, challenge } = pkce();
      const res = await ctx.request.get(authorizeUrl(challenge), { maxRedirects: 0, failOnStatusCode: false });
      expect(res.status()).toBe(302);
      const location = new URL(res.headers()['location'], ORIGIN);
      expect(location.pathname).toBe('/connect/ai');
      const rid = location.searchParams.get('req')!;
      expect(rid).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(res.headers()['set-cookie'] ?? '').toContain(`mcp_ar=${rid}`);
      return { rid, verifier, consentPath: `${location.pathname}${location.search}` };
    }
    /** Click Allow on an open consent page; return the URL the browser was sent to. */
    const routed = new WeakSet<Page>();
    async function allow(p: Page, write: boolean) {
      // Registered once and never unrouted: an unroute while the fulfill is in
      // flight hands the same request to the guard's rail, which then throws
      // "Route is already handled!" and kills the test (seen on run 3).
      if (!routed.has(p)) {
        await p.route('http://127.0.0.1:53682/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>callback</p>' }));
        routed.add(p);
      }
      // Explicit timeouts: on a refusal card there is no toggle, and an unbounded
      // click would eat the whole 15-min test instead of failing this step.
      const toggle = p.getByTestId('consent-write-toggle');
      if (!write) { await toggle.click({ timeout: 30_000 }); await expect(toggle).toHaveAttribute('aria-checked', 'false', { timeout: 30_000 }); }
      else await expect(toggle).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 });
      const callback = p.waitForRequest(r => r.url().startsWith('http://127.0.0.1:53682/'), { timeout: 60_000 });
      await p.getByRole('button', { name: 'Allow' }).click({ timeout: 30_000 });
      const url = new URL((await callback).url());
      await p.waitForURL(u => u.href.startsWith('http://127.0.0.1:53682/'), { timeout: 60_000 });
      return url;
    }
    async function exchange(code: string, verifier: string, extra: Record<string, string> = {}) {
      const res = await token({ grant_type: 'authorization_code', code, client_id: CLIENT_ID, redirect_uri: REDIRECT, code_verifier: verifier, resource: RESOURCE, ...extra });
      expect(res.status(), await res.text()).toBe(200);
      expect(res.headers()['cache-control']).toBe('no-store');
      return { pair: (await res.json()) as Pair };
    }
    async function grantOf(accessToken: string) {
      return withPrisma(p => p.mcpToken.findUnique({ where: { tokenHash: sha(accessToken) }, select: { grantId: true } })).then(t => t?.grantId ?? null);
    }
    const postCount = () => withPrisma(p => p.scheduledPost.count({ where: { userId: seed.userId, videoId: { in: [seed.videoId, seed.goneVideoId] } } }));
    /** A context whose theme is set BEFORE boot (a post-load .dark is reverted). */
    async function themedContext(theme: 'light' | 'dark', extra: Parameters<typeof browser.newContext>[0] = {}) {
      const c = await browser.newContext({ storageState: STORAGE_STATE, baseURL: ORIGIN, colorScheme: theme, ...extra });
      await c.addInitScript(t => { try { localStorage.setItem('theme', t); } catch { /* storage blocked */ } }, theme);
      return c;
    }
    async function expectTheme(p: Page, theme: 'light' | 'dark') {
      expect(await p.evaluate(() => document.documentElement.classList.contains('dark')), `theme ${theme} applied before boot`).toBe(theme === 'dark');
    }

    const ctx = page.context();
    await ctx.addInitScript(() => { try { localStorage.setItem('theme', 'light'); } catch { /* storage blocked */ } });
    await page.emulateMedia({ colorScheme: 'light' });
    let rid: string | undefined, verifier: string | undefined, consentPath: string | undefined;
    let code: string | undefined, A: Pair | undefined, B: Pair | undefined, C: Pair | undefined;
    let timezone: string | undefined, postId: string | undefined, firstJobId: string | undefined;
    const ig = seed.igId;

    // beforeAll set mode ALL; the app caches SiteSettings for 30 s. Wait until
    // it sees ALL (an unauthenticated POST answers 401, not 503) before step 1.
    await expect.poll(async () => (await mcp(null, 'tools/list')).status, { timeout: 75_000, intervals: [3_000], message: 'the app sees mcpConnectorMode=ALL' }).toBe(401);

    // ─── 1–5: discovery, refusals, authorize, sign-in redirect ─────────────
    await step('1. POST /api/mcp with no auth → 401 + exact WWW-Authenticate', [], async () => {
      const r = await mcp(null, 'tools/list');
      expect(r.status).toBe(401);
      expect(r.headers['www-authenticate']).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp", scope="ripple:read ripple:write"`);
    });

    await step('2. PRM on both paths + AS metadata match SR-2', [], async () => {
      const prm = { resource: RESOURCE, authorization_servers: [ORIGIN], scopes_supported: ['ripple:read', 'ripple:write'], bearer_methods_supported: ['header'], resource_name: 'Ripple' };
      for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/api/mcp']) {
        const r = await api.get(p);
        expect(r.status(), p).toBe(200);
        expect(await r.json(), p).toEqual(prm);
        expect(r.headers()['access-control-allow-origin'], p).toBe('*');
        expect(r.headers()['cache-control'], p).toBe('public, max-age=300');
      }
      const as = await api.get('/.well-known/oauth-authorization-server');
      expect(as.status()).toBe(200);
      const meta = await as.json();
      expect(meta).toEqual({
        issuer: ORIGIN, authorization_endpoint: `${ORIGIN}/api/mcp-oauth/authorize`, token_endpoint: `${ORIGIN}/api/mcp-oauth/token`,
        revocation_endpoint: `${ORIGIN}/api/mcp-oauth/revoke`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: true, scopes_supported: ['ripple:read', 'ripple:write', 'offline_access'],
      });
      expect(JSON.stringify(meta)).not.toMatch(/openid|"email"|profile|registration_endpoint/);
    });

    await step('3. authorize with a bad redirect → text/plain 400, no Location', [], async () => {
      const r = await api.get(authorizeUrl(pkce().challenge, { redirect_uri: 'https://evil.example/cb' }), { maxRedirects: 0, failOnStatusCode: false });
      expect(r.status()).toBe(400);
      expect(r.headers()['content-type']).toMatch(/^text\/plain/);
      expect(r.headers()['location']).toBeUndefined();
      expect(r.headers()['x-robots-tag']).toBe('noindex, nofollow');
      expect(await r.text()).not.toContain('<html');
    });

    await step('24a. sidebar bubble — not connected (captured before any grant exists)', [], async () => {
      await page.goto('/dashboard', { waitUntil: 'networkidle', timeout: 180_000 });
      await expectTheme(page, 'light');
      const bubble = page.getByRole('link', { name: 'Connect Claude or ChatGPT' });
      await expect(bubble).toBeVisible({ timeout: 60_000 });
      await expect(bubble).toContainText('Connect Claude');
      await expect(bubble).toContainText('or ChatGPT');
      await page.screenshot({ path: `${ART}/24-bubble-not-connected.png` });
    });

    await step('4. valid authorize (PKCE, state=xyz, loopback :53682) → 302 to /connect/ai?req=…', [], async () => {
      ({ rid, verifier, consentPath } = await authorizeIn(ctx));
    });

    await step('5. anonymous context → login redirect matches SR-11', [rid], async () => {
      const anon = await playwright.request.newContext({ baseURL: ORIGIN, storageState: NO_COOKIES });
      try {
        const r = await anon.get(`/connect/ai?req=${rid}`, { maxRedirects: 0, failOnStatusCode: false });
        // Record where the signed-out visitor is actually sent, whatever the
        // transport: a Location header, or a streamed meta refresh.
        const body = await r.text();
        const meta = /http-equiv="refresh" content="\d+;url=([^"]+)"/.exec(body)?.[1]?.replace(/&amp;/g, '&');
        console.log(`[mcp-e2e 5] status=${r.status()} location=${r.headers()['location'] ?? '-'} meta-refresh=${meta ?? '-'}`);
        const target = r.headers()['location'] ?? meta ?? '';
        const loc = new URL(target || '/', ORIGIN);
        expect(`${loc.pathname}${loc.search}`).toMatch(/^\/login\?callbackUrl=%2Fconnect%2Fai%3Freq%3D[A-Za-z0-9_-]+$/);
        expect(loc.search).toContain(rid!);
        expect(loc.search).not.toMatch(/claude|127\.0\.0\.1|callback%2F|code_challenge/i);
        // SR-11 asks for an HTTP redirect with a Location header.
        expect([302, 303, 307, 308], 'SR-11: an HTTP redirect, not a 200 page').toContain(r.status());
        expect(r.headers()['location'], 'SR-11: the Location header').toBeTruthy();
      } finally { await anon.dispose(); }
    });

    await step('6. consent page names "A program on this computer" + localhost, never client_name (light + dark)', [consentPath], async () => {
      await page.goto(consentPath!, { waitUntil: 'networkidle', timeout: 180_000 });
      const card = page.getByTestId('consent-card');
      await expect(card).toBeVisible({ timeout: 60_000 });
      await expect(card.getByRole('heading', { level: 1 })).toHaveText('A program on this computer wants to use your Ripple account');
      await expect(page.getByTestId('consent-host')).toHaveText('localhost');
      await expect(card).not.toContainText('Claude Code');
      await expect(card).toContainText('Approve only if you just started connecting from your AI app.');
      await expectTheme(page, 'light');
      await card.screenshot({ path: `${ART}/06-consent-light.png` });
      // Dark: a second context booted dark, holding this browser's mcp_ar binding.
      const dark = await themedContext('dark');
      try {
        await dark.addCookies((await ctx.cookies()).filter(c => c.name === 'mcp_ar'));
        const dp = await dark.newPage();
        await dp.goto(consentPath!, { waitUntil: 'networkidle', timeout: 180_000 });
        await expectTheme(dp, 'dark');
        await expect(dp.getByTestId('consent-card').getByRole('heading', { level: 1 })).toHaveText('A program on this computer wants to use your Ripple account', { timeout: 60_000 });
        await dp.getByTestId('consent-card').screenshot({ path: `${ART}/06-consent-dark.png` });
        await dp.screenshot({ path: `${ART}/06-consent-dark-page.png` });
      } finally { await dark.close(); }
    });

    await step('7. CSP redirect: Allow → code, state=xyz, iss, and no CSP console error', [consentPath], async () => {
      const csp: string[] = [];
      const onConsole = (m: { type(): string; text(): string }) => { if (/content security policy|csp|refused to/i.test(m.text())) csp.push(`${m.type()}: ${m.text()}`); };
      page.on('console', onConsole);
      try {
        await expect(page.getByTestId('consent-card')).toBeVisible({ timeout: 60_000 });
        const url = await allow(page, true);
        expect(url.origin + url.pathname).toBe(REDIRECT);
        expect(url.searchParams.get('state')).toBe('xyz');
        expect(url.searchParams.get('iss')).toBe(ORIGIN);
        code = url.searchParams.get('code') ?? undefined;
        expect(code).toMatch(/^rmcp_ac_[A-Za-z0-9_-]{43}$/);
      } finally { page.off('console', onConsole); }
      expect(csp, 'CSP console messages').toEqual([]);
    });

    await step('8. token (form, junk client_assertion) → pair, no-store; lane log has clientAuth:"assertion_ignored"', [code, verifier], async () => {
      const log = path.join(process.env.QA_LANE_DIR ?? '', 'app.log');
      const count = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('"clientAuth":"assertion_ignored"').length - 1 : 0);
      const before = count();
      ({ pair: A } = await exchange(code!, verifier!, { client_assertion: 'junk.assertion.value', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer' }));
      expect(A!.access_token).toMatch(/^rmcp_at_[A-Za-z0-9_-]{43}$/);
      expect(A!.refresh_token).toMatch(/^rmcp_rt_[A-Za-z0-9_-]{43}$/);
      expect(A!.scope).toBe('ripple:read ripple:write');
      await expect.poll(count, { timeout: 15_000, message: `${log} gains a clientAuth:"assertion_ignored" line` }).toBeGreaterThan(before);
    });

    // ─── 9–19: the tools, against the DB and the lane's Redis ─────────────
    await step('9. tools/list (2025-11-25 header and no header) = union of the four per-lens snapshots for a creator', [A], async () => {
      const me = ['get_me'];
      const read = snapshotNames('lib/mcp/__tests__/__snapshots__/tools-list.read.snapshot.test.ts.snap');
      const write = snapshotNames('lib/mcp/__tests__/tools-list.write.snapshot.test.ts');
      const org = snapshotNames('lib/mcp/__tests__/tools-list.org.snapshot.test.ts');
      // 2026-11-15 added get_video_import, get_upload_link, import_video; 2026-11-18
      // get_tiktok_posting_options and create_upload.
      expect(read.length).toBe(14); expect(write.length).toBe(9); expect(org.length).toBe(7);
      const expected = [...me, ...read, ...write].sort();
      for (const protocol of [PROTOCOL, null]) {
        const r = await mcp(A!.access_token, 'tools/list', {}, protocol);
        expect(r.status, `protocol ${protocol}`).toBe(200);
        const tools = r.body.result.tools as { name: string; title: string; annotations: Record<string, boolean>; _meta: any }[];
        expect(tools.map(t => t.name).sort(), `protocol ${protocol}`).toEqual(expected);
        for (const t of tools) {
          const isWrite = write.includes(t.name);
          expect(t.title, t.name).toBeTruthy();
          expect(t.annotations, t.name).toMatchObject({ readOnlyHint: !isWrite, destructiveHint: isWrite });
          expect(t._meta?.securitySchemes, t.name).toEqual([{ type: 'oauth2', scopes: [isWrite ? 'ripple:write' : 'ripple:read'] }]);
        }
      }
    });

    await step('10. get_me → zone and usedToday', [A], async () => {
      const r = await tool(A!.access_token, 'get_me', {});
      expect(r.isError, r.text).toBe(false);
      timezone = r.data.user.timezone;
      expect(timezone).toBeTruthy();
      expect(() => new Intl.DateTimeFormat('en-US', { timeZone: timezone })).not.toThrow();
      expect(typeof r.data.posting.usedToday).toBe('number');
      expect(r.data.user.id).toBe(seed.userId);
      expect(r.data.lenses.creator).toBe(true);
      expect(r.data.client).toBe('claude-code');
    });

    await step('11. list_accounts → IG present, forbidden-field walk, tracking-only carries blockedBy, TikTok can post', [A], async () => {
      const r = await tool(A!.access_token, 'list_accounts', {});
      expect(r.isError, r.text).toBe(false);
      const rows = r.data.accounts as Record<string, any>[];
      const byId = (id: string) => rows.find(a => a.id === id);
      expect(byId(ig)).toMatchObject({ platform: 'INSTAGRAM', canPost: true, blockedBy: null });
      expect(byId(seed.trackingId)).toMatchObject({ canPost: false, blockedBy: 'tracking_only' });
      expect(byId(seed.tiktokId)).toMatchObject({ platform: 'TIKTOK', canPost: true, blockedBy: null });
      const keys = new Set(keysDeep(r.data));
      expect((CONNECTED_ACCOUNT_FORBIDDEN_RESPONSE_FIELDS as readonly string[]).filter(f => keys.has(f))).toEqual([]);
      expect(JSON.stringify(r.data)).not.toContain('e2e-fixture-not-a-real-token');
    });

    await step('12. list_videos → the clips-deleted video is ready:false', [A], async () => {
      const r = await tool(A!.access_token, 'list_videos', { query: MARK });
      expect(r.isError, r.text).toBe(false);
      const videos = r.data.videos as Record<string, any>[];
      expect(videos.find(v => v.id === seed.goneVideoId)).toMatchObject({ ready: false, notReadyReason: 'clips_deleted' });
      expect(videos.find(v => v.id === seed.videoId)).toMatchObject({ ready: true });
      expect(JSON.stringify(r.data)).not.toContain(seed.storagePath);
    });

    let scheduledAt: string | undefined;
    await step('13. DB schedule assert: schedule_post (+2 days 10:00 local, offset, key e2e-1) → SCHEDULED row + delayed publish-post job', [A, timezone], async () => {
      scheduledAt = tenAm(timezone!, 2);
      const r = await tool(A!.access_token, 'schedule_post', { videoId: seed.videoId, accountIds: [ig], dealId: seed.dealId, scheduledAt, caption: 'MCP E2E', idempotencyKey: 'e2e-1' });
      expect(r.isError, r.text).toBe(false);
      expect(r.data).toMatchObject({ status: 'SCHEDULED', replay: false });
      postId = r.data.postId; seed.postIds.push(postId!);
      const row = await withPrisma(p => p.scheduledPost.findUniqueOrThrow({ where: { id: postId! }, select: { userId: true, scheduledAt: true, publishJobId: true, status: true } }));
      expect(row.userId).toBe(seed.userId);
      expect(row.scheduledAt.toISOString()).toBe(new Date(scheduledAt).toISOString());
      expect(row.publishJobId).toBeTruthy();
      firstJobId = row.publishJobId!;
      expect(await redis.zscore('bull-dev:publish-post:delayed', firstJobId), 'job in the delayed set').not.toBeNull();
      expect(await redis.exists(`bull-dev:publish-post:${firstJobId}`)).toBe(1);
    });

    await step('14. the same call again → same id, replay:true, row count unchanged', [postId, scheduledAt], async () => {
      const before = await postCount();
      const r = await tool(A!.access_token, 'schedule_post', { videoId: seed.videoId, accountIds: [ig], dealId: seed.dealId, scheduledAt, caption: 'MCP E2E', idempotencyKey: 'e2e-1' });
      expect(r.isError, r.text).toBe(false);
      expect(r.data).toMatchObject({ postId, replay: true });
      expect(await postCount()).toBe(before);
    });

    const negatives: [string, () => Record<string, unknown>, RegExp | null][] = [
      ['past time', () => ({ scheduledAt: inZone(new Date(Date.now() - 86400_000), timezone!) }), /15 minutes ahead|future|past/i],
      ['10 min ahead', () => ({ scheduledAt: inZone(new Date(Date.now() + 10 * 60_000), timezone!) }), /15 minutes ahead/],
      ['no offset', () => ({ scheduledAt: tenAm(timezone!, 3).slice(0, 19) }), /scheduledAt|offset|date|datetime/i],
      ['requireMyApproval:false', () => ({ requireMyApproval: false }), /requireMyApproval|true|literal/i],
      // POST /api/posts answers 404 "UGC Deal not found or is archived" → the not-found text;
      // the MCP's own deal-account refusal reads "is not connected to this deal".
      ['archived deal', () => ({ dealId: seed.archivedDealId, accountIds: [seed.archivedIgId] }), /Not found in your account/],
      ['tracking-only account', () => ({ accountIds: [seed.trackingId] }), null],
      ['TikTok account without a tiktok entry', () => ({ accountIds: [seed.tiktokId] }), /get_tiktok_posting_options/],
      ['clips-deleted video', () => ({ videoId: seed.goneVideoId }), /Re-upload/],
    ];
    await step('15. negatives — each isError and no new row: past, 10 min, no offset, requireMyApproval:false, archived deal, tracking-only, TikTok without settings, clips-deleted', [A, timezone], async () => {
      const problems: string[] = [];
      for (const [label, extra, pattern] of negatives) {
        const before = await postCount();
        const r = await tool(A!.access_token, 'schedule_post', { videoId: seed.videoId, accountIds: [ig], dealId: seed.dealId, scheduledAt: tenAm(timezone!, 4), caption: `neg ${label}`, ...extra() });
        const after = await postCount();
        console.log(`[mcp-e2e 15] ${label}: http=${r.status} isError=${r.isError} rpcError=${r.rpcError ? r.rpcError.code : '-'} text=${r.text.slice(0, 220)}`);
        if (!r.isError) problems.push(`${label}: not an error (${r.text.slice(0, 160)})`);
        if (after !== before) problems.push(`${label}: wrote a row (${before} → ${after})`);
        if (pattern && !pattern.test(r.text)) problems.push(`${label}: message ${JSON.stringify(r.text.slice(0, 160))} does not match ${pattern}`);
        if (!r.isError) { const id = r.data.postId; if (id) { seed.postIds.push(id); await tool(A!.access_token, 'cancel_post', { postId: id }); } }
      }
      expect(problems).toEqual([]);
    });

    await step('16. update_post caption → DB changes', [postId], async () => {
      const r = await tool(A!.access_token, 'update_post', { postId, caption: 'MCP E2E edited caption' });
      expect(r.isError, r.text).toBe(false);
      const row = await withPrisma(p => p.scheduledPost.findUniqueOrThrow({ where: { id: postId! }, select: { description: true } }));
      expect(row.description).toBe('MCP E2E edited caption');
    });

    await step('17. reschedule_post +1 day → new scheduledAt and a new publishJobId', [postId, firstJobId], async () => {
      const next = tenAm(timezone!, 3);
      const r = await tool(A!.access_token, 'reschedule_post', { postId, scheduledAt: next });
      expect(r.isError, r.text).toBe(false);
      const row = await withPrisma(p => p.scheduledPost.findUniqueOrThrow({ where: { id: postId! }, select: { scheduledAt: true, publishJobId: true } }));
      expect(row.scheduledAt.toISOString()).toBe(new Date(next).toISOString());
      expect(row.publishJobId).toBeTruthy();
      expect(row.publishJobId).not.toBe(firstJobId);
      expect(await redis.zscore('bull-dev:publish-post:delayed', row.publishJobId!)).not.toBeNull();
    });

    await step('18. set_post_phase EDITING → DB phase', [postId], async () => {
      const r = await tool(A!.access_token, 'set_post_phase', { postId, phase: 'EDITING' });
      expect(r.isError, r.text).toBe(false);
      const row = await withPrisma(p => p.scheduledPost.findUniqueOrThrow({ where: { id: postId! }, select: { creativePhase: true } }));
      expect(row.creativePhase).toBe('EDITING');
    });

    await step('19. cancel keeps footage: CANCELLED, Video row + MinIO object stay, reminder job gone, second cancel alreadyCancelled', [postId], async () => {
      const reminderKey = `bull-dev:post-reminder:reminder-${postId}`;
      console.log(`[mcp-e2e 19] reminder job before cancel: ${await redis.exists(reminderKey) ? 'present' : 'absent'}`);
      const r = await tool(A!.access_token, 'cancel_post', { postId });
      expect(r.isError, r.text).toBe(false);
      expect(r.data).toMatchObject({ postId, status: 'CANCELLED', alreadyCancelled: false });
      const row = await withPrisma(p => p.scheduledPost.findUniqueOrThrow({ where: { id: postId! }, select: { status: true, videoId: true } }));
      expect(row.status).toBe('CANCELLED');
      expect(await withPrisma(p => p.video.count({ where: { id: seed.videoId } }))).toBe(1);
      expect(await objectExists(seed.storagePath)).toBe(true);
      expect(await redis.exists(reminderKey)).toBe(0);
      const again = await tool(A!.access_token, 'cancel_post', { postId });
      expect(again.isError, again.text).toBe(false);
      expect(again.data).toMatchObject({ alreadyCancelled: true });
    });

    await step('19b. create_upload twice for the same file with no PUT → same videoId, exactly one Video row', [A], async () => {
      const file = { filename: `${MARK}-upload.mp4`, contentType: 'video/mp4', sizeBytes: 24 };
      // Uploads use no cap (canUploadVideo is the posts/day check; the legacy
      // dailyUploadCount gates nothing), so the row count is the assertion.
      const rows = () => withPrisma(p => p.video.count({ where: { userId: seed.userId, filename: file.filename } }));
      const first = await tool(A!.access_token, 'create_upload', file);
      const videoId = first.data.videoId as string;
      if (videoId) seed.uploadVideoIds.push(videoId);
      expect(first.isError, first.text).toBe(false);
      expect(videoId).toBeTruthy();
      expect(first.data).toMatchObject({ method: 'PUT', headers: { 'Content-Type': 'video/mp4' } });
      expect(await rows()).toBe(1);
      const second = await tool(A!.access_token, 'create_upload', file);
      // Cleanup first, so a regression that makes a second row cannot leak it.
      if (second.data.videoId && second.data.videoId !== videoId) seed.uploadVideoIds.push(second.data.videoId as string);
      expect(second.isError, second.text).toBe(false);
      expect(second.data.videoId).toBe(videoId);
      expect(second.data.uploadUrl).toBeTruthy();
      expect(await rows()).toBe(1);
    });

    // ─── 20–26: scopes, refresh, Settings, impersonation, bubble, kill switch ──
    await step('20. second authorize with write off → token B: no write tools; forced schedule_post → HTTP 403 insufficient_scope', [], async () => {
      const b = await authorizeIn(ctx);
      await page.goto(b.consentPath, { waitUntil: 'networkidle', timeout: 180_000 });
      const url = await allow(page, false);
      ({ pair: B } = await exchange(url.searchParams.get('code')!, b.verifier));
      expect(B!.scope).toBe('ripple:read');
      const list = await mcp(B!.access_token, 'tools/list');
      expect(list.status).toBe(200);
      const names = (list.body.result.tools as { name: string }[]).map(t => t.name);
      expect(names).toContain('get_me');
      expect(names.filter(n => ['schedule_post', 'reschedule_post', 'update_post', 'set_post_phase', 'cancel_post', 'approve_own_post', 'add_planner_rows', 'import_video', 'create_upload'].includes(n))).toEqual([]);
      const forced = await mcp(B!.access_token, 'tools/call', { name: 'schedule_post', arguments: { videoId: seed.videoId, accountIds: [ig], scheduledAt: tenAm(timezone ?? 'America/New_York', 5) } });
      expect(forced.status).toBe(403);
      expect(forced.headers['www-authenticate']).toContain('error="insufficient_scope"');
      expect(forced.headers['www-authenticate']).toContain('scope="ripple:read ripple:write"');
    });

    await step('21. refresh A → pair; old refresh within 60 s → another pair; usedAt −2 min reuse → invalid_grant, grant revoked, A → 401', [A], async () => {
      const grantA = await grantOf(A!.access_token);
      const r1 = await refresh(A!.refresh_token);
      expect(r1.status()).toBe(200);
      const A2 = (await r1.json()) as Pair;
      expect(A2.refresh_token).not.toBe(A!.refresh_token);
      const r2 = await refresh(A!.refresh_token);
      expect(r2.status(), 'grace-window reuse').toBe(200);
      const A3 = (await r2.json()) as Pair;
      expect(A3.refresh_token).not.toBe(A2.refresh_token);
      await withPrisma(p => p.mcpToken.update({ where: { tokenHash: sha(A!.refresh_token) }, data: { usedAt: new Date(Date.now() - 120_000) } }));
      const r3 = await refresh(A!.refresh_token);
      expect(r3.status()).toBe(400);
      expect(await r3.json()).toEqual({ error: 'invalid_grant' });
      const g = await withPrisma(p => p.mcpGrant.findUniqueOrThrow({ where: { id: grantA! } }));
      expect(g.revokedAt).not.toBeNull();
      expect(g.revokedReason).toBe('refresh_reuse');
      for (const t of [A!.access_token, A2.access_token, A3.access_token]) expect((await mcp(t, 'tools/list')).status).toBe(401);
    });

    await step('22. /settings#ai lists the grants (screenshot); revoke B in the UI → B → 401', [B], async () => {
      // Grant C (read + write): a fresh grant for steps 22–26.
      const c = await authorizeIn(ctx);
      await page.goto(c.consentPath, { waitUntil: 'networkidle', timeout: 180_000 });
      ({ pair: C } = await exchange((await allow(page, true)).searchParams.get('code')!, c.verifier));
      const grantB = await grantOf(B!.access_token), grantC = await grantOf(C!.access_token);
      await page.goto('/settings#ai', { waitUntil: 'networkidle', timeout: 180_000 });
      const rowB = page.locator(`[data-testid="ai-connection-row"][data-id="${grantB}"]`);
      const rowC = page.locator(`[data-testid="ai-connection-row"][data-id="${grantC}"]`);
      await expect(rowB).toBeVisible({ timeout: 60_000 });
      await expect(rowC).toBeVisible();
      await expect(rowB).toContainText('Claude Code');
      await expect(rowB).toContainText('localhost');
      await expect(rowB.getByText('Read', { exact: true })).toBeVisible();
      await expect(rowC.getByText('Read & write', { exact: true })).toBeVisible();
      const card = page.locator('#ai');
      await card.scrollIntoViewIfNeeded();
      await card.screenshot({ path: `${ART}/22-settings-ai-grants.png` });
      await rowB.getByRole('button', { name: 'Revoke Claude Code' }).click();
      await expect(rowB.getByTestId('ai-revoke-confirm')).toBeVisible();
      await rowB.getByRole('button', { name: 'Revoke', exact: true }).click();
      await expect(rowB).toBeHidden({ timeout: 30_000 });
      await expect(page.getByText('Disconnected.')).toBeVisible();
      expect((await mcp(B!.access_token, 'tools/list')).status).toBe(401);
      expect((await mcp(C!.access_token, 'tools/list')).status).toBe(200);
    });

    await step('23. admin act-as → /connect/ai shows the impersonation refusal; decision POST → 403; no code issued', [], async () => {
      if (!fs.existsSync(ADMIN_STORAGE_STATE)) {
        throw new Error(`admin storage state ${ADMIN_STORAGE_STATE} is missing — run the setup-admin project with TEST_ADMIN_EMAIL set. This step FAILS, it is never skipped.`);
      }
      const adminCtx = await browser.newContext({ storageState: ADMIN_STORAGE_STATE, baseURL: ORIGIN });
      try {
        const ap = await adminCtx.newPage();
        const start = await ap.request.post('/api/admin/impersonate', { data: { userId: seed.userId, reason: 'MCP E2E step 23' }, headers: { origin: ORIGIN }, failOnStatusCode: false });
        expect(start.status(), await start.text()).toBe(200);
        try {
          const a = await authorizeIn(adminCtx);
          await ap.goto(a.consentPath, { waitUntil: 'networkidle', timeout: 180_000 });
          await expect(ap.getByTestId('consent-refusal')).toHaveAttribute('data-refusal', 'impersonating', { timeout: 60_000 });
          await expect(ap.getByRole('button', { name: 'Allow' })).toHaveCount(0);
          await ap.screenshot({ path: `${ART}/23-consent-impersonating.png` });
          const codesBefore = (await redis.keys(KEY('mcp:code:*'))).length;
          const dec = await ap.request.post('/api/mcp-oauth/decision', { data: { rid: a.rid, approve: true, write: true }, headers: { origin: ORIGIN }, failOnStatusCode: false });
          expect(dec.status(), await dec.text()).toBe(403);
          expect((await redis.keys(KEY('mcp:code:*'))).length).toBe(codesBefore);
          expect(await redis.exists(KEY(`mcp:authreq:${a.rid}`)), 'the refused request is not consumed').toBe(1);
        } finally {
          await ap.request.post('/api/admin/impersonate/exit', { headers: { origin: ORIGIN }, failOnStatusCode: false });
        }
      } finally { await adminCtx.close(); }
    });

    await step('24. sidebar bubble — connected (desktop) and in the 375px drawer', [C], async () => {
      await page.goto('/dashboard', { waitUntil: 'networkidle', timeout: 180_000 });
      const bubble = page.getByRole('link', { name: 'Connect Claude or ChatGPT' });
      await expect(bubble).toBeVisible({ timeout: 60_000 });
      await expect(bubble).toContainText('Claude');
      await expect(bubble).toContainText('connected');
      await page.screenshot({ path: `${ART}/24-bubble-connected.png` });
      const mobile = await themedContext('light', { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
      try {
        const mp = await mobile.newPage();
        await mp.goto('/dashboard', { waitUntil: 'networkidle', timeout: 180_000 });
        await mp.getByRole('button', { name: 'Open menu' }).click();
        const drawerBubble = mp.getByRole('link', { name: 'Connect Claude or ChatGPT' });
        await expect(drawerBubble).toBeVisible({ timeout: 30_000 });
        // Visible is not on screen: the drawer slides in, so wait until the
        // bubble is fully inside the viewport and the slide has settled.
        await expect(drawerBubble).toBeInViewport({ ratio: 1, timeout: 30_000 });
        await mp.waitForTimeout(600);
        await expect(drawerBubble).toContainText('connected');
        expect(await mp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal scroll at 375px').toBe(true);
        await mp.screenshot({ path: `${ART}/24-bubble-drawer-375.png` });
      } finally { await mobile.close(); }
    });

    let C2: Pair | undefined;
    await step('25. mode OFF (cache waited out) → /api/mcp 503; a fresh grant’s refresh still returns a pair', [C], async () => {
      await withPrisma(p => p.siteSettings.update({ where: { id: 'default' }, data: { mcpConnectorMode: 'OFF' } }));
      try {
        await expect.poll(async () => (await mcp(C!.access_token, 'tools/list')).status, { timeout: 75_000, intervals: [5_000] }).toBe(503);
        const r = await refresh(C!.refresh_token);
        expect(r.status()).toBe(200);
        C2 = (await r.json()) as Pair;
        expect(C2.access_token).toMatch(/^rmcp_at_/);
      } finally {
        await withPrisma(p => p.siteSettings.update({ where: { id: 'default' }, data: { mcpConnectorMode: 'ALL' } }));
      }
      await expect.poll(async () => (await mcp(C2!.access_token, 'tools/list')).status, { timeout: 75_000, intervals: [5_000] }).toBe(200);
    });

    await step('26. revoke a fresh grant’s refresh token → 200; its access token → 401', [C2], async () => {
      const grantC = await grantOf(C2!.access_token);
      const r = await api.post('/api/mcp-oauth/revoke', { form: { token: C2!.refresh_token, client_id: CLIENT_ID }, failOnStatusCode: false });
      expect(r.status()).toBe(200);
      expect((await mcp(C2!.access_token, 'tools/list')).status).toBe(401);
      const g = await withPrisma(p => p.mcpGrant.findUniqueOrThrow({ where: { id: grantC! } }));
      expect(g.revokedReason).toBe('user');
    });

    await api.dispose();
    fs.writeFileSync(`${ART}/steps.json`, JSON.stringify(outcomes, null, 2));
    console.log(`\n[mcp-e2e] step table\n${outcomes.map(o => `${o.status.toUpperCase().padEnd(8)} ${o.step}${o.detail ? `\n         ${o.detail}` : ''}`).join('\n')}`);
    expect(outcomes.filter(o => o.status !== 'pass'), 'every §9.4 step passes').toEqual([]);
  });
});
