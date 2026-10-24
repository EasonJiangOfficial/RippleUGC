/**
 * Source guard: presigned URLs must not reach a log line unredacted.
 *
 * 2026-10-23: a failed ffprobe on a presigned S3 URL was logged whole, which
 * printed the AWS access key id and a live signature into Railway logs. The
 * fix redacts at the boundary (lib/log-redact.ts, lib/exec-file.ts). This
 * guard keeps new code on that boundary:
 *
 *   1. No file under lib/, worker/ or app/ uses child_process `execFile` /
 *      `execFileSync` (promisified, `cp.execFile`, or the callback form)
 *      outside lib/exec-file.ts — its failure is `Command failed: <every
 *      arg>`, URL included. Use `execFileAsync` from "@/lib/exec-file". The
 *      reviewed exceptions below drop or redact the error themselves.
 *   2. No console.* / logger.* call under lib/, worker/ or app/ that mentions
 *      a signed-URL variable — a name like `signedUrl` / `presignedUrl`, or any
 *      name bound from a signing call (`createSignedDownloadUrl(...)`,
 *      `deps.signUrl(...)`, `getSignedUrl(...)`, `presign...(...)`) in that
 *      file — unless the call passes it through `redactLogText(...)`.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

const FILES = ["lib", "worker", "app"].flatMap((d) => sourceFiles(join(ROOT, d)));

/**
 * Raw child_process execFile users, reviewed 2026-10-23. Each one either drops
 * the error (`resolve(null)` / `resolve(!err)`) or passes it through
 * redactLogText before it leaves. A new entry needs the same review.
 */
const RAW_EXECFILE_ALLOWED = new Set([
  "lib/exec-file.ts", // the redacting wrapper itself
  "lib/transcription.ts", // yt-dlp: callbacks discard err
  "lib/inspiration/native-captions.ts", // yt-dlp: callback discards err
  "lib/scrape/fetch-single-video.ts", // yt-dlp: err.message goes through redactLogText
]);

const CHILD_PROCESS_RE = /\bfrom\s+["'](?:node:)?child_process["']|\brequire\s*\(\s*["'](?:node:)?child_process["']\s*\)/;
const EXECFILE_USE_RE = /\bexecFile(?:Sync)?\s*[(,)}]/;

/** Source with // and /* *\/ comments blanked, so prose mentioning execFile doesn't count. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function usesRawExecFile(src: string): boolean {
  const code = stripComments(src);
  return CHILD_PROCESS_RE.test(code) && EXECFILE_USE_RE.test(code);
}

/** Text of the call starting at the `(` at `open`, through its matching `)`. */
function callText(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(open, i + 1);
  }
  return src.slice(open);
}

const SIGNED_NAME_RE = /^(?:pre)?signed\w*url$/i;
// The callee's last identifier: createSignedDownloadUrl, signUrl, getSignedUrl, presignPut, ...
const SIGNING_CALL_BIND_RE =
  /\b(?:const|let|var)\s+(\w+)\s*=\s*(?:await\s+)?(?:[\w$]+\.)*(?:\w*sign\w*url|presign\w*)\s*\(/gi;
const LOG_CALL_RE = /\b(?:console\.(?:log|info|warn|error|debug)|logger\.(?:info|warn|error|stdout|stderr|phase))\s*\(/g;

function signedNames(src: string): Set<string> {
  const names = new Set<string>();
  for (const m of src.matchAll(SIGNING_CALL_BIND_RE)) {
    names.add(m[1]);
  }
  for (const m of src.matchAll(/\b\w+\b/g)) {
    if (SIGNED_NAME_RE.test(m[0])) names.add(m[0]);
  }
  return names;
}

function findUnredactedSignedUrlLogs(file: string, src: string): string[] {
  const names = signedNames(src);
  if (names.size === 0) return [];
  const hits: string[] = [];
  for (const m of src.matchAll(LOG_CALL_RE)) {
    const text = callText(src, m.index! + m[0].length - 1);
    if (text.includes("redactLogText(")) continue;
    const used = [...names].find((n) => new RegExp(`\\b${n}\\b`).test(text));
    if (used) {
      const line = src.slice(0, m.index).split("\n").length;
      hits.push(`${relative(ROOT, file)}:${line} logs \`${used}\``);
    }
  }
  return hits;
}

describe("presigned URLs never reach a log line unredacted", () => {
  it("no raw child_process execFile outside lib/exec-file.ts and the reviewed exceptions", () => {
    const offenders = FILES.map((f) => relative(ROOT, f).split("\\").join("/"))
      .filter((rel) => !RAW_EXECFILE_ALLOWED.has(rel))
      .filter((rel) => usesRawExecFile(readFileSync(join(ROOT, rel), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("every reviewed exception still exists and still uses raw execFile (no stale entries)", () => {
    for (const rel of RAW_EXECFILE_ALLOWED) {
      expect(usesRawExecFile(readFileSync(join(ROOT, rel), "utf8")), rel).toBe(true);
    }
  });

  it("the execFile scan catches every import shape and ignores prose", () => {
    expect(usesRawExecFile('import { promisify } from "util";\nimport * as cp from "child_process";\nconst run = promisify(cp.execFile);')).toBe(true);
    expect(usesRawExecFile('import { execFile } from "node:child_process";\nexecFile("ffprobe", [url], (err) => console.error(err));')).toBe(true);
    expect(usesRawExecFile('const { execFileSync } = require("child_process");\nexecFileSync("ffprobe", [url]);')).toBe(true);
    expect(usesRawExecFile('import { spawn } from "child_process";\n// unlike execFile(...), spawn streams\nspawn("x");')).toBe(false);
    expect(usesRawExecFile('// see execFile( in lib/exec-file.ts\nconst x = 1;')).toBe(false);
  });

  it("no console/logger call mentions a signed-URL variable without redactLogText", () => {
    const hits = FILES.flatMap((f) => findUnredactedSignedUrlLogs(f, readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });

  it("the scan is not vacuous: it flags a planted leak and passes its redacted twin", () => {
    const leak = [
      "const src = await createSignedDownloadUrl(path, 600);",
      "console.error(`[filmstrip] probe failed for ${src}:`, err.message);",
      "logger.warn(`asset failed: ${presignedUrl}`);",
      "const url = await deps.signUrl(video.storagePath);",
      "console.error(`[filmstrip] probe failed for ${url}`);",
    ].join("\n");
    expect(findUnredactedSignedUrlLogs(join(ROOT, "worker/x.ts"), leak)).toEqual([
      "worker/x.ts:2 logs `src`",
      "worker/x.ts:3 logs `presignedUrl`",
      "worker/x.ts:5 logs `url`",
    ]);
    const clean = leak
      .replace("${src}", "${redactLogText(src)}")
      .replace("${presignedUrl}", "${redactLogText(presignedUrl)}")
      .replace("${url}", "${redactLogText(url)}");
    expect(findUnredactedSignedUrlLogs(join(ROOT, "worker/x.ts"), clean)).toEqual([]);
  });
});
