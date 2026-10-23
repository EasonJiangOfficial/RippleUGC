/**
 * GUARD — a live ConnectedAccount must never sit on a provider/platform pair
 * the support matrix forbids, and if one ever does, it must READ as broken.
 *
 * The defect this locks down (`98159c32`): production carried a
 * META_DIRECT/FACEBOOK row and a META_DIRECT/TIKTOK row while
 * lib/providers/platform-support.ts declares META_DIRECT: ["INSTAGRAM"]. Every
 * publish and every sync against them threw PROVIDER_PLATFORM_MISMATCH — and
 * because their `tokenExpiresAt` was fine, the card painted HEALTHY and stayed
 * selectable in the composer. Permanently unusable, and SILENT about it, which
 * is the part that actually hurt: nobody was ever told to reconnect.
 *
 * Two halves, because one alone does not stop a recurrence:
 *
 *   1. DETECTION — `isAccountTokenExpired` (the ONE "is this credential dead?"
 *      answer, read by /api/accounts, /api/campaigns and /api/campaigns/[id])
 *      must call EVERY forbidden pair dead, for every provider in the matrix,
 *      not just the two pairs that happened to leak.
 *
 *   2. PREVENTION — no write path may let the SCHEMA DEFAULT decide the
 *      provider. `ConnectedAccount.provider` defaults to META_DIRECT, so a
 *      create that omits it silently stamps a FACEBOOK or TIKTOK row
 *      META_DIRECT. That default is exactly the mechanism named in
 *      platform-support.ts's own header, and it is how an illegal live row
 *      gets born. Every create/upsert therefore has to say `provider:` out
 *      loud.
 *
 * Why this is not a query against the production database: the row set is the
 * OWNER's to change (retiring the three offending rows is a production write,
 * done separately), and a unit suite that reached for prod would be both
 * non-hermetic and red until they ran it. What is testable here is the
 * INVARIANT — that such a row cannot be created, and cannot hide if it exists.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Platform } from "@prisma/client";
import { isAccountTokenExpired } from "@/lib/accounts/token-expired";
import { providerSupportsPlatform } from "@/lib/providers/platform-support";
import { PROVIDER_NAMES } from "@/lib/providers/types";

const PLATFORMS = ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"] as const;

describe("detection — a forbidden pair can never read as healthy", () => {
  it("calls every provider × platform pair the matrix forbids dead", () => {
    const healthyButIllegal: string[] = [];
    for (const provider of PROVIDER_NAMES) {
      for (const platform of PLATFORMS) {
        if (providerSupportsPlatform(provider, platform as Platform)) continue;
        const dead = isAccountTokenExpired({
          provider,
          platform,
          // The freshest credential imaginable. It cannot rescue an illegal
          // pair — only a reconnect to a supporting provider can.
          tokenExpiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 365),
          needsReauthAt: null,
        });
        if (!dead) healthyButIllegal.push(`${provider}/${platform}`);
      }
    }
    expect(healthyButIllegal).toEqual([]);
  });

  it("leaves every SUPPORTED pair healthy — this must not become a blanket kill", () => {
    const wronglyDead: string[] = [];
    for (const provider of PROVIDER_NAMES) {
      for (const platform of PLATFORMS) {
        if (!providerSupportsPlatform(provider, platform as Platform)) continue;
        const dead = isAccountTokenExpired({
          provider,
          platform,
          tokenExpiresAt: null,
          needsReauthAt: null,
        });
        if (dead) wronglyDead.push(`${provider}/${platform}`);
      }
    }
    expect(wronglyDead).toEqual([]);
  });
});

/**
 * Source scan. Deliberately a plain string search rather than a parser: the
 * shape being guarded is one literal key, and a regex that a reader can check
 * by eye beats a dependency.
 */
const SCAN_ROOTS = ["app", "lib", "worker", "e2e"];
const SKIP_DIRS = new Set(["node_modules", ".next", "__tests__", "dist"]);

function sourceFiles(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry))
      out.push(full);
  }
  return out;
}

describe("prevention — no write path may inherit the META_DIRECT schema default", () => {
  it("every connectedAccount create/upsert names its provider explicitly", () => {
    const root = process.cwd();
    const offenders: string[] = [];

    for (const scanRoot of SCAN_ROOTS) {
      for (const file of sourceFiles(join(root, scanRoot))) {
        const src = readFileSync(file, "utf8");
        if (!src.includes("connectedAccount.")) continue;
        const rel = file.slice(root.length + 1);

        // Each create/upsert call, from the call site to the end of the
        // statement. Crude but sufficient: these are all single expressions.
        const calls = src.matchAll(
          /connectedAccount\.(create|upsert|createMany)\b/g,
        );
        for (const m of calls) {
          const start = m.index!;
          // The argument object ends at the matching close; scan a generous
          // window instead of balancing braces — a provider key this far from
          // the call site would be unreadable anyway.
          const body = src.slice(start, start + 2500);
          // `provider: X` or the shorthand `provider,` — pfm-reconcile.ts
          // computes `const provider = assignedProvider(...)` and passes it
          // shorthand, which is the BEST form here, not an omission.
          if (!/\bprovider\s*[:,]/.test(body)) {
            const line = src.slice(0, start).split("\n").length;
            offenders.push(`${rel}:${line} (${m[1]})`);
          }
        }
      }
    }

    // If this fires: add `provider: <the provider that actually serves this
    // platform>` to the call. Do NOT delete the guard — the schema default is
    // META_DIRECT, which serves INSTAGRAM only, so an omitted provider is how
    // a permanently-unusable FACEBOOK or TIKTOK row gets created.
    expect(offenders).toEqual([]);
  });

  it("scans a non-empty set of files, so a broken walk cannot pass vacuously", () => {
    const root = process.cwd();
    const scanned = SCAN_ROOTS.flatMap((r) => sourceFiles(join(root, r)));
    expect(scanned.length).toBeGreaterThan(200);
    expect(
      scanned.filter((f) => readFileSync(f, "utf8").includes("connectedAccount."))
        .length,
    ).toBeGreaterThan(0);
  });
});
