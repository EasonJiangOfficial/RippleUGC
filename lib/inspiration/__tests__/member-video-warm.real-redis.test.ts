/**
 * The member-video warm claim's Lua, against a REAL Redis (opt-in:
 * MEMBER_WARM_REDIS_PROOF=1, run through scripts/qa/infra/qa.sh so REDIS_URL
 * is the sealed QA Redis). The unit suite emulates the script; this proves the
 * script itself: once per claim, never on a foreign token, never re-creating an
 * expired claim, never touching the day counter.
 */
import { randomUUID } from "node:crypto";
import IORedis from "ioredis";
import { afterAll, expect, it } from "vitest";
import {
  MEMBER_VIDEO_WARM_COOLDOWN_SEC,
  MEMBER_VIDEO_WARM_FAILED_TTL_SEC,
  RESERVE_DAY_SLOT,
  markClaimFailed,
  memberVideoWarmClaimKey,
  memberVideoWarmDayKey,
  type MemberVideoWarmRedis,
} from "@/lib/inspiration/member-video-warm";

const enabled = process.env.MEMBER_WARM_REDIS_PROOF === "1" && !!process.env.REDIS_URL;
const prefix = `mvw-proof-${randomUUID()}:`;
const client = enabled ? new IORedis(process.env.REDIS_URL!, { keyPrefix: prefix, maxRetriesPerRequest: 1 }) : null;
const redis = client as unknown as MemberVideoWarmRedis;

afterAll(async () => {
  if (!client) return;
  const raw = new IORedis(process.env.REDIS_URL!, { maxRetriesPerRequest: 1 });
  const keys = await raw.keys(`${prefix}*`);
  if (keys.length) await raw.del(...keys);
  await raw.quit();
  await client.quit();
});

it.skipIf(!enabled)("acts ONCE per claim: two settles for the same token -> 1 then 0, the claim 'failed' for the whole window", async () => {
  const token = `p:${randomUUID()}`;
  await client!.set(memberVideoWarmClaimKey("pp-1"), token, "EX", MEMBER_VIDEO_WARM_COOLDOWN_SEC);
  expect(await markClaimFailed(redis, "pp-1", token)).toBe(1);
  expect(await markClaimFailed(redis, "pp-1", token)).toBe(0);
  expect(await client!.get(memberVideoWarmClaimKey("pp-1"))).toBe("failed");
  const ttl = await client!.ttl(memberVideoWarmClaimKey("pp-1"));
  expect(ttl).toBeGreaterThan(MEMBER_VIDEO_WARM_FAILED_TTL_SEC - 10);
  expect(ttl).toBeLessThanOrEqual(MEMBER_VIDEO_WARM_FAILED_TTL_SEC);
});

it.skipIf(!enabled)("a stale job's token never overwrites a newer claim", async () => {
  const newer = `p:${randomUUID()}`;
  await client!.set(memberVideoWarmClaimKey("pp-2"), newer, "EX", 60);
  expect(await markClaimFailed(redis, "pp-2", `p:${randomUUID()}`)).toBe(0);
  expect(await client!.get(memberVideoWarmClaimKey("pp-2"))).toBe(newer);
});

it.skipIf(!enabled)("an expired claim is never re-created, and no day counter is ever created or decremented", async () => {
  expect(await markClaimFailed(redis, "pp-3", `p:${randomUUID()}`)).toBe(0);
  expect(await client!.exists(memberVideoWarmClaimKey("pp-3"))).toBe(0);
  expect(await client!.exists(memberVideoWarmDayKey("2026-11-04"))).toBe(0);
});

it.skipIf(!enabled)("RESERVE_DAY_SLOT: INCR only while under the cap, so the counter never passes it; the TTL is set", async () => {
  const day = memberVideoWarmDayKey("2099-01-01");
  await client!.set(day, "2");
  expect(await client!.eval(RESERVE_DAY_SLOT, 1, day, 3, 48 * 60 * 60)).toBe(3);
  expect(await client!.eval(RESERVE_DAY_SLOT, 1, day, 3, 48 * 60 * 60)).toBe(0);
  expect(await client!.eval(RESERVE_DAY_SLOT, 1, day, 3, 48 * 60 * 60)).toBe(0);
  expect(await client!.get(day)).toBe("3");
  expect(await client!.ttl(day)).toBeGreaterThan(48 * 60 * 60 - 10);
  const fresh = memberVideoWarmDayKey("2099-01-02");
  expect(await client!.eval(RESERVE_DAY_SLOT, 1, fresh, 3, 60)).toBe(1);
  expect(await client!.ttl(fresh)).toBeGreaterThan(50);
});
