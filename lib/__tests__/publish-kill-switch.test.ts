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
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  realPublishAllowed,
  assertRealPublishAllowed,
  RealPublishDisabledError,
} from "@/lib/publish-kill-switch";

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("ALLOW_REAL_PUBLISH", undefined);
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
  const previous = process.env.NODE_ENV;
  vi.stubEnv("NODE_ENV", value);
  try {
    fn();
  } finally {
    vi.stubEnv("NODE_ENV", previous);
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

  // process.cwd(), NOT new URL(...).pathname — the latter keeps percent
  // encoding, and this repo's path contains spaces ("Local%20Dev%20Projects").
  const ROOT = process.cwd();
  /** Every source file under the app, excluding tests. */
  const sources = (): string[] => {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(join(ROOT, dir))) {
        const relPath = dir ? `${dir}/${name}` : name;
        if (statSync(join(ROOT, relPath)).isDirectory()) {
          if (name === "__tests__" || name === "node_modules" || name === ".next") continue;
          walk(relPath);
        } else if (/\.tsx?$/.test(name) && !name.includes(".test.")) {
          out.push(relPath);
        }
      }
    };
    for (const top of ["lib", "app", "worker"]) walk(top);
    return out;
  };
  const strip = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  /** Files that CALL `fn` (its own definition site excluded). */
  const callersOf = (fn: string): string[] =>
    sources()
      .filter((f) => {
        const code = strip(read(f));
        if (!new RegExp(`\\b${fn}\\s*\\(`).test(code)) return false;
        return !new RegExp(`export (async )?function ${fn}\\b`).test(code);
      })
      .sort();
  const filesContaining = (needle: string): string[] =>
    sources().filter((f) => strip(read(f)).includes(needle)).sort();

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
    // ⚠️ This test used to assert only that the seam and the four provider
    // implementations still EXIST, while its comment claimed "adding a fifth
    // provider trips this test". It did not: a fifth provider adds a file the
    // loop never looks at, and a new caller of a per-platform publisher was
    // invisible to it. It could not fail the way it advertised.
    //
    // It now derives the edges from the tree and compares them to an
    // allowlist, so a NEW publish edge fails here and has to be guarded
    // deliberately.
    const providersIndex = read("lib/providers/index.ts");
    expect(providersIndex).toContain("provider.publish(account, options)");

    // 1. Provider implementations. Derived, so a FIFTH provider trips this.
    expect(filesContaining("async publish(")).toEqual([
      "lib/providers/meta-direct.ts",
      "lib/providers/post-for-me.ts",
      "lib/providers/tiktok-direct.ts",
      "lib/providers/youtube-direct.ts",
    ]);

    // 2. The per-platform publishers are reached ONLY from their provider
    //    adapter — never straight from a route, a script or the worker.
    expect(callersOf("publishToInstagram")).toEqual(["lib/providers/meta-direct.ts"]);
    expect(callersOf("publishToTikTok")).toEqual(["lib/providers/tiktok-direct.ts"]);
    expect(callersOf("publishToYouTube")).toEqual(["lib/providers/youtube-direct.ts"]);

    // 3. The two GUARDED entrypoints, and everything allowed to call them.
    //    Adding a caller is fine — it inherits the assertion — but it should
    //    be a conscious act, so it is listed.
    expect(callersOf("publishForAccount")).toEqual([
      "lib/posts/retry-publish.ts",
      "worker/index.ts",
    ]);
    expect(callersOf("publishBatchPostForMe")).toEqual(["lib/posting/batch-publish.ts"]);
  });
});
