/**
 * ARCHITECTURE FITNESS TEST — the write-boundary guard for stored thumbnails.
 *
 * The invariant: every thumbnail we persist must live on OUR storage
 * (media.rippleugc.com / S3), mirrored at ingest by
 * lib/inspiration/thumbnail-mirror.ts. That invariant kept breaking the same
 * way — someone adds a new ingest path, writes the platform's signed CDN url
 * straight onto the row, and hours later the signature expires into a blank
 * tile that nothing reports.
 *
 * WHY THIS SHAPE, and not a runtime choke point: every producer sets the
 * thumbnail as ONE FIELD inside a much larger create/update payload (15-field
 * upserts, `$transaction` blocks, `createMany`). A helper that "owns" the
 * write would have to wrap Prisma itself — a large refactor with real
 * blast radius for a problem that is fundamentally about REVIEW ATTENTION, not
 * about runtime behaviour. `thumbnailMirrorFields()` /
 * `platformPostThumbnailFields()` give producers a one-line correct path; this
 * test is what makes skipping that path impossible to do SILENTLY. It costs
 * nothing at runtime and fails at CI time, which is exactly when a new ingest
 * path should be questioned.
 *
 * WHEN THIS TEST FAILS: you added (or moved) a Prisma write that persists a
 * thumbnail. That is fine — but first make sure the url you are writing came
 * from `mirrorThumbnails` / `mirrorThumbnailToStorage`, and that you persisted
 * `thumbnailMirroredAt` alongside it (use the `*Fields` helpers). Then add the
 * file to ALLOWED_WRITE_SITES below with a one-line note. Do NOT add it
 * without doing the first part — the allowlist is a review checkpoint, not a
 * formality.
 *
 * Scope note: `mediaUrl` is checked ONLY on PlatformPost, where it holds the
 * THUMBNAIL (see lib/inspiration/heal-thumbnail.ts's PLATFORM_POST branch). On
 * TrendVideo / PublicCreatorVideo / TrendingFormatExampleVideo, `mediaUrl` is
 * the playable VIDEO url — a different concern with a different lifecycle.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Repo root — this file lives at <root>/lib/inspiration/__tests__/. */
const ROOT = join(__dirname, "..", "..", "..");

const SEARCH_DIRS = ["app", "lib", "scripts", "worker"];
const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  ".git",
  ".claude",
  "__tests__",
]);

/**
 * model → the field name that holds its THUMBNAIL. Prisma delegate names are
 * the camelCase model names used as `prisma.<delegate>` / `tx.<delegate>`.
 */
const THUMBNAIL_FIELD_BY_DELEGATE: Record<string, string> = {
  trendVideo: "thumbnailUrl",
  publicCreatorVideo: "thumbnailUrl",
  trendingFormatExampleVideo: "thumbnailUrl",
  platformPost: "mediaUrl",
};

/**
 * Files allowed to write a thumbnail field LITERALLY (`thumbnailUrl: x`)
 * instead of spreading a `*Fields()` helper.
 *
 * Each of these has a reason it cannot use the helper: it makes an explicit,
 * reviewed durability decision that the helper does not model (a heal path
 * that deliberately stores an ephemeral url with a NULL stamp; a backfill that
 * only ever writes an already-confirmed-durable url; a publish path whose url
 * is ours by construction).
 */
const ALLOWED_LITERAL_WRITES: ReadonlyArray<{ file: string; why: string }> = [
  {
    file: "lib/inspiration/heal-thumbnail.ts",
    why: "updateRowThumbnail takes an EXPLICIT `durable` flag — it writes both the ephemeral 'immediate improvement' url (stamp null) and the durable upgrade (stamp set)",
  },
  {
    file: "lib/platform-posts/thumbnail-heal.ts",
    why: "same two-phase heal: fresh ephemeral url with a null stamp, then persistDurableFromBytes repoints at the mirrored url",
  },
  {
    file: "lib/sync/track-published-post.ts",
    why: "mediaUrl is getPublicUrl(video.thumbnailPath) — OUR storage by construction, never a platform CDN url",
  },
  {
    file: "scripts/backfill-thumbnail-mirror.ts",
    why: "writes only when the mirror reported durable:true",
  },
  {
    file: "scripts/backfill-mirror-thumbnails.ts",
    why: "writes only resolveBackfillThumbnail's finalUrl, which is set only on a durable mirror",
  },
];

/**
 * Ingest producers. These must route their thumbnail through the mirror
 * helpers, so they must NOT appear in the literal-write scan at all.
 */
const MIRRORING_PRODUCERS: readonly string[] = [
  "lib/inspiration/ingest.ts",
  "lib/inspiration/format-discovery.ts",
  "lib/popular-creator-sync.ts",
  "lib/scrape/refresh-public-creator.ts",
  "lib/posts/reference-from-url.ts",
  "lib/sync/instagram-sync.ts",
  "lib/sync/tiktok-sync.ts",
  "lib/sync/youtube-sync.ts",
  "lib/providers/post-for-me.ts",
  "worker/example-video.ts",
  "app/api/admin/inspiration/seed-trend-from-creators/route.ts",
];

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    let s;
    try {
      s = statSync(full);
    } catch {
      continue;
    }
    if (s.isDirectory()) walk(full, out);
    else if (
      (name.endsWith(".ts") || name.endsWith(".tsx")) &&
      !name.endsWith(".test.ts") &&
      !name.endsWith(".test.tsx")
    ) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Every `<prisma|tx>.<delegate>.<write>(...)` whose payload sets that model's
 * thumbnail field. The 3000-char window comfortably covers the largest real
 * payload (the PFM upsert) without spilling into the next statement.
 */
function findThumbnailWriteSites(): Array<{ file: string; line: number; detail: string }> {
  const hits: Array<{ file: string; line: number; detail: string }> = [];
  const delegates = Object.keys(THUMBNAIL_FIELD_BY_DELEGATE).join("|");
  const callRe = new RegExp(
    // `\s*` around the second dot: several call sites break the line between
    // the delegate and the method (`prisma.trendVideo\n  .update({`).
    `\\b(?:prisma|tx)\\.(${delegates})\\s*\\.\\s*(create|createMany|update|updateMany|upsert)\\(`,
    "g",
  );

  for (const abs of walk(join(ROOT, "."), []).filter((f) =>
    SEARCH_DIRS.some((d) => relative(ROOT, f).startsWith(d + sep)),
  )) {
    const src = readFileSync(abs, "utf8");
    for (const m of src.matchAll(callRe)) {
      const delegate = m[1];
      const field = THUMBNAIL_FIELD_BY_DELEGATE[delegate];
      const window = src.slice(m.index!, m.index! + 3000);
      // `field:` as an object KEY being assigned — not `select: { field: true }`.
      const assigns = new RegExp(`\\b${field}\\s*:(?!\\s*true\\b)`).test(window);
      if (!assigns) continue;
      hits.push({
        file: relative(ROOT, abs).split(sep).join("/"),
        line: src.slice(0, m.index!).split("\n").length,
        detail: `${delegate}.${m[2]} sets ${field}`,
      });
    }
  }
  return hits;
}

describe("thumbnail write-boundary guard", () => {
  it("the scanner still matches real write sites (anti-vacuity floor)", () => {
    // If the scanner regex ever stops matching, every other assertion in this
    // file would pass vacuously. Pin a floor and two known members.
    const sites = findThumbnailWriteSites();
    expect(sites.length).toBeGreaterThanOrEqual(8);
    const files = sites.map((s) => s.file);
    expect(files).toContain("lib/inspiration/heal-thumbnail.ts");
    expect(files).toContain("lib/platform-posts/thumbnail-heal.ts");
  });

  it("no file writes a thumbnail field literally without being on the reviewed allowlist", () => {
    const allowed = new Set(ALLOWED_LITERAL_WRITES.map((a) => a.file));
    const unexpected = findThumbnailWriteSites().filter(
      (s) => !allowed.has(s.file),
    );

    expect(
      unexpected,
      unexpected.length === 0
        ? ""
        : `New literal thumbnail write site(s):\n` +
            unexpected
              .map((u) => `  - ${u.file}:${u.line} (${u.detail})`)
              .join("\n") +
            `\n\nA stored thumbnail MUST be mirrored to our own storage first.\n` +
            `Use mirrorThumbnails() and spread thumbnailMirrorFields() (or\n` +
            `platformPostThumbnailFields() for PlatformPost) so the url and its\n` +
            `thumbnailMirroredAt stamp can never disagree. If this site genuinely\n` +
            `needs a literal write, add it to ALLOWED_LITERAL_WRITES with a note.`,
    ).toEqual([]);
  });

  it("every ingest producer routes its thumbnail through the mirror helpers", () => {
    // The complement of the check above: these files must (a) never write the
    // field literally, and (b) actually call a *Fields() helper. (a) alone
    // would pass for a file that stopped writing a thumbnail entirely.
    const literalWriters = new Set(
      findThumbnailWriteSites().map((s) => s.file),
    );
    const broken: string[] = [];
    for (const file of MIRRORING_PRODUCERS) {
      const src = readFileSync(join(ROOT, file), "utf8");
      const usesHelper =
        src.includes("thumbnailMirrorFields(") ||
        src.includes("platformPostThumbnailFields(");
      if (!usesHelper) broken.push(`${file} — no *Fields() helper call`);
      if (literalWriters.has(file)) {
        broken.push(`${file} — writes the thumbnail field literally`);
      }
    }
    expect(broken).toEqual([]);
  });

  it("the allowlist has no stale entries", () => {
    // A stale entry is a silently-widened guard: the file no longer writes a
    // thumbnail literally, so its allowance now covers nothing — and would
    // cover a future write nobody reviewed.
    const actual = new Set(findThumbnailWriteSites().map((s) => s.file));
    const stale = ALLOWED_LITERAL_WRITES.filter(
      (a) => !actual.has(a.file),
    ).map((a) => a.file);
    expect(stale).toEqual([]);
  });
});
