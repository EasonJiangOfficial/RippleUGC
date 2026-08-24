/**
 * REPO-WIDE INVARIANT: every place that decrypts `ConnectedAccount.accessToken`
 * must first ask whether that token is a PLACEHOLDER.
 *
 * ── The bug this exists to prevent ──────────────────────────────────────────
 * POST_FOR_ME and OUTSTAND are aggregators. They hold and refresh the real
 * platform credential; we never see one. Their OAuth callbacks still have to
 * write something into the non-null `accessToken` column, so they write an
 * encrypted marker — the live example is
 * `app/api/webhooks/post-for-me/route.ts`, which writes an encrypted
 * `post_for_me:<id>` placeholder. OUTSTAND's own connect route was deleted in
 * PR #1509, but its rows survive with an `encrypt("outstand:" + id)` marker
 * already in the column, so every decrypt site must still handle them.
 *
 * That marker DECRYPTS FINE. No `try/catch` around `decrypt()` ever fires. The
 * failure surfaces only at the far end, as the platform rejecting the literal
 * string `outstand:<id>` as a Bearer token:
 *
 *   "TikTok API failed: The access token is invalid or not found in the request."
 *
 * `app/api/accounts/[id]/tiktok-creator-info/route.ts` carved POST_FOR_ME out
 * of exactly this path and OUTSTAND was never added, so EVERY Outstand TikTok
 * account showed a permanent error telling the creator to reconnect — advice
 * that cannot work, because reconnecting writes the same placeholder again.
 *
 * ── Why a source scan and not a behaviour test ──────────────────────────────
 * The recurrence mode is a NEW file, or a new aggregator provider, drifting
 * away from the table. A behaviour test only covers the routes someone
 * remembered to write one for; this scans every source file in the repo and
 * fails on the ones nobody thought about.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";
import {
  PLACEHOLDER_TOKEN_PROVIDERS,
  holdsPlaceholderToken,
} from "@/lib/providers/placeholder-token";
import { isProviderName } from "@/lib/providers/types";

const ROOT = process.cwd();
const SCAN_DIRS = ["app", "lib", "worker"];

/**
 * Files that DO decrypt a ConnectedAccount access token without consulting the
 * table, and are safe for a reason that a reader must be able to check.
 *
 * ⚠️ Adding an entry here is a claim that the file is UNREACHABLE for an
 * aggregator account. State the mechanism, not "looks fine".
 */
const REVIEWED_SAFE: Record<string, string> = {
  "lib/providers/meta-direct.ts":
    "Dispatched only via lib/providers/registry.ts#getProvider('META_DIRECT'), " +
    "which switches on the account's own provider column.",
  "lib/providers/tiktok-direct.ts":
    "Dispatched only via registry getProvider('TIKTOK_DIRECT').",
  "lib/providers/youtube-direct.ts":
    "Dispatched only via registry getProvider('YOUTUBE_DIRECT').",
  "lib/platform-posts/thumbnail-heal.ts":
    "Guards with an ALLOWLIST (`post.account.provider === 'META_DIRECT'`) " +
    "before decrypting, so a new provider defaults to not-decrypted.",
  "lib/instagram/profile.ts":
    "syncProfileForAccount's only caller is " +
    "app/api/oauth/instagram/callback/route.ts, which creates the row it " +
    "passes with provider: 'META_DIRECT'.",
};

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next" || entry === "__tests__") {
      continue;
    }
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walk(full));
    } else if (/\.tsx?$/.test(entry) && !/\.(test|spec)\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * `decrypt(...)` applied to a ConnectedAccount access token. Deliberately does
 * NOT match `botAccessToken` (Discord), `slackBotToken`, `driveAccessToken`, or
 * `wiseApiToken` — those live on other models and hold real credentials.
 */
const DECRYPTS_ACCESS_TOKEN =
  /\bdecrypt\(\s*(?:[A-Za-z0-9_$!?.[\]]*[.!]\s*)?accessToken\b/;

/** Either import shape from the shared table counts as consulting it. */
const CONSULTS_TABLE = /placeholder-token"/;

describe("the placeholder-provider table itself", () => {
  it("lists both known aggregators", () => {
    expect([...PLACEHOLDER_TOKEN_PROVIDERS].sort()).toEqual([
      "OUTSTAND",
      "POST_FOR_ME",
    ]);
  });

  it("only lists real providers, so a typo cannot silently disable a guard", () => {
    for (const p of PLACEHOLDER_TOKEN_PROVIDERS) {
      expect(isProviderName(p), `${p} is not a ProviderName`).toBe(true);
    }
  });

  it("matches on every listed provider and on nothing else", () => {
    for (const p of PLACEHOLDER_TOKEN_PROVIDERS) {
      expect(holdsPlaceholderToken(p), p).toBe(true);
    }
    for (const p of ["META_DIRECT", "TIKTOK_DIRECT", "YOUTUBE_DIRECT"]) {
      expect(holdsPlaceholderToken(p), p).toBe(false);
    }
    expect(holdsPlaceholderToken(null)).toBe(false);
    expect(holdsPlaceholderToken("")).toBe(false);
  });
});

describe("every accessToken decrypt consults the table", () => {
  const offenders: string[] = [];
  const staleAllowlist: string[] = [];

  for (const dir of SCAN_DIRS) {
    for (const file of walk(join(ROOT, dir))) {
      const rel = relative(ROOT, file);
      const src = readFileSync(file, "utf8");
      if (!DECRYPTS_ACCESS_TOKEN.test(src)) {
        if (rel in REVIEWED_SAFE) staleAllowlist.push(rel);
        continue;
      }
      if (CONSULTS_TABLE.test(src)) continue;
      if (rel in REVIEWED_SAFE) continue;
      offenders.push(rel);
    }
  }

  it("finds the decrypt sites at all (the scan is not vacuously green)", () => {
    // If this drops to zero the regex has rotted and the whole suite is a no-op.
    const scanned = SCAN_DIRS.flatMap((d) => walk(join(ROOT, d))).filter((f) =>
      DECRYPTS_ACCESS_TOKEN.test(readFileSync(f, "utf8")),
    );
    expect(scanned.length).toBeGreaterThanOrEqual(6);
  });

  it("has no unguarded site", () => {
    expect(
      offenders,
      "These files decrypt ConnectedAccount.accessToken and put it on the wire " +
        "without checking holdsPlaceholderToken(). For an OUTSTAND or " +
        "POST_FOR_ME account that token is a placeholder and the platform will " +
        "reject it forever. Import the guard from " +
        "@/lib/providers/placeholder-token, or add the file to REVIEWED_SAFE " +
        "with the mechanism that makes it unreachable for those providers.",
    ).toEqual([]);
  });

  it("has no stale REVIEWED_SAFE entry", () => {
    expect(
      staleAllowlist,
      "These files no longer decrypt an access token, so their exemption is " +
        "dead. Delete the entry rather than leaving a rule nobody re-checks.",
    ).toEqual([]);
  });
});

describe("the routes that shipped the bug stay fixed", () => {
  const routes = [
    "app/api/accounts/[id]/tiktok-creator-info/route.ts",
    "app/api/dashboard/instagram-insights/route.ts",
    "app/api/posts/[id]/insights/route.ts",
  ];

  it.each(routes)("%s consults the shared table", (rel) => {
    expect(CONSULTS_TABLE.test(readFileSync(join(ROOT, rel), "utf8"))).toBe(
      true,
    );
  });

  it.each(routes)("%s does not hardcode a single aggregator", (rel) => {
    const src = readFileSync(join(ROOT, rel), "utf8");
    // A bare `provider === "POST_FOR_ME"` / `provider: "POST_FOR_ME"` is the
    // exact shape that left OUTSTAND out. Comments may still name it.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(
      /provider\s*(?:===|!==|:)\s*"(?:POST_FOR_ME|OUTSTAND)"/.test(code),
      `${rel} compares provider to one aggregator literal in a WHERE clause or ` +
        `branch condition. Use PLACEHOLDER_TOKEN_PROVIDERS so a third one is ` +
        `covered automatically.`,
    ).toBe(false);
  });
});
