/**
 * Two architectural invariants CLAUDE.md states as "Watch Out" rules but that
 * nothing enforced. Both HOLD today — this pins them so they keep holding.
 *
 *   1. "Worker runs separately on Railway — never import worker code into the
 *      Next.js app."
 *   2. "OAuth tokens are AES-256-GCM encrypted — always use lib/encrypt.ts."
 *
 * ═══ ON INVARIANT 1, AND WHY IT IS AN ALLOWLIST RATHER THAN A BAN ══════════
 * There is exactly ONE app→worker crossing, and it is deliberate, documented
 * and safe: app/api/brand/messaging/discord/send-digest-now/route.ts imports
 * runDailyDiscordDigest so a leader can fire the 08:00 cron sweep on demand.
 * That route's docblock claims the sweep is "import-safe outside the worker:
 * it only touches prisma + the Discord HTTP API (no Redis/BullMQ)". Checked:
 * worker/daily-discord-digest.ts imports only `@/lib/prisma` and
 * `@/lib/community/discord-digest`. The claim is true.
 *
 * The claim is also exactly what can rot. Add a BullMQ or ioredis import to
 * that worker module later and the Next serverless function silently drags a
 * Redis client in — a connection opened at import time, in a request path, on
 * a platform that does not want one. Nothing would fail loudly; the docblock
 * would simply have become false.
 *
 * So this guard does not ban the crossing (that would delete a working
 * feature). It pins the crossing SET, and pins the property the crossing
 * depends on. A NEW crossing fails here and must be justified the same way.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

/** App-side trees. `lib/` counts: it is bundled into the Next app too. */
const APP_ROOTS = ["app", "components", "lib"];
const EXTS = [".ts", ".tsx"];

/** Worker-only runtime deps that must never reach a Next bundle. */
const WORKER_ONLY_DEPS = ["bullmq", "ioredis", "@/worker/queue"];

/**
 * The single sanctioned app→worker crossing. Adding an entry here is a real
 * decision: the imported module must be transitively free of WORKER_ONLY_DEPS.
 */
const ALLOWED_APP_TO_WORKER = [
  "app/api/brand/messaging/discord/send-digest-now/route.ts",
];

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "node_modules" || name === ".next") continue;
      walk(full, out);
    } else if (
      EXTS.some((e) => name.endsWith(e)) &&
      !name.includes(".test.") &&
      !name.includes(".spec.")
    ) {
      out.push(full);
    }
  }
  return out;
}

const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const rel = (f: string) => f.replace(process.cwd() + "/", "");
const APP_FILES = APP_ROOTS.flatMap((r) => walk(join(process.cwd(), r)));

/** Which `@/worker/...` specifiers does a source file import? */
function workerImports(src: string): string[] {
  return [...stripComments(src).matchAll(/from\s+["'](@\/worker\/[^"']+)["']/g)].map(
    (m) => m[1],
  );
}

describe("invariant 1 — the Next app does not pull in worker code", () => {
  it("scanned a plausible number of app files (guards the guard)", () => {
    expect(APP_FILES.length).toBeGreaterThan(300);
  });

  it("only the sanctioned crossings import from worker/", () => {
    const crossings = APP_FILES.filter((f) => workerImports(readFileSync(f, "utf8")).length)
      .map(rel)
      .sort();
    expect(crossings).toEqual([...ALLOWED_APP_TO_WORKER].sort());
  });

  it("each crossed worker module stays free of Redis/BullMQ", () => {
    // The property the sanctioned crossing's own docblock depends on.
    const offenders: string[] = [];
    for (const importer of ALLOWED_APP_TO_WORKER) {
      const specs = workerImports(readFileSync(join(process.cwd(), importer), "utf8"));
      for (const spec of specs) {
        const modPath = join(process.cwd(), spec.replace("@/", "") + ".ts");
        const mod = stripComments(readFileSync(modPath, "utf8"));
        for (const dep of WORKER_ONLY_DEPS) {
          if (mod.includes(`"${dep}"`) || mod.includes(`'${dep}'`)) {
            offenders.push(`${spec} imports ${dep}`);
          }
        }
        // A hop into another worker module would be an unchecked transitive
        // path — refuse it rather than pretend this one-level check covers it.
        const onward = [...mod.matchAll(/from\s+["'](@\/worker\/[^"']+)["']/g)];
        for (const m of onward) offenders.push(`${spec} re-enters worker via ${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("invariant 2 — AES-256-GCM lives only in lib/encrypt.ts", () => {
  it("no other module hand-rolls the cipher", () => {
    const CRYPTO = ["createCipheriv", "createDecipheriv", "aes-256-gcm"];
    const offenders = [...APP_FILES, ...walk(join(process.cwd(), "worker"))]
      .filter((f) => rel(f) !== "lib/encrypt.ts")
      .filter((f) => {
        const code = stripComments(readFileSync(f, "utf8"));
        return CRYPTO.some((c) => code.includes(c));
      })
      .map(rel);

    expect(offenders).toEqual([]);
  });

  it("lib/encrypt.ts is actually the implementation (guards the guard)", () => {
    // If the module stops containing the cipher, the assertion above becomes
    // vacuous — it would pass on a repo with no encryption at all.
    const enc = readFileSync(join(process.cwd(), "lib/encrypt.ts"), "utf8");
    expect(enc).toContain("aes-256-gcm");
  });
});
