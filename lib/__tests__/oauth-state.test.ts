/**
 * oauth-state per-flow keying.
 *
 * Pins the fix: the nonce + PKCE verifier are keyed by `<userId>:<nonce>`, so a
 * user running two connect flows at once (e.g. Instagram then TikTok) no longer
 * has the second flow clobber the first's slot. Previously both keyed on userId
 * alone, so the first callback's CSRF check failed.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// In-memory Redis fake supporting the subset oauth-state uses: set(k,v,"EX",ttl),
// get(k), del(k). TTL is ignored (deterministic tests).
const store = new Map<string, string>();
const fake = {
  set: vi.fn(async (key: string, val: string) => {
    store.set(key, val);
    return "OK";
  }),
  get: vi.fn(async (key: string) => store.get(key) ?? null),
  del: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
  on: vi.fn(),
};

vi.mock("ioredis", () => ({
  __esModule: true,
  default: class {
    constructor() {
      return fake as unknown as object;
    }
  },
}));

import {
  storeOAuthNonce,
  verifyOAuthNonce,
  storePkceVerifier,
  consumePkceVerifier,
} from "@/lib/oauth-state";

const USER = "user_1";

beforeEach(() => {
  store.clear();
  vi.clearAllMocks();
});

describe("oauth-state per-flow nonce", () => {
  it("verifies two concurrent flows for the same user independently", async () => {
    const nonceA = "aaaa-1111";
    const nonceB = "bbbb-2222";
    // Two connect flows started back-to-back (e.g. Instagram then TikTok).
    await storeOAuthNonce(USER, nonceA);
    await storeOAuthNonce(USER, nonceB); // previously clobbered nonceA

    // Callbacks return in either order — both must verify (state = nonce[:campaign]).
    expect(await verifyOAuthNonce(USER, `${nonceB}:campaign_9`)).toBe(true);
    expect(await verifyOAuthNonce(USER, nonceA)).toBe(true);
  });

  it("is single-use per flow nonce", async () => {
    const nonce = "cccc-3333";
    await storeOAuthNonce(USER, nonce);
    expect(await verifyOAuthNonce(USER, nonce)).toBe(true);
    expect(await verifyOAuthNonce(USER, nonce)).toBe(false); // already consumed
  });

  it("rejects an unknown / wrong nonce", async () => {
    await storeOAuthNonce(USER, "dddd-4444");
    expect(await verifyOAuthNonce(USER, "not-the-nonce")).toBe(false);
    expect(await verifyOAuthNonce(USER, null)).toBe(false);
    expect(await verifyOAuthNonce(USER, "")).toBe(false);
  });

  it("keeps PKCE verifiers isolated per flow", async () => {
    const nonceA = "eeee-5555";
    const nonceB = "ffff-6666";
    await storePkceVerifier(USER, nonceA, "verifier-A");
    await storePkceVerifier(USER, nonceB, "verifier-B");

    // Each callback consumes its own flow's verifier (nonce = state segment 0).
    expect(await consumePkceVerifier(USER, nonceB)).toBe("verifier-B");
    expect(await consumePkceVerifier(USER, nonceA)).toBe("verifier-A");
    // Single-use: a second consume returns null.
    expect(await consumePkceVerifier(USER, nonceA)).toBeNull();
  });
});
