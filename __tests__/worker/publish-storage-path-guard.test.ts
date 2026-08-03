/**
 * Guard: the publish path must probe/transcode the key it is about to PUBLISH.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * `publishPost` (worker/index.ts) starts from `videoCheck.storagePath` and then
 * may REPLACE it. When a Video row has no file extension on its storage key, the
 * extension-fix block:
 *
 *   1. copies the object to `fixedPath` (`ensureVideoStoragePathInBucket`),
 *   2. repoints `Video.storagePath` at it,
 *   3. `deleteStorageObject(<the ORIGINAL key>)` — the old object is GONE,
 *   4. reassigns `publishStoragePath = fixedPath`.
 *
 * Both downstream steps — `ensureInstagramCompatible` (the Instagram-compliance
 * remux) and `assertDecodableVideo` (the corruption pre-check on the non-IG
 * lane) — were still being handed `videoCheck.storagePath`: the ORIGINAL key,
 * which step 3 had just deleted.
 *
 * The failure is silent, which is what makes it worth a guard. Downloading a
 * deleted key throws, but not a `VideoDecodeError`, so it falls into the generic
 * catch and logs `Transcoding failed: … — proceeding with original` — and the
 * post publishes with the Instagram remux SKIPPED. `extensionForVideoMime`
 * returns `.mp4` even for a null/unknown mime, so `nextPath !== path` holds
 * whenever the extension is missing and the block ALWAYS reassigns.
 *
 * ═══ WHY A SOURCE ASSERTION ════════════════════════════════════════════════
 * `worker/index.ts` is the Railway worker entrypoint: importing it into vitest
 * boots queue consumers, and the repo has no publish-path harness. The defect is
 * "the wrong variable was passed", which is exactly what a source assertion can
 * pin precisely. It is the same technique as build-heap-config-guard.test.ts and
 * railway-worker-build-guard.test.ts.
 *
 * ═══ WHAT IS DELIBERATELY NOT ASSERTED ═════════════════════════════════════
 * Where the calls sit, how many there are, or that `videoCheck.storagePath` is
 * unused elsewhere in the file (it is legitimately the SEED of
 * `publishStoragePath`, and the extension-fix block must delete the ORIGINAL
 * key). Only the argument of these two calls is pinned.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(join(process.cwd(), "worker", "index.ts"), "utf8");

/** Every argument expression passed to `fn(` in the file, in order. */
function callArguments(fn: string): string[] {
  const re = new RegExp(`\\b${fn}\\(([^)]*)\\)`, "g");
  const args: string[] = [];
  for (const m of source.matchAll(re)) args.push(m[1].trim());
  return args;
}

describe("worker publish path uses the POST-extension-fix storage key", () => {
  it("hands ensureInstagramCompatible the publish key, never the original", () => {
    const args = callArguments("ensureInstagramCompatible");
    // The import/definition site takes no argument; only real calls matter.
    const calls = args.filter((a) => a.length > 0);
    expect(calls.length).toBeGreaterThan(0);
    for (const arg of calls) {
      expect(
        arg,
        "ensureInstagramCompatible must be given `publishStoragePath` — " +
          "`videoCheck.storagePath` may already have been deleted by the " +
          "extension-fix block, and the resulting 404 is swallowed as a " +
          "generic transcode failure that silently skips the IG remux",
      ).toBe("publishStoragePath");
    }
  });

  it("hands assertDecodableVideo the publish key, never the original", () => {
    const calls = callArguments("assertDecodableVideo").filter((a) => a.length > 0);
    expect(calls.length).toBeGreaterThan(0);
    for (const arg of calls) {
      expect(
        arg,
        "assertDecodableVideo must probe the key that is about to be " +
          "published, not the pre-extension-fix key that may no longer exist",
      ).toBe("publishStoragePath");
    }
  });

  it("still deletes the ORIGINAL key (the one thing that must keep using it)", () => {
    // Sanity: the guard above must not be satisfiable by deleting the
    // extension-fix block wholesale.
    expect(source).toMatch(/deleteStorageObject\(publishStoragePath\)/);
    expect(source).toMatch(/publishStoragePath = fixedPath/);
  });
});
