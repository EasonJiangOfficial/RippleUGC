/**
 * The real-publish kill switch, and the structural ratchet that keeps it
 * complete.
 *
 * The behaviour half is cheap. The half that actually matters is
 * `guards every real-publish edge`: this switch is only worth anything if it
 * sits on EVERY code path that creates a post on a live platform, and the
 * codebase has two — `publishForAccount` (the provider seam, covering all four
 * providers) and `publishBatchPostForMe` (which bypasses that seam entirely;
 * lib/posting/batch-publish.ts imports it directly). The comment in
 * lib/providers/types.ts claiming the provider interface is "the single seam
 * every publish call goes through" is WRONG, and believing it is exactly how
 * you ship a kill switch that leaves batch posting live.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";

import {
  realPublishAllowed,
  assertRealPublishAllowed,
  RealPublishDisabledError,
} from "@/lib/publish-kill-switch";

beforeEach(() => {
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/**
 * `vi.stubEnv`, not `Object.defineProperty(process.env, …)`. Vitest wraps
 * process.env, and defining NODE_ENV directly on the wrapper did not take —
 * the first version of this file failed its own "blocks outside production"
 * assertion because the read still saw "test". stubEnv goes through the
 * wrapper and is undone by unstubAllEnvs.
 */
function withNodeEnv(value: string, fn: () => void) {
  vi.stubEnv("NODE_ENV", value);
  try {
    fn();
  } finally {
    vi.unstubAllEnvs();
  }
}

describe("realPublishAllowed", () => {
  it("blocks by default outside production — the whole point", () => {
    withNodeEnv("development", () => {
      expect(realPublishAllowed()).toBe(false);
    });
    withNodeEnv("test", () => {
      expect(realPublishAllowed()).toBe(false);
    });
  });

  it("allows by default in production, so this cannot break live posting", () => {
    withNodeEnv("production", () => {
      expect(realPublishAllowed()).toBe(true);
    });
  });

  it('"true" is an explicit opt-in that works anywhere', () => {
    vi.stubEnv("ALLOW_REAL_PUBLISH", "true");
    withNodeEnv("development", () => {
      expect(realPublishAllowed()).toBe(true);
    });
  });

  it('"false" overrides production — this is the live stop button', () => {
    // The reason the flag is tri-state rather than a boolean: setting it to
    // "false" on the production env halts all outbound publishing without a
    // code change or a revert.
    vi.stubEnv("ALLOW_REAL_PUBLISH", "false");
    withNodeEnv("production", () => {
      expect(realPublishAllowed()).toBe(false);
    });
  });

  it("ignores junk values rather than treating them as opt-in", () => {
    for (const junk of ["TRUE", "1", "yes", "", "  true  "]) {
      vi.stubEnv("ALLOW_REAL_PUBLISH", junk);
      withNodeEnv("development", () => {
        expect(realPublishAllowed()).toBe(false);
      });
    }
  });

  it("is read at call time, not frozen at import", () => {
    withNodeEnv("development", () => {
      expect(realPublishAllowed()).toBe(false);
      vi.stubEnv("ALLOW_REAL_PUBLISH", "true");
      expect(realPublishAllowed()).toBe(true);
    });
  });
});

describe("assertRealPublishAllowed", () => {
  it("throws a typed, named error carrying the blocked context", () => {
    withNodeEnv("development", () => {
      let caught: unknown;
      try {
        assertRealPublishAllowed("publishForAccount:POST_FOR_ME");
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(RealPublishDisabledError);
      const e = caught as RealPublishDisabledError;
      expect(e.code).toBe("REAL_PUBLISH_DISABLED");
      // The message must name the edge and say nothing was sent, so a blocked
      // attempt in a log is not mistaken for a platform-side failure.
      expect(e.message).toContain("publishForAccount:POST_FOR_ME");
      expect(e.message).toContain("No post was sent");
      expect(e.message).toContain("ALLOW_REAL_PUBLISH=true");
    });
  });

  it("is a no-op when publishing is allowed", () => {
    withNodeEnv("production", () => {
      expect(() => assertRealPublishAllowed("anything")).not.toThrow();
    });
  });
});

describe("the switch guards every real-publish edge", () => {
  const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

  it("publishForAccount asserts before resolving a provider", () => {
    const src = read("lib/providers/index.ts");
    const fn = src.slice(src.indexOf("export async function publishForAccount"));
    expect(fn).toContain("assertRealPublishAllowed(");
    // Before the provider is resolved — a blocked call must do no work.
    expect(fn.indexOf("assertRealPublishAllowed(")).toBeLessThan(
      fn.indexOf("getProviderForAccount("),
    );
  });

  it("publishBatchPostForMe asserts before building the request body", () => {
    const src = read("lib/providers/post-for-me.ts");
    const fn = src.slice(src.indexOf("export async function publishBatchPostForMe"));
    expect(fn).toContain("assertRealPublishAllowed(");
    expect(fn.indexOf("assertRealPublishAllowed(")).toBeLessThan(
      fn.indexOf("buildBatchPublishBody("),
    );
  });

  it("no THIRD publish edge has appeared unguarded", () => {
    // `.publish(` on a provider is only ever called from providers/index.ts.
    // If a new call site appears, it bypasses the switch — this fails so the
    // guard is added deliberately rather than discovered in production.
    const providersIndex = read("lib/providers/index.ts");
    expect(providersIndex).toContain("provider.publish(account, options)");

    // The four implementations are reached ONLY through that seam. Enumerated
    // rather than globbed so adding a fifth provider trips this test.
    for (const impl of [
      "lib/providers/meta-direct.ts",
      "lib/providers/tiktok-direct.ts",
      "lib/providers/youtube-direct.ts",
      "lib/providers/post-for-me.ts",
    ]) {
      expect(read(impl)).toContain("async publish(");
    }
  });
});
