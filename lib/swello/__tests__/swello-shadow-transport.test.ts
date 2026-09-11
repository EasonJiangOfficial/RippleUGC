import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const swelloSwitch = vi.hoisted(() => ({ enabled: false }));
// ⛳ MOVED TO THE NEW RULING (2026-09-11): shadow mode's exclusion is keyed on
// the ONE admin kill switch `SiteSettings.swelloEnabled`, not on
// `SWELLO_SCHEDULE_DISPATCH_ENABLED` and its four siblings. Same exclusion,
// one lever. `SWELLO_API_KEY` is untouched — it is a credential, it stays in
// the environment, and shadow mode still never reads it in either state.
vi.mock("@/lib/site-settings", () => ({ getSwelloEnabled: vi.fn(async () => swelloSwitch.enabled) }));
import { SwelloClient } from "../client";
import { SWELLO_SHADOW_CREDENTIAL } from "../config";
import {
  createSwelloShadowTransport,
  isSwelloShadowTransport,
  isSwelloShadowContentId,
  previewSwelloScheduleRequest,
  SWELLO_SHADOW_POST_PREFIX,
  SwelloShadowRefused,
} from "../shadow-transport";

const LIVE_KEY = "live-key-must-never-be-recorded";
const now = new Date("2026-09-10T12:00:00.000Z");
const payload = {
  accounts: [287],
  video_url: "https://media.example.invalid/final.mp4",
  caption: "  exact\ncaption  ",
  scheduled_for: "2026-09-11T12:00:00.000Z",
  client_reference: "reference",
};
const realFetch = globalThis.fetch;
/** ⛳ MOVED TO THE NEW RULING (unique ids per run). These assertions used to
 * pin a FIXED `shadow-post-<account>` and a single constant content id; two
 * runs on one account therefore produced identical ids for two different
 * things. Ids are now per-run, so the shape assertions pin a PINNED run id and
 * uniqueness itself is pinned in `swello-shadow-isolation.test.ts`. */
const runId = "pinnedrunid0001";

beforeEach(() => {
  vi.stubEnv("SWELLO_API_KEY", LIVE_KEY);
  swelloSwitch.enabled = false;
});
afterEach(() => {
  vi.unstubAllEnvs();
  globalThis.fetch = realFetch;
});

describe("shadow transport cannot send", () => {
  it("never touches the global fetch, and the module holds no network primitive", async () => {
    const network = vi.fn(() => {
      throw new Error("shadow mode reached the network");
    });
    globalThis.fetch = network as unknown as typeof fetch;
    await previewSwelloScheduleRequest(payload, "key", { now: () => now, runId });
    expect(network).not.toHaveBeenCalled();

    // Structural guard: an edit that reintroduces a send fails HERE, not in
    // production. `typeof fetch` (a type position) is allowed; a CALL is not.
    const source = readFileSync(
      fileURLToPath(new URL("../shadow-transport.ts", import.meta.url)),
      "utf8",
    );
    const body = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
    expect(body).not.toMatch(/\bfetch\s*\(/);
    expect(body).not.toMatch(
      /XMLHttpRequest|WebSocket|EventSource|sendBeacon|node:https?\b|node:net|node:dgram|node:dns|undici|axios|globalThis\.fetch|global\.fetch/,
    );
    // Every import is local: nothing here can pull in a transport library.
    expect(
      [...body.matchAll(/from\s+"([^"]+)"/g)].map(([, specifier]) => specifier),
    ).toEqual(["./client", "./config", "./types"]);
  });

  it("marks only transports it created, so a real fetch can never pass as one", () => {
    const transport = createSwelloShadowTransport();
    expect(isSwelloShadowTransport(transport.fetch)).toBe(true);
    expect(isSwelloShadowTransport(realFetch)).toBe(false);
    const impostor = (async () => new Response("{}")) as typeof fetch;
    Object.defineProperty(
      impostor,
      Symbol.for("ripple.swello.shadow-transport"),
      { value: true },
    );
    expect(isSwelloShadowTransport(impostor)).toBe(false);
    expect(isSwelloShadowTransport(undefined)).toBe(false);
  });
});

describe("shadow transport records the exact request", () => {
  it("captures method, url, path, headers and byte-exact body", async () => {
    const preview = await previewSwelloScheduleRequest(
      payload,
      "immutable-key",
      {
        now: () => now,
        runId,
      },
    );
    expect(preview.outcome).toBe("SYNTHETIC_ACCEPTED");
    expect(preview.persisted).toBe(false);
    expect(preview.request).toEqual({
      at: now.toISOString(),
      runId,
      method: "POST",
      url: "https://api.swello.ai/v1/schedule",
      path: "/v1/schedule",
      headers: {
        accept: "application/json",
        authorization: "Bearer [REDACTED]",
        "content-type": "application/json",
        "idempotency-key": "immutable-key",
      },
      body: payload,
    });
    // The caption is the wire's, not a trimmed copy of it.
    expect((preview.request.body as typeof payload).caption).toBe(
      "  exact\ncaption  ",
    );
  });

  it("records no credential in any mode, live key configured or not", async () => {
    const withKey = await previewSwelloScheduleRequest(payload, "key", {
      now: () => now,
      runId,
    });
    vi.stubEnv("SWELLO_API_KEY", undefined);
    const withoutKey = await previewSwelloScheduleRequest(payload, "key", {
      now: () => now,
      runId,
    });
    for (const preview of [withKey, withoutKey]) {
      const printed = JSON.stringify(preview);
      expect(printed).not.toContain(LIVE_KEY);
      expect(printed).not.toContain(SWELLO_SHADOW_CREDENTIAL);
      expect(preview.request.headers.authorization).toBe("Bearer [REDACTED]");
    }
    expect(withoutKey.request).toEqual(withKey.request);
  });

  it("frozen records cannot be edited after construction", async () => {
    const preview = await previewSwelloScheduleRequest(payload, "key", {
      now: () => now,
      runId,
    });
    expect(Object.isFrozen(preview.request)).toBe(true);
    expect(Object.isFrozen(preview.request.headers)).toBe(true);
  });
});

describe("shadow transport synthetic outcome", () => {
  it("answers the real client with an acceptance it validates and echoes", async () => {
    const preview = await previewSwelloScheduleRequest(payload, "key", {
      now: () => now,
      runId,
    });
    expect(isSwelloShadowContentId(preview.response.data.content_id)).toBe(true);
    expect(preview.response.data.posts).toHaveLength(1);
    expect(preview.response.data.posts[0]).toMatchObject({
      id: `${SWELLO_SHADOW_POST_PREFIX}${runId}-287`,
      account_id: 287,
      platform: "instagram",
      status: "scheduled",
      scheduled_for: payload.scheduled_for,
      requested_for: payload.scheduled_for,
    });
    expect((preview.response.data as { shadow?: boolean }).shadow).toBe(true);
  });

  it("echoes the platform it was told to, because the request body carries none", async () => {
    const preview = await previewSwelloScheduleRequest(payload, "key", {
      now: () => now,
      platform: "tiktok",
    });
    expect(preview.response.data.posts[0].platform).toBe("tiktok");
  });

  it("refuses to synthesize any endpoint whose shape is still unverified", async () => {
    const transport = createSwelloShadowTransport({ now: () => now });
    const client = new SwelloClient(
      { apiKey: "shadow", timeoutMs: 10_000 },
      { fetch: transport.fetch },
    );
    await expect(client.creators()).rejects.toMatchObject({ status: 501 });
    expect(transport.last()).toMatchObject({
      method: "GET",
      path: "/v1/creators",
      body: null,
    });
  });
});

describe("shadow mode and a live Swello are mutually exclusive", () => {
  it("refuses while the Swello kill switch is on, even with a key present", async () => {
    swelloSwitch.enabled = true;
    await expect(
      previewSwelloScheduleRequest(payload, "key"),
    ).rejects.toBeInstanceOf(SwelloShadowRefused);
  });

  it("runs with the switch off and no SWELLO_API_KEY at all", async () => {
    swelloSwitch.enabled = false;
    vi.stubEnv("SWELLO_API_KEY", undefined);
    const preview = await previewSwelloScheduleRequest(payload, "key", {
      now: () => now,
    });
    expect(preview.request.path).toBe("/v1/schedule");
  });
});
