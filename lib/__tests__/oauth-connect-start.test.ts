/**
 * Connect-START marker — the record that makes an abandoned connect countable.
 *
 * The whole point of this module is that a start whose callback NEVER arrives
 * executes no server code and therefore logs nothing. The marker turns that
 * absence into an observation: a marker still live when the same user starts
 * the same platform again proves the previous start never reached a callback.
 *
 * These tests pin the three properties the telemetry depends on:
 *   - one-shot consumption (GETDEL), so a marker can't be double-counted;
 *   - `start_no_callback` emitted on a live prior marker and NOT otherwise;
 *   - fail-open on every op — a Redis outage that blocked an OAuth start would
 *     be strictly worse than the bug this observes.
 *
 * ioredis is mocked with the same in-memory fake used by
 * lib/__tests__/oauth-pfm-pending-attach.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const store = new Map<string, string>();
let failMode: "none" | "throw" = "none";

vi.mock("ioredis", () => {
  class FakeRedis {
    constructor(_url?: string, _opts?: unknown) {}
    on() {}
    async set(key: string, value: string) {
      if (failMode === "throw") throw new Error("redis down");
      store.set(key, value);
      return "OK";
    }
    async get(key: string) {
      if (failMode === "throw") throw new Error("redis down");
      return store.has(key) ? store.get(key)! : null;
    }
    async del(key: string) {
      if (failMode === "throw") throw new Error("redis down");
      return store.delete(key) ? 1 : 0;
    }
    async call(cmd: string, key: string) {
      if (failMode === "throw") throw new Error("redis down");
      if (cmd === "GETDEL") {
        const v = store.get(key) ?? null;
        store.delete(key);
        return v;
      }
      return null;
    }
  }
  return { default: FakeRedis };
});

import {
  recordConnectStart,
  consumeConnectStart,
} from "@/lib/oauth-connect-start";

beforeEach(() => {
  store.clear();
  failMode = "none";
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("recordConnectStart / consumeConnectStart", () => {
  it("round-trips the marker for a user+platform", async () => {
    await recordConnectStart("u1", "INSTAGRAM", {
      transport: "popup",
      campaignId: "c1",
    });
    const marker = await consumeConnectStart("u1", "INSTAGRAM");
    expect(marker).toMatchObject({ transport: "popup", campaignId: "c1" });
    expect(typeof marker!.ts).toBe("number");
  });

  it("records an ACCOUNT-LEVEL connect too (no campaign) — unlike setPfmPendingAttach", async () => {
    // The /accounts connect writes NO pfm-attach key at all (it early-returns
    // without a campaignId), which is precisely why that marker could not be
    // reused here. This one must exist for a campaign-less start.
    await recordConnectStart("u1", "INSTAGRAM", { transport: "redirect" });
    expect(await consumeConnectStart("u1", "INSTAGRAM")).toMatchObject({
      transport: "redirect",
      campaignId: null,
    });
  });

  it("is one-shot: a second consume returns null (GETDEL)", async () => {
    await recordConnectStart("u1", "TIKTOK", { transport: "popup" });
    expect(await consumeConnectStart("u1", "TIKTOK")).not.toBeNull();
    expect(await consumeConnectStart("u1", "TIKTOK")).toBeNull();
  });

  it("scopes markers per user AND per platform", async () => {
    await recordConnectStart("u1", "INSTAGRAM", { transport: "popup" });
    expect(await consumeConnectStart("u2", "INSTAGRAM")).toBeNull();
    expect(await consumeConnectStart("u1", "TIKTOK")).toBeNull();
    expect(await consumeConnectStart("u1", "INSTAGRAM")).not.toBeNull();
  });

  it("returns null for a consume with no marker at all", async () => {
    expect(await consumeConnectStart("nobody", "YOUTUBE")).toBeNull();
  });
});

describe("start_no_callback — the abandoned-start signal", () => {
  it("emits start_no_callback when a PRIOR start is still live at the next start", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await recordConnectStart("u1", "INSTAGRAM", {
      transport: "redirect",
      campaignId: "c1",
    });
    warn.mockClear();

    // The user gave up at Meta and pressed Connect again. No callback ever ran,
    // so the first marker is still there — that is the observation.
    await recordConnectStart("u1", "INSTAGRAM", { transport: "popup" });

    expect(warn).toHaveBeenCalledTimes(1);
    const [, json] = warn.mock.calls[0] as [string, string];
    const parsed = JSON.parse(json);
    expect(parsed).toMatchObject({
      evt: "oauth_failure",
      branch: "start_no_callback",
      platform: "instagram",
      // The transport of the ABANDONED attempt, not the retry's.
      transport: "redirect",
      userId: "u1",
      reason: "prior_start_unfinished",
    });
    expect(parsed.detail).toMatch(/^age_s=\d+$/);
  });

  it("emits NOTHING when there is no prior marker", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await recordConnectStart("fresh", "TIKTOK", { transport: "popup" });
    expect(warn).not.toHaveBeenCalled();
  });

  it("emits NOTHING when the prior start's callback consumed the marker", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await recordConnectStart("u1", "YOUTUBE", { transport: "popup" });
    await consumeConnectStart("u1", "YOUTUBE"); // the callback arrived
    warn.mockClear();

    await recordConnectStart("u1", "YOUTUBE", { transport: "popup" });
    expect(warn).not.toHaveBeenCalled();
  });

  it("re-arms after reporting: the retry's own marker is written", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await recordConnectStart("u1", "INSTAGRAM", { transport: "popup" });
    await recordConnectStart("u1", "INSTAGRAM", { transport: "redirect" });
    expect(await consumeConnectStart("u1", "INSTAGRAM")).toMatchObject({
      transport: "redirect",
    });
  });
});

describe("fail-open — Redis must never block a connect", () => {
  it("recordConnectStart resolves (does not reject) when every Redis op throws", async () => {
    failMode = "throw";
    await expect(
      recordConnectStart("u1", "INSTAGRAM", { transport: "popup" }),
    ).resolves.toBeUndefined();
  });

  it("consumeConnectStart resolves to null when Redis throws", async () => {
    failMode = "throw";
    await expect(consumeConnectStart("u1", "INSTAGRAM")).resolves.toBeNull();
  });

  it("a corrupt marker value is treated as absent, never thrown", async () => {
    store.set("oauth-start:u1:INSTAGRAM", "{not json");
    expect(await consumeConnectStart("u1", "INSTAGRAM")).toBeNull();
  });

  it("a marker missing its timestamp is treated as absent", async () => {
    store.set("oauth-start:u1:INSTAGRAM", JSON.stringify({ transport: "popup" }));
    expect(await consumeConnectStart("u1", "INSTAGRAM")).toBeNull();
  });

  it("normalises a garbage transport back to the safe popup default", async () => {
    store.set(
      "oauth-start:u1:INSTAGRAM",
      JSON.stringify({ ts: Date.now(), transport: "carrier-pigeon" }),
    );
    expect(await consumeConnectStart("u1", "INSTAGRAM")).toMatchObject({
      transport: "popup",
    });
  });
});
