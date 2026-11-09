/**
 * Fonts for the daily digest summary card. History of THIS exact bug — do not
 * regress it a third time:
 *
 *  1. sharp/librsvg + `system-ui` → tofu/empty text on slim Docker images
 *     (no system fonts installed).
 *  2. PR #661 switched to resvg-js + @fontsource woff2 `fontFiles` → still
 *     EMPTY stat tiles: resvg's fontdb (ttf-parser) only reads raw TTF/OTF and
 *     silently ignores woff2, and with `loadSystemFonts: false` that left ZERO
 *     usable fonts, so every `<text>` node was dropped from the render.
 *  3. Now: decompress the bundled WOFF v1 files (plain zlib around the
 *     original TTF tables — Node core can do it) into real TTFs under the OS
 *     temp dir once per process, verify the sfnt magic, and FAIL LOUDLY with
 *     DigestCardFontError when anything is off so callers send a text-only
 *     digest instead of shipping a glyphless card.
 */
import { createRequire } from "node:module";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { convertWoff1ToSfnt, isSfntFont } from "@/lib/fonts/woff1";

const require = createRequire(import.meta.url);

export const DIGEST_CARD_FONT_FAMILY = "Inter";

/** Bundled WOFF v1 sources (Inter latin 400/600/700) → temp-dir TTF filenames. */
const FONT_SOURCES = [
  {
    module: "@fontsource/inter/files/inter-latin-400-normal.woff",
    ttfName: "inter-latin-400-normal.ttf",
  },
  {
    module: "@fontsource/inter/files/inter-latin-600-normal.woff",
    ttfName: "inter-latin-600-normal.ttf",
  },
  {
    module: "@fontsource/inter/files/inter-latin-700-normal.woff",
    ttfName: "inter-latin-700-normal.ttf",
  },
] as const;

/** Where the per-process TTF copies live (resvg only accepts file PATHS). */
export const DIGEST_CARD_FONT_DIR = path.join(
  tmpdir(),
  "rippleugc-digest-card-fonts",
);

/** Thrown when the card fonts cannot be produced. Callers MUST treat this as
 *  "send the digest without the image" — never ship a card without glyphs. */
export class DigestCardFontError extends Error {
  constructor(message: string) {
    super(`digest card font load failed: ${message}`);
    this.name = "DigestCardFontError";
  }
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Resolve → read → WOFF1-decompress → validate → atomically publish one TTF. */
async function prepareFontFile(
  source: (typeof FONT_SOURCES)[number],
): Promise<string> {
  let woffPath: string;
  try {
    woffPath = require.resolve(source.module);
  } catch (err) {
    throw new DigestCardFontError(
      `cannot resolve ${source.module} (is @fontsource/inter in production deps?): ${describeError(err)}`,
    );
  }
  let woffBytes: Buffer;
  try {
    woffBytes = await readFile(woffPath);
  } catch (err) {
    throw new DigestCardFontError(
      `cannot read ${woffPath}: ${describeError(err)}`,
    );
  }
  let ttfBytes: Uint8Array;
  try {
    ttfBytes = convertWoff1ToSfnt(woffBytes);
  } catch (err) {
    throw new DigestCardFontError(`${source.module}: ${describeError(err)}`);
  }
  if (!isSfntFont(ttfBytes)) {
    throw new DigestCardFontError(
      `${source.module} did not convert to a raw TTF/OTF resvg can parse`,
    );
  }
  const target = path.join(DIGEST_CARD_FONT_DIR, source.ttfName);
  try {
    await mkdir(DIGEST_CARD_FONT_DIR, { recursive: true });
    // Write-then-rename: concurrent renders never see a half-written font.
    const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, ttfBytes);
    await rename(tmp, target);
  } catch (err) {
    throw new DigestCardFontError(`cannot write ${target}: ${describeError(err)}`);
  }
  return target;
}

async function allPresent(paths: readonly string[]): Promise<boolean> {
  try {
    await Promise.all(paths.map((p) => stat(p)));
    return true;
  } catch {
    return false;
  }
}

let cachedPaths: readonly string[] | null = null;
let inflight: Promise<readonly string[]> | null = null;

/**
 * Absolute paths of raw-TTF font files for the digest card renderer, produced
 * once per process (and re-produced if a temp cleaner removed them). Throws
 * DigestCardFontError — LOUDLY, never a silent empty list — when the fonts
 * cannot be made available.
 */
export async function loadDigestCardFontFiles(): Promise<readonly string[]> {
  if (cachedPaths && (await allPresent(cachedPaths))) return cachedPaths;
  if (!inflight) {
    inflight = Promise.all(FONT_SOURCES.map(prepareFontFile)).finally(() => {
      inflight = null;
    });
  }
  const paths = await inflight;
  cachedPaths = paths;
  return paths;
}
