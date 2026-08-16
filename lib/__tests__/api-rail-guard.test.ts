/**
 * The API-rail guard: a ConnectedAccount with no access token must never reach
 * a social platform.
 *
 * ═══ WHY THIS EXISTS ══════════════════════════════════════════════════════
 * A boosted campaign is delivered by a partner who posts by hand, so a boosted
 * account is a real `ConnectedAccount` row with `accessToken: ""` — the handle
 * is all Ripple stores. Most readers of the token are safe by accident: the
 * three direct providers call `decrypt(account.accessToken)` immediately and
 * `decrypt("")` throws.
 *
 * `lib/providers/post-for-me.ts` is the exception, and it is why the guard is a
 * predicate rather than a coincidence: it never reads `accessToken` AT ALL. It
 * publishes off `providerAccountId` plus the PFM API key, so a token-less row
 * would publish FOR REAL, successfully, to somebody's live account.
 *
 * ═══ WHAT THIS FILE PROVES, AND IN WHICH OF TWO WAYS ══════════════════════
 * Modelled on publish-kill-switch.test.ts (source assertions, which prove a
 * line exists) PLUS publish-kill-switch-behaviour.test.ts (transport spies,
 * which prove no packet leaves). Both halves are needed: a source assertion
 * survives a refactor that reorders the guard into uselessness, and a
 * behaviour assertion cannot see a THIRD edge appearing unguarded.
 *
 * ⚠️ Every behavioural test here runs with ALLOW_REAL_PUBLISH="true" ON
 * PURPOSE. The kill switch sits in front of the rail guard at both edges, so
 * with the switch in its default (blocked) state every one of these tests
 * would pass for the wrong reason — RealPublishDisabledError, never reaching
 * the guard under test. Turning the switch OFF is what makes the rail guard
 * the only thing that can be doing the blocking.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";

/** Any transport touch is recorded, never thrown from inside the mock. */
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

import { publishForAccount, getProviderForAccount } from "@/lib/providers";
import { publishBatchPostForMe } from "@/lib/providers/post-for-me";
import {
  hasApiRail,
  assertApiRail,
  assertApiRailForProviderAccountIds,
  NoApiRailError,
} from "@/lib/connected-account/rails";

const savedAllow = process.env.ALLOW_REAL_PUBLISH;

beforeEach(() => {
  networkAttempts.length = 0;
  // See the docblock: the kill switch is IN FRONT of the rail guard, so it has
  // to be opened for these tests to be testing the rail guard at all.
  process.env.ALLOW_REAL_PUBLISH = "true";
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

const asPublishAccount = (a: Record<string, unknown>) =>
  a as unknown as Parameters<typeof publishForAccount>[0];

const OPTIONS = {
  videoUrl: "https://example.com/v.mp4",
  caption: "hello",
} as unknown as Parameters<typeof publishForAccount>[1];

/** A partner-delivered boosted row: real everywhere except the token. */
const tokenlessAccount = asPublishAccount({
  id: "acc-boosted",
  provider: "POST_FOR_ME",
  platform: "INSTAGRAM",
  username: "somecreator",
  providerAccountId: "pfm-live-1",
  accessToken: "",
});

const tokenedAccount = asPublishAccount({
  id: "acc-oauth",
  provider: "POST_FOR_ME",
  platform: "INSTAGRAM",
  username: "somecreator",
  providerAccountId: "pfm-live-1",
  accessToken: "enc:whatever",
});

describe("hasApiRail", () => {
  it("treats an empty token as NO rail — the boosted-account shape", () => {
    // `accessToken: ""` is already a shipped production state:
    // app/api/auth/instagram-deauth/route.ts writes exactly that.
    expect(hasApiRail({ accessToken: "" })).toBe(false);
  });

  it("treats a whitespace-only token as NO rail", () => {
    // A token is ciphertext from lib/encrypt.ts and can never be spaces, so
    // trimming costs nothing and closes the one input that would satisfy a
    // bare `!!accessToken` and then die inside decrypt().
    for (const blank of [" ", "   ", "\t", "\n", " \t\n "]) {
      expect(hasApiRail({ accessToken: blank })).toBe(false);
    }
  });

  it("treats a null token as NO rail", () => {
    expect(hasApiRail({ accessToken: null })).toBe(false);
  });

  it("treats a real token as HAVING a rail — the ordinary OAuth row", () => {
    expect(hasApiRail({ accessToken: "enc:v1:abc123" })).toBe(true);
  });
});

describe("NoApiRailError", () => {
  it("carries a stable code and names the refusing edge", () => {
    let caught: unknown;
    try {
      assertApiRail({ accessToken: "" }, "publishForAccount:POST_FOR_ME");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(NoApiRailError);
    const e = caught as NoApiRailError;
    expect(e.code).toBe("NO_API_RAIL");
    expect(e.name).toBe("NoApiRailError");
    expect(e.message).toContain("publishForAccount:POST_FOR_ME");
    // Same discipline as RealPublishDisabledError: the message must say
    // nothing was sent, so a refusal in a log is never mistaken for a
    // platform-side failure that a retry could fix.
    expect(e.message).toContain("No post was sent");
  });

  it("identifies the account, so an operator can find the row", () => {
    const err = (() => {
      try {
        assertApiRail(
          { id: "acc-boosted", platform: "INSTAGRAM", accessToken: "" },
          "ctx",
        );
      } catch (e) {
        return e as NoApiRailError;
      }
    })();
    expect(err?.message).toContain("acc-boosted");
    expect(err?.message).toContain("INSTAGRAM");
  });

  it("is a no-op for an account that has a token", () => {
    expect(() => assertApiRail({ accessToken: "enc:ok" }, "ctx")).not.toThrow();
  });
});

describe("edge 1 — publishForAccount / getProviderForAccount", () => {
  it("refuses a token-less account and touches NO transport", async () => {
    await expect(
      publishForAccount(tokenlessAccount, OPTIONS),
    ).rejects.toBeInstanceOf(NoApiRailError);
    expect(networkAttempts).toEqual([]);
  });

  it("getProviderForAccount refuses BEFORE it validates the provider name", async () => {
    // Both things are wrong with this row: no token AND an unknown provider.
    // The rail error is the one that must surface. If castProviderName ran
    // first the operator would be told to "disconnect and reconnect" a row
    // that is working as designed, and the rail check would be reachable only
    // for rows that already passed a provider check it does not depend on.
    await expect(
      getProviderForAccount(
        asPublishAccount({
          id: "acc-partner",
          provider: "PARTNER",
          platform: "INSTAGRAM",
          providerAccountId: null,
          accessToken: "",
        }),
      ),
    ).rejects.toBeInstanceOf(NoApiRailError);
    expect(networkAttempts).toEqual([]);
  });

  it("positive control — a tokened account gets PAST the rail guard", async () => {
    // Without this, "refuses" would also be satisfied by a function that
    // always throws, and the test would keep passing after the guard was
    // deleted. The call still fails (stub account, mocked transport) but it
    // must fail for any reason OTHER than the rail.
    const err = await publishForAccount(tokenedAccount, OPTIONS).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NoApiRailError);
  });
});

describe("edge 2 — publishBatchPostForMe", () => {
  const batchParams = (accounts: unknown[]) =>
    ({
      targets: [{ providerAccountId: "pfm-live-1", platform: "INSTAGRAM" }],
      accounts,
      caption: "hello",
      videoUrl: "https://example.com/v.mp4",
      externalId: "post-batch-1",
    }) as unknown as Parameters<typeof publishBatchPostForMe>[0];

  it("refuses a token-less account and touches NO transport", async () => {
    // THE case this whole unit exists for. post-for-me.ts never reads
    // accessToken, so without the guard this call succeeds and posts for real.
    await expect(
      publishBatchPostForMe(batchParams([tokenlessAccount])),
    ).rejects.toBeInstanceOf(NoApiRailError);
    expect(networkAttempts).toEqual([]);
  });

  it("refuses when NO rail evidence is supplied — silence is not consent", async () => {
    // The batch edge receives PFM social-account ids, not rows, so the
    // evidence has to travel with the call. If a missing account read as
    // "fine", the guard would be satisfied by forgetting to pass anything —
    // which is exactly how a future caller would defeat it by accident.
    await expect(publishBatchPostForMe(batchParams([]))).rejects.toBeInstanceOf(
      NoApiRailError,
    );
    expect(networkAttempts).toEqual([]);
  });

  it("refuses the whole batch when only ONE target is token-less", async () => {
    // A partial batch must not publish. PFM's cross-post is a single call, so
    // there is no per-target refusal available at this edge anyway.
    await expect(
      publishBatchPostForMe({
        targets: [
          { providerAccountId: "pfm-live-1", platform: "INSTAGRAM" },
          { providerAccountId: "pfm-live-2", platform: "TIKTOK" },
        ],
        accounts: [
          tokenedAccount,
          { ...(tokenlessAccount as object), providerAccountId: "pfm-live-2" },
        ],
        caption: "hello",
        videoUrl: "https://example.com/v.mp4",
        externalId: "post-batch-2",
      } as unknown as Parameters<typeof publishBatchPostForMe>[0]),
    ).rejects.toBeInstanceOf(NoApiRailError);
    expect(networkAttempts).toEqual([]);
  });

  it("positive control — a tokened account gets PAST the rail guard", async () => {
    const err = await publishBatchPostForMe(
      batchParams([tokenedAccount]),
    ).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NoApiRailError);
  });
});

describe("the guard sits on every real-publish edge", () => {
  // Source assertions, deliberately duplicating what the behaviour tests
  // above cover. They catch the case behaviour cannot: a refactor that keeps
  // the call but moves it AFTER the work it was meant to prevent.
  const read = (p: string) =>
    readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

  it("publishForAccount asserts the rail before resolving a provider", () => {
    const src = read("lib/providers/index.ts");
    const fn = src.slice(
      src.indexOf("export async function publishForAccount"),
    );
    expect(fn).toContain("assertApiRail(");
    expect(fn.indexOf("assertApiRail(")).toBeLessThan(
      fn.indexOf("getProviderForAccount("),
    );
  });

  it("getProviderForAccount asserts the rail before castProviderName", () => {
    const src = read("lib/providers/index.ts");
    const fn = src.slice(
      src.indexOf("export async function getProviderForAccount"),
    );
    expect(fn).toContain("assertApiRail(");
    expect(fn.indexOf("assertApiRail(")).toBeLessThan(
      fn.indexOf("castProviderName("),
    );
  });

  it("publishBatchPostForMe asserts the rail before building the request body", () => {
    const src = read("lib/providers/post-for-me.ts");
    const fn = src.slice(
      src.indexOf("export async function publishBatchPostForMe"),
    );
    expect(fn).toContain("assertApiRailForProviderAccountIds(");
    expect(fn.indexOf("assertApiRailForProviderAccountIds(")).toBeLessThan(
      fn.indexOf("buildBatchPublishBody("),
    );
  });

  it("the batch edge's only caller supplies rail evidence", () => {
    // publish-kill-switch.test.ts proves lib/posting/batch-publish.ts is the
    // ONLY caller of publishBatchPostForMe. Evidence is a required parameter,
    // so tsc already enforces this — but a future caller could satisfy the
    // type with a re-query on the hot path, and the point of taking the rows
    // from the claim loop is that it costs no extra query.
    const src = read("lib/posting/batch-publish.ts");
    const call = src.slice(src.indexOf("await publishBatchPostForMe({"));
    expect(call).toContain("accounts: claimedTargets.map((t) => t.account)");
  });
});
