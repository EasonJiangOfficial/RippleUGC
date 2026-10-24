/**
 * Source guard: presigned URLs must not reach a log line unredacted.
 *
 * 2026-10-23: a failed ffprobe on a presigned S3 URL was logged whole, which
 * printed the AWS access key id and a live signature into Railway logs. The
 * fix redacts at the boundary (lib/log-redact.ts, lib/exec-file.ts). This
 * guard keeps new code on that boundary:
 *
 *   1. No `promisify(execFile)` under lib/ or worker/ outside lib/exec-file.ts
 *      — its rejection is `Command failed: <every arg>`, URL included. Use
 *      `execFileAsync` from "@/lib/exec-file".
 *   2. No console.* / logger.* call under lib/ or worker/ that mentions a
 *      signed-URL variable — a name like `signedUrl` / `presignedUrl`, or any
 *      name bound from `createSignedDownloadUrl(...)` in that file — unless the
 *      call passes it through `redactLogText(...)`.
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

const FILES = ["lib", "worker"].flatMap((d) => sourceFiles(join(ROOT, d)));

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
const LOG_CALL_RE = /\b(?:console\.(?:log|info|warn|error|debug)|logger\.(?:info|warn|error|stdout|stderr|phase))\s*\(/g;

function signedNames(src: string): Set<string> {
  const names = new Set<string>();
  for (const m of src.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*(?:await\s+)?createSignedDownloadUrl\s*\(/g)) {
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
  it("no promisify(execFile) outside lib/exec-file.ts", () => {
    const offenders = FILES.filter((f) => relative(ROOT, f) !== join("lib", "exec-file.ts"))
      .filter((f) => /promisify\s*\(\s*execFile\s*\)/.test(readFileSync(f, "utf8")))
      .map((f) => relative(ROOT, f));
    expect(offenders).toEqual([]);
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
    ].join("\n");
    expect(findUnredactedSignedUrlLogs(join(ROOT, "worker/x.ts"), leak)).toEqual([
      "worker/x.ts:2 logs `src`",
      "worker/x.ts:3 logs `presignedUrl`",
    ]);
    const clean = leak
      .replace("${src}", "${redactLogText(src)}")
      .replace("${presignedUrl}", "${redactLogText(presignedUrl)}");
    expect(findUnredactedSignedUrlLogs(join(ROOT, "worker/x.ts"), clean)).toEqual([]);
  });
});
