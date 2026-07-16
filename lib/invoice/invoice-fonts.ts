/**
 * Fonts for the admin invoice PDF renderer.
 *
 * Same bug class as lib/community/digest-card-fonts.ts (READ THAT FILE'S
 * HISTORY FIRST): resvg-js only parses raw TTF/OTF via Rust's ttf-parser —
 * it silently ignores the WOFV2 files most @fontsource packages ship, and
 * with `loadSystemFonts: false` a missing font means glyphs are dropped
 * entirely, not tofu'd. We decompress the bundled WOFF v1 sources into real
 * TTFs under the OS temp dir once per process via lib/fonts/woff1.ts.
 *
 * Two families:
 *  - Inter (400/700/900) — body copy + the heavy "INVOICE" display headlines
 *    (900/Black substitutes for the reference's heavier grotesque display
 *    face — see CONCERNS in the build report: exact typeface is NOT
 *    reproduced, only weight/shape approximated).
 *  - JetBrains Mono (500/700) — uppercase spaced micro-labels, stamp box,
 *    meta table, vertical edge text.
 */
import { createRequire } from "node:module";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { convertWoff1ToSfnt, isSfntFont } from "@/lib/fonts/woff1";

const require = createRequire(import.meta.url);

export const INVOICE_SANS_FAMILY = "Inter";
export const INVOICE_MONO_FAMILY = "JetBrains Mono";

const FONT_SOURCES = [
  {
    module: "@fontsource/inter/files/inter-latin-400-normal.woff",
    ttfName: "inter-latin-400-normal.ttf",
  },
  {
    module: "@fontsource/inter/files/inter-latin-700-normal.woff",
    ttfName: "inter-latin-700-normal.ttf",
  },
  {
    module: "@fontsource/inter/files/inter-latin-900-normal.woff",
    ttfName: "inter-latin-900-normal.ttf",
  },
  {
    module: "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-500-normal.woff",
    ttfName: "jetbrains-mono-latin-500-normal.ttf",
  },
  {
    module: "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff",
    ttfName: "jetbrains-mono-latin-700-normal.ttf",
  },
] as const;

/** Where the per-process TTF copies live (resvg only accepts file PATHS). */
export const INVOICE_FONT_DIR = path.join(tmpdir(), "rippleugc-invoice-fonts");

/** Thrown when the invoice fonts cannot be produced. Callers MUST treat this
 *  as a hard failure — never ship a PDF with dropped glyphs. */
export class InvoiceFontError extends Error {
  constructor(message: string) {
    super(`invoice font load failed: ${message}`);
    this.name = "InvoiceFontError";
  }
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function prepareFontFile(
  source: (typeof FONT_SOURCES)[number],
): Promise<string> {
  let woffPath: string;
  try {
    woffPath = require.resolve(source.module);
  } catch (err) {
    throw new InvoiceFontError(
      `cannot resolve ${source.module} (is the @fontsource package a production dep?): ${describeError(err)}`,
    );
  }
  let woffBytes: Buffer;
  try {
    woffBytes = await readFile(woffPath);
  } catch (err) {
    throw new InvoiceFontError(`cannot read ${woffPath}: ${describeError(err)}`);
  }
  let ttfBytes: Uint8Array;
  try {
    ttfBytes = convertWoff1ToSfnt(woffBytes);
  } catch (err) {
    throw new InvoiceFontError(`${source.module}: ${describeError(err)}`);
  }
  if (!isSfntFont(ttfBytes)) {
    throw new InvoiceFontError(
      `${source.module} did not convert to a raw TTF/OTF resvg can parse`,
    );
  }
  const target = path.join(INVOICE_FONT_DIR, source.ttfName);
  try {
    await mkdir(INVOICE_FONT_DIR, { recursive: true });
    // Write-then-rename: concurrent renders never see a half-written font.
    const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, ttfBytes);
    await rename(tmp, target);
  } catch (err) {
    throw new InvoiceFontError(`cannot write ${target}: ${describeError(err)}`);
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
 * Absolute paths of raw-TTF font files for the invoice renderer, produced
 * once per process (and re-produced if a temp cleaner removed them). Throws
 * InvoiceFontError — LOUDLY, never a silent empty list — when fonts cannot
 * be made available.
 */
export async function loadInvoiceFontFiles(): Promise<readonly string[]> {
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
