import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createQaStubServer } from '../server.mjs';
import type { AddressInfo } from 'node:net';

const callback = 'http://localhost:3147/api/oauth/post-for-me/callback';
let base: string;
const server = createQaStubServer();
beforeAll(async () => {
  vi.stubEnv('QA_ORIGIN', 'http://localhost:3147');
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { vi.unstubAllEnvs(); await new Promise<void>(resolve => server.close(() => resolve())); });
beforeEach(async () => { await fetch(`${base}/qa/reset`, { method: 'POST' }); });
async function arm(url = callback) {
  return fetch(`${base}/qa/knobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pfm: { oauthCallbackUrl: url } }) });
}
async function start(externalId = 'qa-creator-a', override?: string) {
  return fetch(`${base}/pfm/v1/social-accounts/auth-url`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ external_id: externalId, platform: 'tiktok_business', ...(override ? { redirect_url_override: override } : {}) }) });
}
it('requires a scoped authorization ticket and refuses default direct authorization', async () => {
  expect((await fetch(`${base}/pfm/oauth/authorize?state=qa-creator-a`, { redirect: 'manual' })).status).toBe(403);
  await arm();
  expect((await fetch(`${base}/pfm/oauth/authorize?ticket=unknown`, { redirect: 'manual' })).status).toBe(403);
});
it('creates only the authorized synthetic account, binds its owner, and replays the same identity', async () => {
  expect((await arm()).status).toBe(200);
  const begun = await start(); expect(begun.status).toBe(200);
  const { url } = await begun.json();
  const before = await (await fetch(`${base}/pfm/v1/social-accounts?external_id=qa-creator-a`)).json();
  expect(before.data).toEqual([]);
  const auth = await fetch(url, { redirect: 'manual' }); expect(auth.status).toBe(302);
  const destination = new URL(auth.headers.get('location')!);
  expect(destination.origin + destination.pathname).toBe(callback);
  expect(destination.searchParams.get('isSuccess')).toBe('true');
  const accountId = destination.searchParams.get('accountIds'); expect(accountId).toMatch(/^sa_qa/);
  const replay = await fetch(url, { redirect: 'manual' }); expect(replay.headers.get('location')).toBe(auth.headers.get('location'));
  const own = await (await fetch(`${base}/pfm/v1/social-accounts?external_id=qa-creator-a`)).json();
  expect(own.data).toHaveLength(1);
  expect(own.data[0]).toMatchObject({ id: accountId, external_id: 'qa-creator-a', platform: 'tiktok_business', status: 'connected' });
  const other = await (await fetch(`${base}/pfm/v1/social-accounts?external_id=qa-creator-b`)).json(); expect(other.data).toEqual([]);
});
it.each(['https://rippleugc.com/api/oauth/post-for-me/callback', 'http://localhost:3000/api/oauth/post-for-me/callback', 'http://localhost:3147/other', 'http://localhost:3147/api/oauth/post-for-me/callback?next=https://example.com'])('refuses callback %s', async url => {
  await arm(url);
  expect((await start()).status).toBe(400);
});
it('refuses a supplied redirect override instead of following an unapproved target', async () => {
  await arm();
  expect((await start('qa-creator-a', 'https://example.com')).status).toBe(400);
});
