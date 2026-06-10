/**
 * Regression tests for the onboarding completion helpers — the SAME helpers
 * back both the "Skip for now" controls and the normal finish path, so this
 * pins the server-side contract:
 *
 *  - completeTutorialWithCleanup (creator tour) PATCHes
 *    /api/user/onboarding-complete AND POSTs /api/tutorial/cleanup
 *  - completeBrandTutorialWithCleanup (brand/community tour) PATCHes
 *    /api/user/onboarding-complete (no data cleanup — fully fake demo data)
 *  - both clear local tour state and swallow network failures (best-effort:
 *    the user is routed home regardless; AppLayout re-prompts if the flag
 *    never landed)
 *
 * localStorage / window are stubbed in-memory (node env, same pattern as
 * __tests__/lib/tutorial-state.test.ts).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const store: Record<string, string> = {};

const mockLocalStorage = {
  getItem: (key: string) => store[key] ?? null,
  setItem: (key: string, val: string) => {
    store[key] = val;
  },
  removeItem: (key: string) => {
    delete store[key];
  },
};

vi.stubGlobal("window", {});
vi.stubGlobal("localStorage", mockLocalStorage);

import { completeTutorialWithCleanup, isTutorialCompleted } from "../../lib/tutorial-state";
import {
  completeBrandTutorialWithCleanup,
  isBrandTutorialCompleted,
} from "../../lib/brand-tutorial-state";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(store)) delete store[key];
  global.fetch = fetchMock as unknown as typeof fetch;
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
});

function callsTo(path: string, method: string) {
  return fetchMock.mock.calls.filter(
    (c) =>
      typeof c[0] === "string" &&
      c[0] === path &&
      (c[1] as RequestInit | undefined)?.method === method,
  );
}

describe("completeTutorialWithCleanup (creator tour)", () => {
  it("PATCHes the onboarding flag and POSTs the tutorial cleanup", async () => {
    await completeTutorialWithCleanup();

    expect(callsTo("/api/user/onboarding-complete", "PATCH")).toHaveLength(1);
    expect(callsTo("/api/tutorial/cleanup", "POST")).toHaveLength(1);
    expect(isTutorialCompleted()).toBe(true);
  });

  it("swallows network failures (best-effort) but still completes locally", async () => {
    fetchMock.mockRejectedValue(new Error("network down"));
    await expect(completeTutorialWithCleanup()).resolves.toBeUndefined();
    expect(isTutorialCompleted()).toBe(true);
  });
});

describe("completeBrandTutorialWithCleanup (brand/community tour)", () => {
  it("PATCHes the onboarding flag (no data cleanup needed)", async () => {
    await completeBrandTutorialWithCleanup();

    expect(callsTo("/api/user/onboarding-complete", "PATCH")).toHaveLength(1);
    expect(callsTo("/api/tutorial/cleanup", "POST")).toHaveLength(0);
    expect(isBrandTutorialCompleted()).toBe(true);
  });

  it("swallows network failures (best-effort) but still completes locally", async () => {
    fetchMock.mockRejectedValue(new Error("network down"));
    await expect(completeBrandTutorialWithCleanup()).resolves.toBeUndefined();
    expect(isBrandTutorialCompleted()).toBe(true);
  });
});
