/**
 * The QA egress guard, asserted rule by rule.
 *
 * This file is the reason the guard is trustworthy. `scripts/qa/infra/
 * isolation-proof.mts` proves the guard works in a real subprocess; this
 * proves each individual RULE, including the ones that are hard to trigger
 * for real (a live Stripe key, an unset S3_ENDPOINT, a `ripplev2` database
 * name) — the exact mistakes that would put a hunter on the owner's data.
 *
 * `QA_PREFLIGHT_NO_SIDE_EFFECTS=1` is set before the import so requiring the
 * module here does not assert-and-exit the vitest worker.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

process.env.QA_PREFLIGHT_NO_SIDE_EFFECTS = "1";
const require_ = createRequire(import.meta.url);
const guard = require_("../qa-preflight.cjs") as typeof import("../qa-preflight.cjs");

const { classify, environmentViolations, isLoopbackHost, stubServiceFor, rewrittenUrl } = guard;

/** A complete, valid sealed environment — every test mutates one key of it. */
const SEALED = Object.freeze({
  DATABASE_URL: "postgresql://ripple_qa:pw@localhost:5433/ripplev2_qa",
  DIRECT_URL: "postgresql://ripple_qa:pw@localhost:5433/ripplev2_qa",
  REDIS_URL: "redis://localhost:63801",
  NEXTAUTH_URL: "http://localhost:3100",
  NEXT_PUBLIC_APP_URL: "http://localhost:3100",
  S3_ENDPOINT: "http://localhost:9000",
  S3_BUCKET_NAME: "ripple-qa",
  STRIPE_SECRET_KEY: "sk_test_qa_deadbeef",
  HANDOFF_SHEET_ID: "qa-sheet",
  HANDOFF_SHEET_TAB: "Untitled",
  HANDOFF_SHEET_REFRESH_TOKEN: "qa-token",
  POST_FOR_ME_API_BASE: "http://localhost:4100/pfm",
  ALLOW_REAL_PUBLISH: "true",
  WORKER_ROLES: "publish",
});

const withEnv = (patch: Record<string, string | undefined>) => {
  const env: Record<string, string | undefined> = { ...SEALED, ...patch };
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete env[k];
  return environmentViolations(env);
};

describe("the sealed-environment assertions", () => {
  it("passes the real QA environment with no violations", () => {
    expect(environmentViolations({ ...SEALED })).toEqual([]);
  });

  // ═══ The database: the trap that has already bitten once ════════════════
  it("REFUSES the owner's database by NAME, even though it is loopback", () => {
    // lib/local-db-guard.ts and e2e/assert-local-database.ts only check the
    // HOST. `ripplev2` on localhost:5433 passes both of them and is the
    // database the owner is recording against right now.
    const v = withEnv({ DATABASE_URL: "postgresql://postgres:pw@localhost:5433/ripplev2" });
    expect(v.join("\n")).toMatch(/database is "ripplev2"/);
  });

  it("refuses an unset DATABASE_URL rather than letting it resolve upward", () => {
    expect(withEnv({ DATABASE_URL: undefined }).join("\n")).toMatch(/DATABASE_URL is unset/);
  });

  it("refuses a remote host even when the name contains _qa", () => {
    const v = withEnv({
      DATABASE_URL: "postgresql://u:p@db.abcdef.supabase.co:5432/ripplev2_qa",
      DIRECT_URL: undefined,
    });
    expect(v.join("\n")).toMatch(/host is db\.abcdef\.supabase\.co, not loopback/);
  });

  it("refuses an unparseable DATABASE_URL — 'I could not tell' is a violation", () => {
    expect(withEnv({ DATABASE_URL: "not a url", DIRECT_URL: undefined }).join("\n")).toMatch(/unparseable/);
  });

  it("refuses a DIRECT_URL that points somewhere else", () => {
    const v = withEnv({ DIRECT_URL: "postgresql://postgres:pw@localhost:5433/ripplev2" });
    expect(v.join("\n")).toMatch(/DIRECT_URL does not point at the same loopback _qa database/);
  });

  it("accepts every lane database, which is how per-lane isolation works", () => {
    for (const name of ["ripplev2_qa", "ripplev2_qa_deploy", "ripplev2_qa_boosted", "ripplev2_qa_editing"]) {
      expect(withEnv({
        DATABASE_URL: `postgresql://ripple_qa:pw@127.0.0.1:5433/${name}`,
        DIRECT_URL: `postgresql://ripple_qa:pw@127.0.0.1:5433/${name}`,
      })).toEqual([]);
    }
  });

  // ═══ Redis ═══════════════════════════════════════════════════════════════
  it("refuses the shared production Redis, and any port that is not 63801", () => {
    expect(withEnv({ REDIS_URL: "redis://default:pw@junction.example.rlwy.net:19324" }).join("\n"))
      .toMatch(/port is 19324, not 63801/);
    expect(withEnv({ REDIS_URL: "redis://localhost:6379" }).join("\n")).toMatch(/port is 6379, not 63801/);
  });

  // ═══ Origin, storage, Stripe, Sheets, PFM, publish, roles ════════════════
  it("refuses the owner's recording origin on 3000", () => {
    expect(withEnv({ NEXTAUTH_URL: "http://localhost:3000" }).join("\n")).toMatch(/NEXTAUTH_URL is http:\/\/localhost:3000/);
    expect(withEnv({ NEXT_PUBLIC_APP_URL: undefined }).join("\n")).toMatch(/NEXT_PUBLIC_APP_URL is \(unset\)/);
  });

  it("refuses an unset S3_ENDPOINT — unset means real AWS, silently", () => {
    expect(withEnv({ S3_ENDPOINT: undefined }).join("\n")).toMatch(/S3_ENDPOINT is unset/);
    expect(withEnv({ S3_ENDPOINT: "   " }).join("\n")).toMatch(/S3_ENDPOINT is unset/);
  });

  it("refuses the production bucket", () => {
    expect(withEnv({ S3_BUCKET_NAME: "ripple-videos" }).join("\n")).toMatch(/not ripple-qa/);
  });

  it("refuses a live-looking Stripe key, and a plain test key", () => {
    expect(withEnv({ STRIPE_SECRET_KEY: "sk_live_abc123" }).join("\n")).toMatch(/sk_test_qa/);
    expect(withEnv({ STRIPE_SECRET_KEY: "sk_test_abc123" }).join("\n")).toMatch(/sk_test_qa/);
  });

  it("refuses missing Sheets vars — that is what makes a boosted post auto-publish", () => {
    const v = withEnv({ HANDOFF_SHEET_ID: undefined, HANDOFF_SHEET_REFRESH_TOKEN: undefined });
    expect(v.join("\n")).toMatch(/HANDOFF_SHEET_ID is \(unset\)/);
    expect(v.join("\n")).toMatch(/HANDOFF_SHEET_REFRESH_TOKEN is \(unset\)/);
    // And the tab default is deliberately wrong upstream, so "Scheduled" is refused.
    expect(withEnv({ HANDOFF_SHEET_TAB: "Scheduled" }).join("\n")).toMatch(/HANDOFF_SHEET_TAB is Scheduled/);
  });

  it("refuses the real Post-for-Me base, and refuses it being unset", () => {
    expect(withEnv({ POST_FOR_ME_API_BASE: "https://api.postforme.dev" }).join("\n")).toMatch(/not the loopback stub/);
    expect(withEnv({ POST_FOR_ME_API_BASE: undefined }).join("\n")).toMatch(/defaults to https:\/\/api\.postforme\.dev/);
  });

  it("requires ALLOW_REAL_PUBLISH=true and an explicit WORKER_ROLES", () => {
    expect(withEnv({ ALLOW_REAL_PUBLISH: undefined }).join("\n")).toMatch(/ALLOW_REAL_PUBLISH/);
    expect(withEnv({ WORKER_ROLES: undefined }).join("\n")).toMatch(/WORKER_ROLES is unset/);
    expect(withEnv({ WORKER_ROLES: "  " }).join("\n")).toMatch(/WORKER_ROLES is unset/);
  });
});

describe("loopback detection", () => {
  it("accepts the forms a connection string actually takes", () => {
    for (const h of ["localhost", "127.0.0.1", "127.1.2.3", "::1", "[::1]", "0.0.0.0", "host.docker.internal"]) {
      expect({ h, ok: isLoopbackHost(h) }).toEqual({ h, ok: true });
    }
  });
  it("rejects lookalikes", () => {
    for (const h of ["localhost.evil.com", "127.0.0.1.evil.com", "1.2.3.4", "", undefined as unknown as string]) {
      expect({ h, ok: isLoopbackHost(h) }).toEqual({ h, ok: false });
    }
  });
});

describe("the third-party host map", () => {
  it.each([
    ["sheets.googleapis.com", "sheets"],
    ["oauth2.googleapis.com", "google-oauth"],
    ["www.googleapis.com", "googleapis"],
    ["api.postforme.dev", "pfm"],
    ["discord.com", "discord"],
    ["discordapp.com", "discord"],
    ["cdn.discordapp.com", "discord"],
    ["api.resend.com", "resend"],
    ["api.stripe.com", "stripe"],
    ["instagram-looter2.p.rapidapi.com", "rapidapi"],
    ["tiktok-api23.p.rapidapi.com", "rapidapi"],
    ["abcdefgh.supabase.co", "supabase"],
    ["email.us-east-1.amazonaws.com", "ses"],
    ["email-smtp.eu-west-2.amazonaws.com", "ses"],
    ["api.openai.com", "openai"],
    ["api.groq.com", "groq"],
    ["api.deepgram.com", "deepgram"],
  ])("routes %s to the %s stub", (host, service) => {
    expect(stubServiceFor(host)).toBe(service);
  });

  it("does NOT claim hosts it has no stub for", () => {
    for (const h of ["graph.instagram.com", "open.tiktokapis.com", "api.wise.com", "ripple-videos.s3.us-east-1.amazonaws.com"]) {
      expect({ h, service: stubServiceFor(h) }).toEqual({ h, service: null });
    }
  });
});

describe("classify()", () => {
  it("lets loopback through untouched", () => {
    expect(classify("http://localhost:9000/ripple-qa/x.mp4")).toEqual({ kind: "allow" });
    expect(classify("http://127.0.0.1:4100/pfm/v1/posts")).toEqual({ kind: "allow" });
  });

  it("rewrites a known host to the stub, preserving path and query", () => {
    const d = classify("https://sheets.googleapis.com/v4/spreadsheets/abc/values/Untitled!A1?valueInputOption=RAW");
    expect(d).toEqual({
      kind: "rewrite",
      service: "sheets",
      url: "http://localhost:4100/sheets/v4/spreadsheets/abc/values/Untitled!A1?valueInputOption=RAW",
    });
  });

  it("honours a QA_STUB_BASE with its own path prefix", () => {
    expect(rewrittenUrl(new URL("https://discord.com/api/v10/channels/1/messages"), "discord", "http://127.0.0.1:4999/stub/"))
      .toBe("http://127.0.0.1:4999/stub/discord/api/v10/channels/1/messages");
  });

  it("denies every other host, naming it", () => {
    expect(classify("https://graph.instagram.com/me")).toEqual({ kind: "deny", host: "graph.instagram.com" });
    expect(classify("https://open.tiktokapis.com/v2/post/publish/")).toEqual({ kind: "deny", host: "open.tiktokapis.com" });
    expect(classify("https://ripple-videos.s3.us-east-1.amazonaws.com/v.mp4"))
      .toEqual({ kind: "deny", host: "ripple-videos.s3.us-east-1.amazonaws.com" });
  });

  it("denies what it cannot parse", () => {
    expect(classify("://nonsense").kind).toBe("deny");
  });

  it("leaves data:/blob: URLs alone", () => {
    expect(classify("data:text/plain,hi")).toEqual({ kind: "allow" });
  });
});
