/**
 * Tests for lib/auth/two-factor-store.ts — Redis-backed 2FA code storage.
 *
 * Uses an in-memory fake that implements the subset of the ioredis API the
 * store uses (set/get/del/incr/expire + a chainable multi()). TTLs are tracked
 * but not auto-expired; the "expired" case is simulated by clearing the key.
 *
 * Covers: store → verify happy path, single-use (no replay), wrong code +
 * attempts-remaining countdown, attempt cap burns the code, expired/absent
 * code, and the 2fa-passed flag set/read.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// NEXTAUTH_SECRET pepper for hashCode — set before importing the module.
process.env.NEXTAUTH_SECRET = "test-secret-key-2fa-store";

// ── In-memory fake ioredis ──────────────────────────────────────────────────
class FakeRedis {
  store = new Map<string, string>();

  async set(key: string, val: string, _ex?: string, _ttl?: number) {
    this.store.set(key, val);
    return "OK";
  }
  async get(key: string) {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  async del(...keys: string[]) {
    let n = 0;
    for (const k of keys) if (this.store.delete(k)) n++;
    return n;
  }
  async incr(key: string) {
    const cur = Number(this.store.get(key) ?? "0") + 1;
    this.store.set(key, String(cur));
    return cur;
  }
  async expire(_key: string, _ttl: number) {
    return 1;
  }
  multi() {
    const ops: Array<() => Promise<unknown>> = [];
    const chain = {
      set: (k: string, v: string, ex?: string, ttl?: number) => {
        ops.push(() => this.set(k, v, ex, ttl));
        return chain;
      },
      del: (...keys: string[]) => {
        ops.push(() => this.del(...keys));
        return chain;
      },
      exec: async () => {
        for (const op of ops) await op();
        return [];
      },
    };
    return chain;
  }
  /** Test helper: simulate TTL expiry. */
  _expire(key: string) {
    this.store.delete(key);
  }
}

import {
  storeCode,
  verifyCode,
  setPassedFlag,
  hasPassedFlag,
  setLoginCountedMarker,
  hasLoginCountedMarker,
  consumeLoginCountedState,
  hashCode,
  __setRedisForTests,
  MAX_ATTEMPTS,
} from "@/lib/auth/two-factor-store";

let fake: FakeRedis;
beforeEach(() => {
  fake = new FakeRedis();
  __setRedisForTests(fake);
});

const EMAIL = "user@example.com";
const DEVICE = "device-abc";

describe("hashCode", () => {
  it("is deterministic and never the raw code", () => {
    const h = hashCode("123456");
    expect(h).toBe(hashCode("123456"));
    expect(h).not.toContain("123456");
    expect(h).toMatch(/^[0-9a-f]{64}$/); // sha256 hex
  });

  it("different codes → different hashes", () => {
    expect(hashCode("123456")).not.toBe(hashCode("654321"));
  });
});

describe("storeCode + verifyCode", () => {
  it("stores the code HASHED (raw code never in Redis)", async () => {
    await storeCode(EMAIL, DEVICE, "123456");
    const stored = [...fake.store.values()].join("|");
    expect(stored).not.toContain("123456");
    expect(stored).toContain(hashCode("123456"));
  });

  it("verifies the correct code", async () => {
    await storeCode(EMAIL, DEVICE, "123456");
    const res = await verifyCode(EMAIL, DEVICE, "123456");
    expect(res.status).toBe("ok");
  });

  it("is single-use: a correct code cannot be replayed", async () => {
    await storeCode(EMAIL, DEVICE, "123456");
    expect((await verifyCode(EMAIL, DEVICE, "123456")).status).toBe("ok");
    // Replay → code was burned → expired.
    expect((await verifyCode(EMAIL, DEVICE, "123456")).status).toBe("expired");
  });

  it("rejects a wrong code and counts down attemptsRemaining", async () => {
    await storeCode(EMAIL, DEVICE, "123456");
    const r1 = await verifyCode(EMAIL, DEVICE, "000000");
    expect(r1.status).toBe("invalid");
    if (r1.status === "invalid") {
      expect(r1.attemptsRemaining).toBe(MAX_ATTEMPTS - 1);
    }
    const r2 = await verifyCode(EMAIL, DEVICE, "111111");
    if (r2.status === "invalid") {
      expect(r2.attemptsRemaining).toBe(MAX_ATTEMPTS - 2);
    }
  });

  it("burns the code after MAX_ATTEMPTS wrong guesses", async () => {
    await storeCode(EMAIL, DEVICE, "123456");
    let last;
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      last = await verifyCode(EMAIL, DEVICE, "000000");
    }
    expect(last?.status).toBe("too_many_attempts");
    // Even the CORRECT code is now rejected — the code was burned.
    expect((await verifyCode(EMAIL, DEVICE, "123456")).status).toBe(
      "too_many_attempts",
    );
  });

  it("returns expired when no code was stored", async () => {
    expect((await verifyCode(EMAIL, DEVICE, "123456")).status).toBe("expired");
  });

  it("returns expired after the code's TTL elapses", async () => {
    await storeCode(EMAIL, DEVICE, "123456");
    fake._expire(`2fa:code:${EMAIL}:${DEVICE}`);
    expect((await verifyCode(EMAIL, DEVICE, "123456")).status).toBe("expired");
  });

  it("scopes codes per (email, device) — another device can't use it", async () => {
    await storeCode(EMAIL, DEVICE, "123456");
    expect((await verifyCode(EMAIL, "other-device", "123456")).status).toBe(
      "expired",
    );
  });

  it("storeCode resets the attempt counter for a re-issued code", async () => {
    await storeCode(EMAIL, DEVICE, "123456");
    await verifyCode(EMAIL, DEVICE, "000000"); // 1 wrong
    await verifyCode(EMAIL, DEVICE, "000000"); // 2 wrong
    // Re-issue a fresh code → attempts reset.
    await storeCode(EMAIL, DEVICE, "654321");
    const r = await verifyCode(EMAIL, DEVICE, "999999");
    expect(r.status).toBe("invalid");
    if (r.status === "invalid") {
      expect(r.attemptsRemaining).toBe(MAX_ATTEMPTS - 1);
    }
  });
});

describe("2fa-passed flag", () => {
  it("is absent by default", async () => {
    expect(await hasPassedFlag("user-1", DEVICE)).toBe(false);
  });

  it("is present after setPassedFlag", async () => {
    await setPassedFlag("user-1", DEVICE);
    expect(await hasPassedFlag("user-1", DEVICE)).toBe(true);
  });

  it("is scoped per (userId, deviceId)", async () => {
    await setPassedFlag("user-1", DEVICE);
    expect(await hasPassedFlag("user-2", DEVICE)).toBe(false);
    expect(await hasPassedFlag("user-1", "other-device")).toBe(false);
  });
});

describe("login-counted marker", () => {
  it("is absent by default", async () => {
    expect(await hasLoginCountedMarker("user-1", DEVICE)).toBe(false);
  });

  it("is present after setLoginCountedMarker", async () => {
    await setLoginCountedMarker("user-1", DEVICE);
    expect(await hasLoginCountedMarker("user-1", DEVICE)).toBe(true);
  });

  it("is scoped per (userId, deviceId)", async () => {
    await setLoginCountedMarker("user-1", DEVICE);
    expect(await hasLoginCountedMarker("user-2", DEVICE)).toBe(false);
    expect(await hasLoginCountedMarker("user-1", "other-device")).toBe(false);
  });

  it("does NOT collide with the 2fa-passed flag (distinct key namespace)", async () => {
    // The marker and the passed flag share (userId, deviceId) but must be
    // independent — setting one must not imply the other.
    await setLoginCountedMarker("user-1", DEVICE);
    expect(await hasPassedFlag("user-1", DEVICE)).toBe(false);
    fake.store.clear();
    await setPassedFlag("user-1", DEVICE);
    expect(await hasLoginCountedMarker("user-1", DEVICE)).toBe(false);
  });
});

describe("consumeLoginCountedState — single-use metering skip", () => {
  it("returns false and deletes nothing when neither flag nor marker exists", async () => {
    expect(await consumeLoginCountedState("user-1", DEVICE)).toBe(false);
  });

  it("consumes the 2fa-passed flag (true), and a second consume is false", async () => {
    await setPassedFlag("user-1", DEVICE);
    expect(await consumeLoginCountedState("user-1", DEVICE)).toBe(true);
    // Flag is gone → the skip is single-use → a later login sees no signal.
    expect(await hasPassedFlag("user-1", DEVICE)).toBe(false);
    expect(await consumeLoginCountedState("user-1", DEVICE)).toBe(false);
  });

  it("consumes the login-counted marker (true), and a second consume is false", async () => {
    await setLoginCountedMarker("user-1", DEVICE);
    expect(await consumeLoginCountedState("user-1", DEVICE)).toBe(true);
    expect(await hasLoginCountedMarker("user-1", DEVICE)).toBe(false);
    expect(await consumeLoginCountedState("user-1", DEVICE)).toBe(false);
  });

  it("deletes BOTH keys when both are present (returns true)", async () => {
    await setPassedFlag("user-1", DEVICE);
    await setLoginCountedMarker("user-1", DEVICE);
    expect(await consumeLoginCountedState("user-1", DEVICE)).toBe(true);
    expect(await hasPassedFlag("user-1", DEVICE)).toBe(false);
    expect(await hasLoginCountedMarker("user-1", DEVICE)).toBe(false);
  });

  it("is scoped per (userId, deviceId) — consuming one leaves others intact", async () => {
    await setPassedFlag("user-1", DEVICE);
    await setLoginCountedMarker("user-2", DEVICE);
    await setPassedFlag("user-1", "other-device");
    // Consume only (user-1, DEVICE).
    expect(await consumeLoginCountedState("user-1", DEVICE)).toBe(true);
    expect(await hasPassedFlag("user-1", DEVICE)).toBe(false);
    // Other principals/devices untouched.
    expect(await hasLoginCountedMarker("user-2", DEVICE)).toBe(true);
    expect(await hasPassedFlag("user-1", "other-device")).toBe(true);
  });
});
