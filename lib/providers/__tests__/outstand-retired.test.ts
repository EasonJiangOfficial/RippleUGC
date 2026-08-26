/**
 * OUTSTAND is retired (owner cancelled the subscription 2026-08-24).
 *
 * The name stays in ProviderName because four ConnectedAccount rows still
 * carry it, but getProvider must throw rather than load a deleted client,
 * and NON_ADMIN_PROVIDER=OUTSTAND must not route new connects there.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync } from "node:fs";
import path from "node:path";
import { getProvider, resolveNonAdminProvider } from "../registry";
import { isRetiredProvider } from "../types";

const ROOT = path.resolve(__dirname, "../../..");

describe("getProvider — OUTSTAND is retired", () => {
  it("throws instead of loading a deleted client", async () => {
    await expect(getProvider("OUTSTAND")).rejects.toThrow(
      /Provider OUTSTAND is retired.*Post for Me/,
    );
  });
});

describe("resolveNonAdminProvider — OUTSTAND cannot be switched back on", () => {
  const ORIGINAL = process.env.NON_ADMIN_PROVIDER;
  beforeEach(() => {
    if (ORIGINAL === undefined) delete process.env.NON_ADMIN_PROVIDER;
    else process.env.NON_ADMIN_PROVIDER = ORIGINAL;
  });
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.NON_ADMIN_PROVIDER;
    else process.env.NON_ADMIN_PROVIDER = ORIGINAL;
  });

  it("falls back to POST_FOR_ME when the env var still says OUTSTAND", () => {
    process.env.NON_ADMIN_PROVIDER = "OUTSTAND";
    expect(resolveNonAdminProvider()).toBe("POST_FOR_ME");
  });
});

describe("isRetiredProvider", () => {
  it("marks OUTSTAND and only OUTSTAND", () => {
    expect(isRetiredProvider("OUTSTAND")).toBe(true);
    expect(isRetiredProvider("POST_FOR_ME")).toBe(false);
    expect(isRetiredProvider("META_DIRECT")).toBe(false);
  });
});

describe("the Outstand implementation is gone", () => {
  it.each([
    "lib/providers/outstand.ts",
    "lib/providers/outstand-reconcile.ts",
    "lib/providers/outstand-import.ts",
    "lib/oauth-outstand.ts",
    "app/api/oauth/outstand/start/route.ts",
    "app/api/oauth/outstand/callback/route.ts",
    "app/api/webhooks/outstand/route.ts",
    "scripts/backfill-outstand-history-import.ts",
  ])("%s does not exist", (rel) => {
    expect(existsSync(path.join(ROOT, rel))).toBe(false);
  });
});
