/**
 * The kill switch, proven by BEHAVIOUR rather than by reading the source.
 *
 * ═══ WHY THIS EXISTS ALONGSIDE publish-kill-switch.test.ts ═════════════════
 * That file asserts the switch's semantics and that `assertRealPublishAllowed(`
 * APPEARS in both publish entrypoints, before the provider is resolved. Every
 * one of those is a SOURCE assertion. Source assertions prove a line exists;
 * they do not prove that calling the function with the switch off actually
 * stops a packet.
 *
 * That distinction is the whole point of the switch. This machine holds a
 * clone of production including 447 ConnectedAccount rows whose OAuth tokens
 * decrypt with the real ENCRYPTION_KEY, so "the guard is present" and "nothing
 * reaches Instagram" are different claims, and only the second one matters.
 *
 * So: stub every outbound transport with a spy that FAILS if touched, call the
 * real publish entrypoints with the switch in its default (blocked) state, and
 * assert zero network attempts.
 *
 * The positive control is not optional. Without it "blocked" would also be
 * satisfied by a function that always throws for some unrelated reason, and
 * the test would keep passing after the switch was deleted.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/** Any transport touch is a failure — record it rather than throwing inside a mock. */
const networkAttempts: string[] = [];
const record = (what: string) => {
  networkAttempts.push(what);
  return Promise.reject(new Error(`network attempted: ${what}`));
};

vi.mock("axios", () => {
  const fn = (...a: unknown[]) => record(`axios(${String(a[0])})`);
  return {
    default: Object.assign(fn, {
      get: (u: unknown) => record(`GET ${String(u)}`),
      post: (u: unknown) => record(`POST ${String(u)}`),
      put: (u: unknown) => record(`PUT ${String(u)}`),
      delete: (u: unknown) => record(`DELETE ${String(u)}`),
      create: () => ({
        get: (u: unknown) => record(`GET ${String(u)}`),
        post: (u: unknown) => record(`POST ${String(u)}`),
      }),
    }),
    isAxiosError: () => false,
  };
});

import { publishForAccount } from "@/lib/providers";
import { publishBatchPostForMe } from "@/lib/providers/post-for-me";
import { RealPublishDisabledError } from "@/lib/publish-kill-switch";

const savedAllow = process.env.ALLOW_REAL_PUBLISH;

beforeEach(() => {
  networkAttempts.length = 0;
  delete process.env.ALLOW_REAL_PUBLISH; // the default: blocked outside production
  vi.stubGlobal(
    "fetch",
    vi.fn((u: unknown) => record(`fetch ${String(u)}`)),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (savedAllow === undefined) delete process.env.ALLOW_REAL_PUBLISH;
  else process.env.ALLOW_REAL_PUBLISH = savedAllow;
});

/** Minimal shape — the call must die at the switch, long before these are read. */
const account = {
  id: "acc-1",
  provider: "POST_FOR_ME",
  platform: "INSTAGRAM",
  accessToken: "enc:whatever",
} as unknown as Parameters<typeof publishForAccount>[0];

const options = {
  videoUrl: "https://example.com/v.mp4",
  caption: "hello",
} as unknown as Parameters<typeof publishForAccount>[1];

describe("blocked: no packet leaves the process", () => {
  it("publishForAccount refuses and touches NO transport", async () => {
    await expect(publishForAccount(account, options)).rejects.toBeInstanceOf(
      RealPublishDisabledError,
    );
    expect(networkAttempts).toEqual([]);
  });

  it("publishBatchPostForMe refuses and touches NO transport", async () => {
    await expect(
      publishBatchPostForMe({
        accounts: [account],
        videoUrl: "https://example.com/v.mp4",
        caption: "hello",
      } as unknown as Parameters<typeof publishBatchPostForMe>[0]),
    ).rejects.toBeInstanceOf(RealPublishDisabledError);
    expect(networkAttempts).toEqual([]);
  });

  it("the refusal names the blocked context, so logs identify the edge", async () => {
    const err = await publishForAccount(account, options).catch((e) => e);
    expect(String(err.message)).toContain("publishForAccount");
  });
});

describe("positive control — the switch is what blocks, not some other failure", () => {
  it('with ALLOW_REAL_PUBLISH="true" the call gets PAST the switch', async () => {
    process.env.ALLOW_REAL_PUBLISH = "true";
    const err = await publishForAccount(account, options).catch((e) => e);
    // It still fails — the account is a stub and every transport is a spy —
    // but it must fail for ANY reason other than the kill switch. If this ever
    // becomes a RealPublishDisabledError, the opt-in has stopped working; if
    // it stops throwing entirely, the stub started succeeding and this test
    // needs rethinking rather than deleting.
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(RealPublishDisabledError);
  });

  it('with ALLOW_REAL_PUBLISH="false" it is blocked even where production would allow', async () => {
    process.env.ALLOW_REAL_PUBLISH = "false";
    await expect(publishForAccount(account, options)).rejects.toBeInstanceOf(
      RealPublishDisabledError,
    );
    expect(networkAttempts).toEqual([]);
  });
});
