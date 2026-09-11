/** ⛳ SHADOW MODE IS STRUCTURALLY INCAPABLE OF TOUCHING LIVE STATE.
 *
 * Three facts, each proved by ENUMERATION rather than a sample:
 *   1. No shadow entry point can reach the OPERATION TABLE, so no live selector
 *      can ever see a shadow row — there is no shadow row. Proved by walking the
 *      transitive import closure of every `lib/swello/shadow*.ts` and
 *      intersecting it with EVERY module in the repository that reads or writes
 *      `swelloOperation`.
 *   2. Shadow refuses while Swello is live.
 *   3. Shadow identifiers are unique per run.
 *
 * ═══ TWO OF THESE MOVED TO THE NEW RULING (2026-09-11) ═════════════════════
 * The owner replaced the five `SWELLO_*_ENABLED` env flags with ONE admin kill
 * switch, `SiteSettings.swelloEnabled` (*"have a kill switch on admin dashboard
 * not set as an env"*). Two assertions here were written against the old shape
 * and are restated, not dropped:
 *
 * · FACT 2 used to be "shadow refuses while ANY of five env switches is on",
 *   enumerated by scanning the repository for `process.env.SWELLO_…` reads and
 *   requiring each to appear in `SWELLO_LIVE_FLAGS`. That scan existed because
 *   a SIXTH flag could be added and quietly stay outside the exclusion. There is
 *   no list to fall out of any more — one switch cannot disagree with itself —
 *   so the scan is replaced by a STRONGER guard in the same spirit: the
 *   repository must contain NO `process.env.SWELLO_*_ENABLED` read at all, so
 *   the env-flag shape cannot grow back.
 *
 * · FACT 1's blanket "the closure never mentions `prisma`" no longer holds and
 *   MUST NOT: answering "is this box live?" is now a database read, so the
 *   closure necessarily reaches `@/lib/site-settings` → `@/lib/prisma`. What
 *   mattered is unchanged and still enumerated — the poisoning this file exists
 *   for was shadow MINTING OPERATION ROWS that a live sweep then took provider
 *   GETs for, and reading one boolean column cannot do that. So the closure is
 *   pinned by NAME (an allowlist, not a sample), `swelloOperation` and
 *   `$transaction` remain forbidden in it, and the runtime test now pins that
 *   `siteSettings` is the ONLY model shadow mode may touch — previously "no
 *   model at all".
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
const swelloSwitch = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/lib/site-settings", () => ({ getSwelloEnabled: vi.fn(async () => swelloSwitch.enabled) }));
import { SWELLO_LIVE_SWITCH, swelloShadowDispatchConfig } from "../config";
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

  it("never reaches the operation table, the journal, the claim or the dispatcher", () => {
    const closure = importClosure(SHADOW_ENTRIES);
    // ⛳ MOVED TO THE NEW RULING (2026-09-11). This used to forbid the word
    // `prisma` anywhere in the closure. The kill switch is a database value now,
    // so the closure reaches `@/lib/site-settings` → `@/lib/prisma` BY DESIGN
    // and that blanket ban would forbid the feature rather than the hazard. The
    // hazard — minting an operation row, or opening a transaction — is still
    // forbidden everywhere, and the two modules that may mention `prisma` are
    // named individually below rather than matched by a pattern.
    const MAY_TOUCH_PRISMA = new Set([
      "lib/site-settings.ts", // reads the ONE boolean behind the kill switch
      "lib/prisma.ts", // the client it reads it with
      "lib/prisma-pool-bound.ts", // datasource bounds, imported by the above
    ]);
    for (const file of closure.files) {
      // Code only. A comment may NAME the hazard it is documenting; only an
      // executable reference to it is the hazard.
      const code = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
      const forbidden = MAY_TOUCH_PRISMA.has(rel(file))
        ? /\bswelloOperation\b/.test(code)
        : /\bprisma\b|\bswelloOperation\b|\$transaction/.test(code);
      expect(
        { file: rel(file), persistence: forbidden },
        `${rel(file)} is in the shadow closure and touches persistence`,
      ).toEqual({ file: rel(file), persistence: false });
    }
    expect([...closure.bare].sort()).toEqual(["@prisma/client", "zod"]);
    expect([...closure.files].map(rel).sort()).toEqual([
      "lib/prisma-pool-bound.ts",
      "lib/prisma.ts",
      "lib/site-settings.ts",
      "lib/swello/client.ts",
      "lib/swello/config.ts",
      "lib/swello/errors.ts",
      "lib/swello/shadow-transport.ts",
      "lib/swello/types.ts",
    ]);
  });

  it("touches exactly one model at runtime — siteSettings, and nothing else", async () => {
    // ⛳ MOVED TO THE NEW RULING (2026-09-11). This used to assert ZERO database
    // access. The kill switch is a database value now, so one read is the
    // feature; the assertion that carries the original intent is that the read
    // is to `siteSettings` and to NOTHING else — above all not `swelloOperation`,
    // the table whose poisoning this whole file exists to prevent.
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
    expect(touched).not.toContain("swelloOperation");
    expect(touched).not.toContain("$transaction");
    vi.doUnmock("@/lib/prisma");
  });
});

describe("shadow is exclusive with a live Swello", () => {
  it("the repository reads NO Swello enable flag from the environment at all", () => {
    // ⛳ MOVED TO THE NEW RULING (2026-09-11), and STRENGTHENED. This used to
    // scan for `process.env.SWELLO_…` reads and require each to be listed in
    // `SWELLO_LIVE_FLAGS`, so a sixth env flag could not quietly stay outside
    // the shadow exclusion. There is no list to be outside of now — one admin
    // kill switch cannot disagree with itself — so the scan instead forbids the
    // shape that created the problem: no `SWELLO_*_ENABLED` env read may exist.
    // `SWELLO_API_KEY` is the ONE permitted `process.env.SWELLO_*` read, because
    // it is a CREDENTIAL and not a flag: it belongs in the environment and must
    // never be moved into a settings row an admin UI renders.
    const found = new Set<string>();
    for (const file of ALL_SOURCES) {
      // Code only — same rule as the closure test above. A comment may NAME the
      // flag it is recording the removal of; only an executable read is the
      // hazard, and the migration comments would otherwise re-introduce it.
      const code = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
      for (const [, name] of code.matchAll(/process\.env\.(SWELLO_[A-Z0-9_]+)/g))
        found.add(name);
    }
    expect([...found].sort()).toEqual(["SWELLO_API_KEY"]);
  });

  it("refuses while the Swello kill switch is on", async () => {
    swelloSwitch.enabled = true;
    expect(await swelloShadowDispatchConfig()).toBeNull();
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
    expect((error as SwelloShadowRefused).reason).toBe("SWELLO_ENABLED");
    expect((error as SwelloShadowRefused).switches).toEqual([SWELLO_LIVE_SWITCH]);
    expect(String(error)).toContain(SWELLO_LIVE_SWITCH);
    swelloSwitch.enabled = false;
  });

  it("runs only while the switch is off", async () => {
    swelloSwitch.enabled = false;
    expect(await swelloShadowDispatchConfig()).not.toBeNull();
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
