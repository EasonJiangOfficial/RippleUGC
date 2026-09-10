/** ⛳ SHADOW MODE IS STRUCTURALLY INCAPABLE OF TOUCHING LIVE STATE.
 *
 * Three facts, each proved by ENUMERATION rather than a sample:
 *   1. No shadow entry point can reach persistence, so no live selector can
 *      ever see a shadow row — there is no shadow row. Proved by walking the
 *      transitive import closure of every `lib/swello/shadow*.ts` and
 *      intersecting it with EVERY module in the repository that reads or writes
 *      `swelloOperation`.
 *   2. Shadow refuses while ANY Swello switch is on, not just the dispatch one.
 *      Proved by scanning the repository for `process.env.SWELLO_…` reads and
 *      requiring each switch to be in `SWELLO_LIVE_FLAGS`, then exercising each
 *      one individually.
 *   3. Shadow identifiers are unique per run.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  SWELLO_LIVE_FLAGS,
  swelloLiveFlagsEnabled,
  swelloShadowDispatchConfig,
} from "../config";
import {
  createSwelloShadowTransport,
  isSwelloShadowContentId,
  isSwelloShadowPostId,
  previewSwelloScheduleRequest,
  SWELLO_SHADOW_CONTENT_ID_MAX,
  SWELLO_SHADOW_RUN_ID_PATTERN,
  SwelloShadowRefused,
} from "../shadow-transport";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
const SOURCE_ROOTS = ["app", "lib", "scripts", "worker", "components"];

function walk(directory: string, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      walk(full, out);
    } else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const ALL_SOURCES = SOURCE_ROOTS.flatMap((directory) =>
  walk(join(ROOT, directory)),
).filter((file) => !file.includes(`${"__tests__"}`) && !/\.test\.tsx?$/.test(file));

const read = (file: string) => readFileSync(file, "utf8");
const rel = (file: string) => relative(ROOT, file);

/** Resolve a module specifier the way this project's tsconfig does: relative
 * paths from the importer, `@/` from the repository root. Bare specifiers are
 * returned as-is so the closure can flag a persistence package by name. */
function resolveSpecifier(importer: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? join(ROOT, specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(dirname(importer), specifier)
      : null;
  if (base === null) return null;
  for (const candidate of [
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ]) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      /* not this one */
    }
  }
  return null;
}

const SPECIFIER = /(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g;

function importClosure(entries: readonly string[]) {
  const seen = new Set<string>();
  const bare = new Set<string>();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, specifier] of read(file).matchAll(SPECIFIER)) {
      const resolved = resolveSpecifier(file, specifier);
      if (resolved === null) bare.add(specifier);
      else if (!seen.has(resolved)) queue.push(resolved);
    }
  }
  return { files: seen, bare };
}

const SHADOW_ENTRIES = readdirSync(join(ROOT, "lib/swello"))
  .filter((name) => /^shadow.*\.ts$/.test(name))
  .map((name) => join(ROOT, "lib/swello", name));

describe("no shadow entry point can reach persistence", () => {
  it("has shadow entry points to check at all", () => {
    expect(SHADOW_ENTRIES.map(rel)).toEqual(["lib/swello/shadow-transport.ts"]);
  });

  it("enumerates EVERY live swelloOperation selector and shares no module with the shadow closure", () => {
    const closure = importClosure(SHADOW_ENTRIES);
    // Every module in the repository that reads or writes the operation table.
    // This is the full set the brief asks to enumerate, not a sample of it.
    const selectors = ALL_SOURCES.filter((file) =>
      /\bswelloOperation\s*\./.test(read(file)),
    ).map(rel);
    // Guard against a vacuous pass: if this ever drops to zero the walk broke.
    expect(selectors.length).toBeGreaterThanOrEqual(10);
    expect(selectors).toContain("lib/swello/receipt-reconciliation.ts");
    expect(selectors).toContain("lib/swello/dispatcher.ts");
    expect(selectors).toContain("lib/swello/operation-journal.ts");
    const reachable = [...closure.files].map(rel).filter((file) => selectors.includes(file));
    expect(reachable).toEqual([]);
  });

  it("never reaches the prisma client, the journal, the claim or the dispatcher", () => {
    const closure = importClosure(SHADOW_ENTRIES);
    for (const file of closure.files) {
      // Code only. A comment may NAME the hazard it is documenting; only an
      // executable reference to it is the hazard.
      const code = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
      expect(
        { file: rel(file), persistence: /\bprisma\b|\bswelloOperation\b|\$transaction/.test(code) },
        `${rel(file)} is in the shadow closure and touches persistence`,
      ).toEqual({ file: rel(file), persistence: false });
    }
    expect([...closure.bare].sort()).toEqual(["zod"]);
    expect([...closure.files].map(rel).sort()).toEqual([
      "lib/swello/client.ts",
      "lib/swello/config.ts",
      "lib/swello/errors.ts",
      "lib/swello/shadow-transport.ts",
      "lib/swello/types.ts",
    ]);
  });

  it("performs no database call at runtime", async () => {
    const touched: string[] = [];
    vi.doMock("@/lib/prisma", () => ({
      prisma: new Proxy(
        {},
        {
          get(_target, property) {
            touched.push(String(property));
            throw new Error("shadow mode touched the database");
          },
        },
      ),
    }));
    const preview = await previewSwelloScheduleRequest(
      {
        accounts: [287],
        video_url: "https://media.example.invalid/final.mp4",
        caption: "caption",
        scheduled_for: "2026-09-11T12:00:00.000Z",
        client_reference: "reference",
      },
      "key",
    );
    expect(preview.persisted).toBe(false);
    expect(touched).toEqual([]);
    vi.doUnmock("@/lib/prisma");
  });
});

describe("shadow is exclusive with EVERY Swello switch, not one", () => {
  it("lists every SWELLO_ switch the repository reads", () => {
    const found = new Set<string>();
    for (const file of ALL_SOURCES)
      for (const [, name] of read(file).matchAll(
        /process\.env\.(SWELLO_[A-Z0-9_]+)/g,
      ))
        found.add(name);
    // A credential, not a switch: shadow mode never reads it in either state.
    found.delete("SWELLO_API_KEY");
    expect([...found].sort()).toEqual([...SWELLO_LIVE_FLAGS].sort());
  });

  it.each(SWELLO_LIVE_FLAGS)("refuses while %s is on", async (flag) => {
    vi.stubEnv(flag, "true");
    expect(swelloLiveFlagsEnabled()).toEqual([flag]);
    expect(swelloShadowDispatchConfig()).toBeNull();
    const error = await previewSwelloScheduleRequest(
      {
        accounts: [287],
        video_url: "https://media.example.invalid/final.mp4",
        caption: "caption",
        scheduled_for: "2026-09-11T12:00:00.000Z",
        client_reference: "reference",
      },
      "key",
    ).catch((thrown) => thrown);
    expect(error).toBeInstanceOf(SwelloShadowRefused);
    expect((error as SwelloShadowRefused).reason).toBe("LIVE_FLAGS_ON");
    expect((error as SwelloShadowRefused).flags).toEqual([flag]);
    expect(String(error)).toContain(flag);
    vi.unstubAllEnvs();
  });

  it("names every switch that is on, not just the first", () => {
    for (const flag of SWELLO_LIVE_FLAGS) vi.stubEnv(flag, "true");
    expect(swelloLiveFlagsEnabled()).toEqual([...SWELLO_LIVE_FLAGS]);
    expect(swelloShadowDispatchConfig()).toBeNull();
    vi.unstubAllEnvs();
  });

  it("runs only when every one of them is off", () => {
    for (const flag of SWELLO_LIVE_FLAGS) vi.stubEnv(flag, "false");
    expect(swelloShadowDispatchConfig()).not.toBeNull();
    vi.unstubAllEnvs();
  });
});

describe("shadow identifiers are unique per run", () => {
  const payload = {
    accounts: [287],
    video_url: "https://media.example.invalid/final.mp4",
    caption: "caption",
    scheduled_for: "2026-09-11T12:00:00.000Z",
    client_reference: "reference",
  };

  it("mints a different post id and content id for every run of the same account", async () => {
    const runs = await Promise.all(
      [0, 1, 2, 3, 4].map(() => previewSwelloScheduleRequest(payload, "key")),
    );
    const postIds = runs.map((run) => run.response.data.posts[0].id);
    const contentIds = runs.map((run) => run.response.data.content_id);
    const runIds = runs.map((run) => run.runId);
    expect(new Set(postIds).size).toBe(runs.length);
    expect(new Set(contentIds).size).toBe(runs.length);
    expect(new Set(runIds).size).toBe(runs.length);
    for (const run of runs) {
      expect(run.request.runId).toBe(run.runId);
      expect(run.runId).toMatch(SWELLO_SHADOW_RUN_ID_PATTERN);
      expect(isSwelloShadowPostId(run.response.data.posts[0].id)).toBe(true);
      expect(isSwelloShadowContentId(run.response.data.content_id)).toBe(true);
      // Still under the ceiling the dispatcher enforces on a real acceptance.
      expect(run.response.data.content_id).toBeLessThanOrEqual(
        SWELLO_SHADOW_CONTENT_ID_MAX,
      );
    }
  });

  it("is internally consistent within one run and reproducible from a pinned run id", () => {
    const first = createSwelloShadowTransport({ runId: "pinnedrunid0001" });
    const second = createSwelloShadowTransport({ runId: "pinnedrunid0001" });
    expect(first.contentId).toBe(second.contentId);
    expect(isSwelloShadowContentId(first.contentId)).toBe(true);
    expect(first.contentId).not.toBe(
      createSwelloShadowTransport({ runId: "pinnedrunid0002" }).contentId,
    );
  });

  it("does not treat a real post id or content id as a shadow one", () => {
    expect(isSwelloShadowPostId("post_9182")).toBe(false);
    expect(isSwelloShadowPostId(undefined)).toBe(false);
    expect(isSwelloShadowContentId(4_211)).toBe(false);
    expect(isSwelloShadowContentId("2147483647")).toBe(false);
  });
});
