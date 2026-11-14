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
import { parseWorkerRoles, ALL_ROLES } from "@/lib/worker/roles";

process.env.QA_PREFLIGHT_NO_SIDE_EFFECTS = "1";
const require_ = createRequire(import.meta.url);
const guard = require_("../qa-preflight.cjs") as typeof import("../qa-preflight.cjs");

const { classify, environmentViolations, isLoopbackHost, stubServiceFor, rewrittenUrl } = guard;

/** A complete, valid sealed environment — every test mutates one key of it. */
const SEALED = Object.freeze({
  DATABASE_URL: "postgresql://ripple_qa:pw@localhost:5434/ripplev2_qa",
  DIRECT_URL: "postgresql://ripple_qa:pw@localhost:5434/ripplev2_qa",
  REDIS_URL: "redis://localhost:63801",
  // ROUND 7: one Redis SERVER per lane (BullMQ's `bull-dev` prefix is not a
  // knob and a logical db does not separate it), so the port the guard
  // asserts against is derived per lane by env.sh, not the literal 63801.
  QA_REDIS_PORT: "63801",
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

  // ═══ ROUND 6: QA left the owner's Postgres container ════════════════════
  // The name rule above only ever caught `ripplev2`. Every OTHER database on
  // his server passed it, and until this round one of them was a hunter's own
  // lane — which is why a reviewer could still class `docker exec ripple-v2-db`
  // as mistake-reachable. QA has its own server now (ripple-qa-db, 5434), and
  // the owner's port is simply a denied address.
  it("REFUSES the owner's Postgres SERVER on 5433, whatever the database is called", () => {
    const v = withEnv({
      DATABASE_URL: "postgresql://ripple_qa:pw@localhost:5433/ripplev2_qa",
      DIRECT_URL: "postgresql://ripple_qa:pw@localhost:5433/ripplev2_qa",
    });
    expect(v.join("\n")).toMatch(/is on port 5433 — that is the owner's Postgres container \(ripple-v2-db\)/);
  });

  it("REFUSES a DIRECT_URL on 5433 even when DATABASE_URL is correct", () => {
    const v = withEnv({ DIRECT_URL: "postgresql://ripple_qa:pw@localhost:5433/ripplev2_qa_x" });
    expect(v.join("\n")).toMatch(/DIRECT_URL is on port 5433/);
  });

  it("REFUSES any other Postgres port — a stray server is not the QA one", () => {
    const v = withEnv({
      DATABASE_URL: "postgresql://ripple_qa:pw@localhost:5459/ripplev2_qa",
      DIRECT_URL: "postgresql://ripple_qa:pw@localhost:5459/ripplev2_qa",
    });
    expect(v.join("\n")).toMatch(/port is 5459, not the QA Postgres server's 5434/);
  });

  it("QA_DB_PORT is a knob, and 5433 is refused whatever it says", () => {
    const { qaDbPort, postgresPortViolations, OWNER_DB_PORT } = guard;
    expect(qaDbPort({})).toBe("5434");
    expect(qaDbPort({ QA_DB_PORT: "5444" })).toBe("5444");
    expect(postgresPortViolations(new URL("postgresql://u@localhost:5444/x"), "DATABASE_URL", { QA_DB_PORT: "5444" })).toEqual([]);
    expect(
      postgresPortViolations(new URL(`postgresql://u@localhost:${OWNER_DB_PORT}/x`), "DATABASE_URL", { QA_DB_PORT: OWNER_DB_PORT }),
    ).toHaveLength(1);
  });

  // ═══ The lane's stub base, asserted the way the origin is ═══════════════
  it("REFUSES a QA_STUB_BASE that is not loopback — every rewritten vendor call rides it", () => {
    expect(withEnv({ QA_STUB_BASE: "http://stub.example.com:4100" }).join("\n"))
      .toMatch(/QA_STUB_BASE host is stub\.example\.com, not loopback/);
    expect(withEnv({ QA_STUB_BASE: "not a url" }).join("\n")).toMatch(/QA_STUB_BASE is not a url — unparseable/);
  });

  it("accepts a PER-LANE stub port, which is how two lanes stop sharing knobs", () => {
    expect(withEnv({ QA_STUB_BASE: "http://localhost:4101" })).toEqual([]);
    expect(guard.stubBase({ QA_STUB_BASE: "http://localhost:4102/" })).toBe("http://localhost:4102");
    expect(guard.rewrittenUrl(new URL("https://api.resend.com/emails"), "resend", "http://localhost:4102"))
      .toBe("http://localhost:4102/resend/emails");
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
        DATABASE_URL: `postgresql://ripple_qa:pw@127.0.0.1:5434/${name}`,
        DIRECT_URL: `postgresql://ripple_qa:pw@127.0.0.1:5434/${name}`,
      })).toEqual([]);
    }
  });

  // ═══ Redis ═══════════════════════════════════════════════════════════════
  it("refuses the shared production Redis, and any port that is not THIS lane's", () => {
    expect(withEnv({ REDIS_URL: "redis://default:pw@junction.example.rlwy.net:19324" }).join("\n"))
      .toMatch(/port is 19324, not 63801/);
    expect(withEnv({ REDIS_URL: "redis://default:pw@junction.example.rlwy.net:19324" }).join("\n"))
      .toMatch(/host is junction\.example\.rlwy\.net, not loopback/);
    expect(withEnv({ REDIS_URL: "redis://localhost:6379" }).join("\n")).toMatch(/port is 6379, not 63801/);
  });

  it("follows the LANE's Redis port, so one lane cannot sit on another's queue", () => {
    // ROUND 7. Lane ra is on 63806; the base lane's 63801 is now a foreign
    // server to it, and sharing one would share the `bull-dev` keyspace —
    // either worker claiming either lane's job.
    expect(withEnv({ QA_REDIS_PORT: "63806", REDIS_URL: "redis://127.0.0.1:63806" })).toEqual([]);
    expect(withEnv({ QA_REDIS_PORT: "63806", REDIS_URL: "redis://127.0.0.1:63801" }).join("\n"))
      .toMatch(/port is 63801, not 63806 — that is not THIS lane's QA Redis/);
  });

  it("FAILS CLOSED when QA_REDIS_PORT is unset — it never falls back to a default", () => {
    // Unset means the environment was not assembled by env.sh. Guessing a port
    // here is how a lane ends up calling ANOTHER lane's Redis "the QA Redis".
    const v = withEnv({ QA_REDIS_PORT: undefined }).join("\n");
    expect(v).toMatch(/QA_REDIS_PORT is unset/);
    // …and the loopback rail still fires independently of the missing knob.
    expect(withEnv({ QA_REDIS_PORT: undefined, REDIS_URL: "redis://default:pw@junction.example.rlwy.net:19324" }).join("\n"))
      .toMatch(/host is junction\.example\.rlwy\.net, not loopback/);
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
    expect(withEnv({ WORKER_ROLES: "  " }).join("\n")).toMatch(/WORKER_ROLES/);
  });

  // ⛳ WIDENED (2026-09-06). Rule 9 asked `.trim() === ""`, which is strictly
  // weaker than what it guards: `parseWorkerRoles` drops empty tokens, so
  // `",,,"` and `" , "` are non-empty strings that resolve to ALL roles. They
  // sailed past the guard and booted the whole fleet — escrow disburse every
  // five minutes, metered RapidAPI ingest, the real email crons — while the
  // banner printed `roles=,,,` and read as deliberate.
  it("refuses every value the parser resolves to ALL roles, not just blank ones", () => {
    for (const raw of [",,,", " , ", ",  ,", ",", " ,, "]) {
      expect(
        withEnv({ WORKER_ROLES: raw }).join("\n"),
        `WORKER_ROLES=${JSON.stringify(raw)} resolves to ALL roles and must be refused`,
      ).toMatch(/WORKER_ROLES/);
    }
  });

  it("still admits a real, explicitly scoped lane", () => {
    for (const raw of ["publish", "publish,housekeeping", " Publish ,HOUSEKEEPING ", "publish,,warmup"]) {
      expect(
        withEnv({ WORKER_ROLES: raw }).join("\n"),
        `WORKER_ROLES=${JSON.stringify(raw)} names real roles and must be admitted`,
      ).not.toMatch(/WORKER_ROLES/);
    }
  });
});

/**
 * The guard's role check and the real parser must answer identically.
 *
 * `resolvesToAllRoles` cannot import `parseWorkerRoles`: this guard is a
 * `--require` preload that runs before any TypeScript loader, and pulling a
 * transpiler in ahead of the egress rails would execute repo code through
 * esbuild before a single rail is installed. So the binding is this test —
 * both implementations, one table. It is the stronger guarantee anyway: an
 * import still drifts if the parser's contract changes shape, and this does
 * not.
 */
describe("rule 9 agrees with parseWorkerRoles, value for value", () => {
  const CASES: (string | undefined)[] = [
    undefined,
    "",
    "   ",
    ",,,",
    " , ",
    ",",
    ",  ,",
    " ,, ",
    "publish",
    "publish,housekeeping",
    " Publish ,HOUSEKEEPING ",
    "publish,,warmup",
    "publish,publish",
    "housekeeping",
    "scrape,enrich",
    "publish,warmup,scrape,enrich,housekeeping",
    " Housekeeping,enrich , SCRAPE,warmup,publish,publish ",
    "publish,warmup,scrape,enrich",
  ];

  it("says ALL exactly when the parser returns every role", () => {
    const disagreements: string[] = [];
    for (const raw of CASES) {
      const parsed = parseWorkerRoles(raw);
      const parserSaysAll = parsed.size === ALL_ROLES.size;
      const guardSaysAll = guard.resolvesToAllRoles(raw);
      if (parserSaysAll !== guardSaysAll) {
        disagreements.push(
          `${JSON.stringify(raw)}: parser=${parserSaysAll} guard=${guardSaysAll}`,
        );
      }
    }
    expect(disagreements).toEqual([]);
  });

  it("refuses the explicit full role list, in any order, case, spacing or duplication", () => {
    // ALL_ROLES itself, so a role added to lib/worker/roles.ts and not to the
    // guard's copy fails here.
    expect(guard.resolvesToAllRoles([...ALL_ROLES].join(","))).toBe(true);
    expect(guard.resolvesToAllRoles([...ALL_ROLES].reverse().join(" , "))).toBe(true);
    expect(guard.resolvesToAllRoles([...ALL_ROLES, "publish"].map((r) => r.toUpperCase()).join(","))).toBe(true);
    expect(guard.resolvesToAllRoles([...ALL_ROLES].slice(1).join(","))).toBe(false);
    expect(withEnv({ WORKER_ROLES: "publish,warmup,scrape,enrich,housekeeping" }).join("\n")).toMatch(/WORKER_ROLES/);
  });

  it("the parser really does resolve the comma-only forms to ALL — the premise", () => {
    // If this ever stops being true the finding is moot, and the guard above
    // would be refusing lanes for no reason. Pin the premise, not just the fix.
    for (const raw of [",,,", " , ", ","]) {
      expect(parseWorkerRoles(raw).size).toBe(ALL_ROLES.size);
    }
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
    ["api.wise.com", "wise"],
    ["api.sandbox.transferwise.tech", "wise"],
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
    for (const h of ["graph.instagram.com", "open.tiktokapis.com", "api.wise.com.evil.example", "not-api.wise.com", "sandbox.transferwise.tech", "ripple-videos.s3.us-east-1.amazonaws.com"]) {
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
    const previous = process.env.QA_STUB_BASE;
    try {
      process.env.QA_STUB_BASE = "http://localhost:4100";
      const d = classify("https://sheets.googleapis.com/v4/spreadsheets/abc/values/Untitled!A1?valueInputOption=RAW");
      expect(d).toEqual({
        kind: "rewrite",
        service: "sheets",
        url: "http://localhost:4100/sheets/v4/spreadsheets/abc/values/Untitled!A1?valueInputOption=RAW",
      });
    } finally {
      if (previous === undefined) delete process.env.QA_STUB_BASE;
      else process.env.QA_STUB_BASE = previous;
    }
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

// ════════════════════════════════════════════════════════════════════════════
// The Gate-0 closures. Every case below is one escape route the independent
// review PROVED live, so each is asserted the way it was broken.
//
// The egress cases run in a REAL subprocess with the real preload. Installing
// the socket and child_process patches inside the vitest worker would leak into
// every other file that worker later runs.
// ════════════════════════════════════════════════════════════════════════════

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const GUARD = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "qa-preflight.cjs");

/** Run `code` in a node child with the guard preloaded and a sealed env. */
function inSealedChild(code: string, extraEnv: Record<string, string> = {}, timeoutMs = 30_000) {
  const r = spawnSync(process.execPath, ["--require", GUARD, "-e", code], {
    encoding: "utf8",
    timeout: timeoutMs,
    env: { ...SEALED, NODE_ENV: "test", PATH: process.env.PATH ?? "", QA_PREFLIGHT_QUIET: "1", ...extraEnv },
  });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}

describe("the socket floor — the deny is below fetch, not inside it", () => {
  it("REFUSES net.connect to a real host, naming it", () => {
    const out = inSealedChild(
      `try { require("node:net").connect({host:"example.com",port:443}).on("connect",function(){console.log("CONNECTED");this.destroy()}) } catch (e) { console.log("BLOCKED", e.message) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight: egress to example\.com is not allowed/);
    expect(out).not.toMatch(/CONNECTED/);
  });

  it("REFUSES the positional net.connect(port, host) shape too", () => {
    // node's own net.createConnection hands the prototype a single normalised
    // ARRAY, which is exactly how the first version of this patch was walked
    // past while tls.connect was correctly denied.
    const out = inSealedChild(
      `try { require("node:net").connect(443,"example.com").on("connect",function(){console.log("CONNECTED");this.destroy()}) } catch (e) { console.log("BLOCKED", e.message) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight: egress to example\.com/);
  });

  it("REFUSES tls.connect speaking HTTP by hand", () => {
    const out = inSealedChild(
      `try { const s=require("node:tls").connect({host:"example.com",port:443,servername:"example.com"},()=>s.write("GET / HTTP/1.1\\r\\n\\r\\n")); s.on("data",d=>console.log(String(d).split("\\r")[0])) } catch (e) { console.log("BLOCKED", e.message) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight: egress to example\.com/);
    expect(out).not.toMatch(/HTTP\/1\.1 200/);
  });

  it("still lets a loopback socket through (pg and ioredis speak raw TCP)", () => {
    // Port 1 on loopback refuses the connection — an ECONNREFUSED proves the
    // guard let the connect ATTEMPT happen, which is the whole point.
    const out = inSealedChild(
      `const s=require("node:net").connect(1,"127.0.0.1"); s.on("error",e=>console.log("REACHED SOCKET LAYER:", e.code)); s.on("connect",()=>{console.log("CONNECTED");s.destroy()})`,
    );
    expect(out).toMatch(/REACHED SOCKET LAYER: ECONNREFUSED/);
    expect(out).not.toMatch(/qa-preflight/);
  });
});

describe("the redirect hole — a 3xx out of an allowed origin", () => {
  /**
   * The redirector runs INSIDE the sealed child, not in this worker.
   * `spawnSync` blocks the worker's event loop, so a server hosted here can
   * never answer the child — the first version of this test deadlocked and
   * spent undici's 300s headers timeout twice.
   */
  const withRedirector = (target: string, onResult: string) => `
    const http = require("node:http");
    const s = http.createServer((req, res) => {
      const to = new URL(req.url, "http://127.0.0.1").searchParams.get("to");
      if (!to) { res.writeHead(200, {"content-type":"text/plain"}); return res.end("final loopback body"); }
      res.writeHead(302, { Location: to });
      res.end();
    });
    s.listen(0, "127.0.0.1", () => {
      const base = "http://127.0.0.1:" + s.address().port;
      fetch(base + "/?to=" + encodeURIComponent(${target}))
        .then(${onResult})
        .catch(e => console.log("BLOCKED", (e.cause && e.cause.message) || e.message))
        .finally(() => { s.closeAllConnections(); s.close(); });
    });
  `;

  it("REFUSES a loopback 302 that lands on the real internet", () => {
    // undici follows redirects INTERNALLY, without re-entering the patched
    // fetch. Before the socket floor this returned 200 and the real page body.
    const out = inSealedChild(
      withRedirector('"https://example.com/"', 'async r => console.log("FOLLOWED", r.status, r.url)'),
    );
    expect(out).toMatch(/BLOCKED qa-preflight: egress to example\.com is not allowed/);
    expect(out).not.toMatch(/FOLLOWED/);
  });

  it("REFUSES a loopback 302 onto a vendor host — that 401 came from Stripe", () => {
    const out = inSealedChild(
      withRedirector('"https://api.stripe.com/v1/charges"', 'async r => console.log("FOLLOWED", r.status, r.url)'),
    );
    expect(out).toMatch(/BLOCKED qa-preflight: egress to api\.stripe\.com is not allowed/);
    expect(out).not.toMatch(/FOLLOWED/);
  });

  it("still FOLLOWS a loopback 302 to another loopback URL (MinIO does this)", () => {
    const out = inSealedChild(
      withRedirector('base + "/final"', 'async r => console.log("FOLLOWED", r.status, await r.text())'),
    );
    expect(out).toMatch(/FOLLOWED 200 final loopback body/);
  });
});

describe("the child-process allow-list", () => {
  it("REFUSES curl, naming the binary", () => {
    const out = inSealedChild(
      `try { require("node:child_process").spawnSync("curl",["-s","https://example.com/"]) } catch (e) { console.log("BLOCKED", e.message) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight: child process "curl" is not allowed/);
  });

  it("REFUSES yt-dlp — the binary that reached YouTube from a guarded process", () => {
    const out = inSealedChild(
      `try { require("node:child_process").execFileSync("yt-dlp",["--get-url","https://www.youtube.com/watch?v=x"]) } catch (e) { console.log("BLOCKED", e.message) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight: child process "yt-dlp" is not allowed/);
  });

  it("REFUSES a shell that would reach a refused binary", () => {
    const out = inSealedChild(
      `try { require("node:child_process").spawnSync("sh",["-c","curl -s https://example.com/"]) } catch (e) { console.log("BLOCKED", e.message) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight: child process "curl" is not allowed/);
  });

  it("REFUSES a chained shell command even when the first word is allowed", () => {
    const out = inSealedChild(
      `try { require("node:child_process").spawnSync("sh",["-c","git --version; curl -s https://example.com/"]) } catch (e) { console.log("BLOCKED", e.message) }`,
    );
    expect(out).toMatch(/chains a second command/);
  });

  it("ALLOWS a local tool the repo actually spawns", () => {
    const out = inSealedChild(
      `console.log("git ->", require("node:child_process").execFileSync("git",["--version"],{encoding:"utf8"}).trim())`,
    );
    expect(out).toMatch(/git -> git version/);
  });

  it("a node CHILD inherits the guard even with a hand-built env", () => {
    const out = inSealedChild(
      `const env={PATH:process.env.PATH,DATABASE_URL:process.env.DATABASE_URL,DIRECT_URL:process.env.DIRECT_URL,REDIS_URL:process.env.REDIS_URL,QA_REDIS_PORT:process.env.QA_REDIS_PORT,NEXTAUTH_URL:process.env.NEXTAUTH_URL,NEXT_PUBLIC_APP_URL:process.env.NEXT_PUBLIC_APP_URL,S3_ENDPOINT:process.env.S3_ENDPOINT,S3_BUCKET_NAME:process.env.S3_BUCKET_NAME,STRIPE_SECRET_KEY:process.env.STRIPE_SECRET_KEY,HANDOFF_SHEET_ID:process.env.HANDOFF_SHEET_ID,HANDOFF_SHEET_TAB:process.env.HANDOFF_SHEET_TAB,HANDOFF_SHEET_REFRESH_TOKEN:process.env.HANDOFF_SHEET_REFRESH_TOKEN,POST_FOR_ME_API_BASE:process.env.POST_FOR_ME_API_BASE,ALLOW_REAL_PUBLISH:"true",WORKER_ROLES:"publish",QA_PREFLIGHT_QUIET:"1"};` +
      `console.log(require("node:child_process").spawnSync(process.execPath,["-e",'fetch("https://example.com/").then(r=>console.log("REACHED",r.status)).catch(e=>console.log("BLOCKED",(e.cause&&e.cause.message)||e.message))'],{encoding:"utf8",env}).stdout)`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight: egress to example\.com is not allowed/);
    expect(out).not.toMatch(/REACHED/);
  });

  it("a lane can widen the list with QA_CHILD_ALLOW", () => {
    const out = inSealedChild(
      `console.log("uname ->", require("node:child_process").execFileSync("uname",["-s"],{encoding:"utf8"}).trim())`,
      { QA_CHILD_ALLOW: "uname" },
    );
    expect(out).toMatch(/uname -> /);
  });
});

describe("the pure halves of the child rules", () => {
  const { shellHead, binaryName, isNodeChild, childAllowList, envWithGuard, socketTargetHost } = guard;

  it("reads the real binary out of a quoted shell command", () => {
    // npm runs everything through `sh -c`, and its command string carries a
    // `;` INSIDE quotes. Refusing that refused every npx in the environment.
    expect(shellHead(`'tsx' -e 'const x=1; console.log(x)'`)).toBe("tsx");
    expect(shellHead("FOO=1 git --version")).toBe("git");
    expect(() => shellHead("git --version; curl x")).toThrow(/chains a second command/);
    expect(() => shellHead("git --version && curl x")).toThrow(/chains a second command/);
    expect(() => shellHead("echo $(curl x)")).toThrow(/chains a second command/);
  });

  it("knows which binaries are node and therefore inherit the guard", () => {
    expect(binaryName("/opt/homebrew/bin/yt-dlp")).toBe("yt-dlp");
    expect(isNodeChild(process.execPath)).toBe(true);
    expect(isNodeChild("npx")).toBe(true);
    expect(isNodeChild("/usr/bin/curl")).toBe(false);
  });

  it("QA_CHILD_ALLOW widens the list and nothing else does", () => {
    expect(childAllowList({ QA_CHILD_ALLOW: "ffprobe" }).has("ffprobe")).toBe(true);
    expect(childAllowList({}).has("ffprobe")).toBe(false);
  });

  it("injects the guard into a child env with the quotes intact", () => {
    const env = envWithGuard({ PATH: "/bin" });
    expect(env.NODE_OPTIONS).toMatch(/--require "/);
    expect(env.NODE_OPTIONS).toContain("qa-preflight.cjs");
    // Idempotent: a child of a child must not accumulate --require lines.
    expect(envWithGuard(env).NODE_OPTIONS).toBe(env.NODE_OPTIONS);
  });

  it("reads the destination host out of every connect() shape", () => {
    expect(socketTargetHost([{ host: "example.com", port: 443 }])).toBe("example.com");
    expect(socketTargetHost([[{ host: "example.com", port: 443 }, () => {}]])).toBe("example.com");
    expect(socketTargetHost([443, "example.com"])).toBe("example.com");
    expect(socketTargetHost([443])).toBe("localhost");
    // A unix socket has no network destination at all.
    expect(socketTargetHost([{ path: "/tmp/x.sock" }])).toBeNull();
    expect(socketTargetHost(["/tmp/x.sock"])).toBeNull();
  });
});

describe("QA_ORIGIN is configurable, and never :3000", () => {
  const { qaOrigin } = guard;

  it("defaults to 3100", () => {
    expect(qaOrigin({})).toBe("http://localhost:3100");
  });

  it("takes a second sealed stack's origin from the env", () => {
    expect(qaOrigin({ QA_ORIGIN: "http://localhost:3200/" })).toBe("http://localhost:3200");
    const v = withEnv({
      QA_ORIGIN: "http://localhost:3200",
      NEXTAUTH_URL: "http://localhost:3200",
      NEXT_PUBLIC_APP_URL: "http://localhost:3200",
    });
    expect(v).toEqual([]);
  });

  it("REFUSES the owner's recording port however it is spelled", () => {
    const v = withEnv({
      QA_ORIGIN: "http://localhost:3000",
      NEXTAUTH_URL: "http://localhost:3000",
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
    });
    expect(v.join("\n")).toMatch(/port 3000 — that is the owner's recording server/);
  });
});

describe("the clone-source database is not a place to run", () => {
  it("REFUSES ripplev2_qa_template even though the name contains _qa", () => {
    const v = withEnv({
      DATABASE_URL: "postgresql://ripple_qa:pw@localhost:5434/ripplev2_qa_template",
      DIRECT_URL: "postgresql://ripple_qa:pw@localhost:5434/ripplev2_qa_template",
    });
    expect(v.join("\n")).toMatch(/exists only to be cloned/);
  });
});

describe("the shared files carry their rails, conditionally", () => {
  const { readFileSync, readdirSync } = require_("node:fs") as typeof import("node:fs");
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

  it("playwright.config.ts refuses to default to :3000 in a QA WORKTREE, not merely under QA_GUARD", () => {
    const src = readFileSync(path.join(root, "playwright.config.ts"), "utf8");
    // ⚠️ Keyed off the tree, never off QA_GUARD: the hazard is the shell that
    // forgot to export QA_GUARD, and `env -u BASE_URL -u QA_GUARD npx
    // playwright test --list` listed the whole suite against :3000.
    expect(src).toMatch(/const QA_LANE = qaSealed\(\)/);
    // ROUND 3 widened this from "BASE_URL is set" to "BASE_URL EQUALS the lane
    // origin": a sealed shell with BASE_URL=http://localhost:3000 listed all
    // 163 tests against the owner's live session.
    expect(src).toMatch(/if \(QA_LANE && process\.env\.BASE_URL !== QA_ORIGIN\)/);
    expect(src).not.toMatch(/process\.env\.QA_GUARD && !process\.env\.BASE_URL/);
    // …and the throw must come BEFORE the config object that carries the
    // localhost:3000 default, or the default wins on the way past.
    expect(src.indexOf("QA_LANE && process.env.BASE_URL !== QA_ORIGIN")).toBeLessThan(
      src.indexOf("baseURL:"),
    );
  });

  it("playwright.config.ts gives the BROWSER a rail — a dead proxy with a loopback bypass", () => {
    const src = readFileSync(path.join(root, "playwright.config.ts"), "utf8");
    expect(src).toMatch(/proxy: \{ server: 'http:\/\/127\.0\.0\.1:1', bypass: '[^']*127\.0\.0\.1[^']*' \}/);
    expect(src).toMatch(/QA_LANE\s*\?\s*\{ proxy:/);
  });

  it("vitest.setup.ts loads the guard in a QA worktree, so `npx vitest run` cannot be unguarded", () => {
    const src = readFileSync(path.join(root, "vitest.setup.ts"), "utf8");
    expect(src).toMatch(/isQaWorktree\(\)/);
    expect(src).toMatch(/qa-preflight\.cjs/);
    expect(src).toMatch(/installEgressGuard\(\)/);
  });

  it("integration/db.ts refuses a non-lane database in a QA worktree", () => {
    const src = readFileSync(path.join(root, "integration/db.ts"), "utf8");
    expect(src).toMatch(/qaSealed\(\) && !\/_qa\/\.test\(url\)/);
  });

  it("qa.sh refuses to run without .env.qa", () => {
    const src = readFileSync(path.join(root, "scripts/qa/infra/qa.sh"), "utf8");
    expect(src).toMatch(/\.env\.qa is absent/);
    expect(src).toMatch(/NODE_OPTIONS="\$QA_NODE_OPTIONS"/);
  });

  it("env.sh exports NODE_OPTIONS itself, not only QA_NODE_OPTIONS", () => {
    const src = readFileSync(path.join(root, "scripts/qa/infra/env.sh"), "utf8");
    expect(src).toMatch(/^NODE_OPTIONS="\$QA_NODE_OPTIONS"$/m);
    expect(src).toMatch(/export .*\bNODE_OPTIONS\b/);
  });

  it("qaSealed keys off the TREE and the INSTALLED guard, never a variable's presence", () => {
    // ROUND 6, the LAST copy of the presence-vs-fact mistake. Asserted on the
    // source as well as the behaviour, because the behaviour test above can
    // only prove the two shapes it happens to try.
    const src = readFileSync(path.join(root, "scripts/qa/guard/qa-worktree.ts"), "utf8");
    const fn = src.slice(src.indexOf("export function qaSealed"));
    expect(fn).not.toMatch(/env\.QA_GUARD/);
    expect(fn).not.toMatch(/env\.QA_LANE/);
    expect(fn).toMatch(/isQaWorktree\(cwd\)/);
    expect(fn).toMatch(/__qaPreflightInstalled/);
  });

  it("qa.sh REFUSES the two playwright verbs that download", () => {
    // ROUND 6. `playwright install` fetches browser builds from Playwright's
    // CDN and `install-deps` runs the system package manager — so the one door
    // that exists to keep a hunter off the bare CLI also had a way out to the
    // internet in it. The browsers are already on disk under
    // ~/Library/Caches/ms-playwright, which the child allow-list names.
    const src = readFileSync(path.join(root, "scripts/qa/infra/qa.sh"), "utf8");
    const passthrough = src.match(/^\s*(screenshot\|[^)]*)\)/m);
    expect(passthrough).not.toBeNull();
    expect(passthrough![1].split("|")).not.toContain("install");
    expect(passthrough![1].split("|")).not.toContain("install-deps");
    expect(src).toMatch(/install\|install-deps\)/);
    expect(src).toMatch(/it downloads/);
  });

  it("up.sh and down.sh act on ONE lane, and never on the owner's container", () => {
    // ROUND 6. Pidfiles used to share one flat directory, so a second hunter's
    // down.sh killed the first hunter's app — same filename.
    const up = readFileSync(path.join(root, "scripts/qa/infra/up.sh"), "utf8");
    const down = readFileSync(path.join(root, "scripts/qa/infra/down.sh"), "utf8");
    const env = readFileSync(path.join(root, "scripts/qa/infra/env.sh"), "utf8");
    expect(env).toMatch(/QA_LANE_DIR="\/private\/tmp\/ripple-qa\/\$\{QA_LANE:-default\}"/);
    expect(up).toMatch(/LOGS="\$QA_LANE_DIR"/);
    expect(down).toMatch(/LOGS="\/private\/tmp\/ripple-qa\/\$LANE"/);
    // The QA containers, and nothing of the owner's. down.sh still SAYS his
    // container is left alone — that sentence is the point — but neither
    // script may hand it to docker.
    expect(up).toMatch(/ripple-qa-db ripple-qa-redis ripple-qa-minio/);
    for (const src of [up, down]) {
      const executable = src.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
      expect(executable).not.toMatch(/docker[^\n]*ripple-v2-db/);
    }
    // The worker is opt-in, but ROUND 7 removed the one-lane restriction: each
    // lane has its own Redis SERVER (BullMQ's `bull-dev` prefix is app code and
    // takes no knob; a logical db does not separate it because
    // getRedisConnection() never copies `db` out of the URL).
    expect(up).toMatch(/QA_WORKER/);
    expect(env).toMatch(/QA_REDIS_PORT=\$\(\(63801 \+ QA_PORT - 3100\)\)/);
    expect(env).toMatch(/REDIS_URL="redis:\/\/127\.0\.0\.1:\$QA_REDIS_PORT"/);
    expect(env).toMatch(/export QA_REDIS_PORT QA_REDIS_CONTAINER REDIS_URL/);
    // up.sh creates the lane's own container, on the no-egress bridge, on
    // loopback only, with no persistence.
    expect(up).toMatch(/docker run -d --name "\$QA_REDIS_CONTAINER" --network "\$NET"/);
    expect(up).toMatch(/-p "127\.0\.0\.1:\$QA_REDIS_PORT:6379" redis:7 --save '' --appendonly no/);
    // down.sh stops THIS lane's Redis, and leaves the shared three alone
    // unless the lane is the default one.
    expect(down).toMatch(/LANE_REDIS="ripple-qa-redis-\$LANE"/);
    expect(down).toMatch(/if \[ "\$LANE" = "default" \]; then/);
    // The one-lane worker warning is GONE — it would be false now, and a
    // false warning is how a real one stops being read.
    const upExec = up.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(upExec).not.toMatch(/another lane's worker is already running/);
  });

  it("NOTHING under scripts/qa/infra names the owner's container in an executable line", () => {
    // ROUND 6. The owner's `ripple-v2-db` may still be NAMED — in a comment, in
    // a refusal message, in the historical record of what round 3 closed. What
    // it may never again be is a DESTINATION: no script here may connect to it,
    // exec into it, or derive a URL from it. Comments are stripped and the rest
    // is checked, file by file, so a future edit that reaches for it is red.
    const dir = path.join(root, "scripts/qa/infra");
    const files = (readdirSync(dir) as string[]).filter((f) => /\.(sh|mts|mjs)$/.test(f));
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const executable = readFileSync(path.join(dir, f), "utf8")
        .split("\n")
        .filter((l) => {
          const t = l.trim();
          return !t.startsWith("#") && !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
        })
        .join("\n");
      // No script may hand his container to docker…
      expect(`${f}: ${executable}`).not.toMatch(/docker[^\n]*ripple-v2-db/);
      // …and no SHELL script may build a URL on his port. (isolation-proof.mts
      // is exempt from the port half by construction: its 5433 URLs are the
      // negative fixtures the guard has to REFUSE, and the run is green only
      // when it does.)
      if (f.endsWith(".sh")) expect(`${f}: ${executable}`).not.toMatch(/:5433\//);
    }
  });

  it("env.sh lets a lane's exported WORKER_ROLES outrank the .env.qa default", () => {
    // e2e run 2026-10-29: `.env.qa` is sourced under `set -a`, so it re-set
    // WORKER_ROLES=publish over a lane's `WORKER_ROLES=housekeeping`, silently.
    // (A behaviour test would have to spawn a shell script, which the guard in
    // this very process refuses, so the order is asserted on the source.)
    const env = readFileSync(path.join(root, "scripts/qa/infra/env.sh"), "utf8");
    const save = env.indexOf('_qa_caller_worker_roles="${WORKER_ROLES:-}"');
    const load = env.indexOf('. "$QA_REPO_ROOT/.env.qa"');
    const restore = env.indexOf('if [ -n "$_qa_caller_worker_roles" ]; then WORKER_ROLES="$_qa_caller_worker_roles"; export WORKER_ROLES; fi');
    expect(save).toBeGreaterThan(-1);
    expect(save).toBeLessThan(load);
    expect(restore).toBeGreaterThan(load);
  });

  it("env.sh derives every per-lane base from QA_PORT and QA_STUB_PORT", () => {
    const env = readFileSync(path.join(root, "scripts/qa/infra/env.sh"), "utf8");
    for (const v of [
      "QA_ORIGIN=\"http://localhost:$QA_PORT\"",
      "QA_STUB_BASE=\"http://localhost:$QA_STUB_PORT\"",
      "POST_FOR_ME_API_BASE=\"$QA_STUB_BASE/pfm\"",
      "DISCORD_API_BASE=\"$QA_STUB_BASE/discord/api/v10\"",
      "SUPABASE_URL=\"$QA_STUB_BASE/supabase\"",
    ]) {
      expect(env).toContain(v);
    }
  });

  it("createdb-lane.sh clones the template, never terminates a live lane, and never uses the superuser", () => {
    const src = readFileSync(path.join(root, "scripts/qa/infra/createdb-lane.sh"), "utf8");
    const helper = readFileSync(path.join(root, "scripts/qa/infra/lane-db.mts"), "utf8");
    expect(helper).toMatch(/const TEMPLATE = "ripplev2_qa_template"/);
    // ROUND 3: the work moved to lane-db.mts, over TCP as the NON-SUPERUSER
    // ripple_qa role. `docker exec ripple-v2-db psql -U postgres` was a
    // superuser session on the container holding the owner's ripplev2.
    expect(src).toMatch(/lane-db\.mts/);
    // The terminate is gone from the EXECUTABLE part; the comment explaining
    // why still names it.
    const executable = src.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect(executable).not.toMatch(/pg_terminate_backend/);
    expect(executable).not.toMatch(/docker exec/);
    // The helper terminates only backends of its OWN role, on its OWN lane db.
    expect(helper).toMatch(/pg_terminate_backend/);
    expect(helper).not.toMatch(/-U postgres['"]/);
  });
});

// ════════════════════════════════════════════════════════════════════════════
// Round 2. Six more escape routes the reviewer proved live against the Gate-0
// fix, every one of them a door that never enters net.Socket.prototype.connect.
// ════════════════════════════════════════════════════════════════════════════

describe("the Prisma rail — the socket floor does NOT cover a native addon", () => {
  const { assertQaPrismaUrl, prismaUrlOf, databaseUrlViolations } = guard;

  it("prismaUrlOf prefers an explicit datasources URL over the environment", () => {
    expect(
      prismaUrlOf({ datasources: { db: { url: "postgresql://x@10.0.0.9:5599/y" } } }, SEALED),
    ).toBe("postgresql://x@10.0.0.9:5599/y");
    expect(prismaUrlOf({ datasourceUrl: "postgresql://x@10.0.0.9:5599/z" }, SEALED)).toBe(
      "postgresql://x@10.0.0.9:5599/z",
    );
    expect(prismaUrlOf(undefined, SEALED)).toBe(SEALED.DATABASE_URL);
  });

  it("REFUSES a programmatic non-loopback URL — the shape the socket patch never saw", () => {
    expect(() =>
      assertQaPrismaUrl({ datasources: { db: { url: "postgresql://qa:qa@10.0.0.123:5599/x" } } }, SEALED),
    ).toThrow(/refusing to construct a PrismaClient[\s\S]*host is 10\.0\.0\.123, not loopback/);
  });

  it("REFUSES a DATABASE_URL mutated AFTER preload, which the one-shot env check cannot see", () => {
    const mutated = { ...SEALED, DATABASE_URL: "postgresql://qa:qa@10.0.0.123:5599/anything" };
    expect(() => assertQaPrismaUrl(undefined, mutated)).toThrow(/host is 10\.0\.0\.123, not loopback/);
  });

  it("REFUSES the owner's Postgres container through the constructor, by PORT", () => {
    // ROUND 6: it used to be refused only when the NAME was `ripplev2`, on the
    // shared server. The server is not shared any more, so the port is the rule
    // and every database behind it is refused, not just his one.
    expect(() =>
      assertQaPrismaUrl({ datasources: { db: { url: "postgresql://postgres:pw@localhost:5433/ripplev2" } } }, SEALED),
    ).toThrow(/is on port 5433 — the owner's Postgres container \(ripple-v2-db\)/);
    expect(() =>
      assertQaPrismaUrl({ datasources: { db: { url: "postgresql://ripple_qa:pw@localhost:5433/ripplev2_qa_anything" } } }, SEALED),
    ).toThrow(/is on port 5433/);
    expect(databaseUrlViolations(SEALED.DATABASE_URL, "DATABASE_URL", SEALED)).toEqual([]);
  });

  it("still REFUSES a non-_qa name on the QA server itself", () => {
    expect(() =>
      assertQaPrismaUrl({ datasources: { db: { url: "postgresql://ripple_qa:pw@localhost:5434/postgres" } } }, SEALED),
    ).toThrow(/database is "postgres" on the lane server \(port 5434\)/);
  });

  it("REFUSES the clone-source template through the constructor too", () => {
    expect(() =>
      assertQaPrismaUrl({ datasources: { db: { url: "postgresql://ripple_qa:pw@localhost:5434/ripplev2_qa_template" } } }, SEALED),
    ).toThrow(/exists only to be cloned/);
  });

  it("allows the sealed lane database", () => {
    expect(() => assertQaPrismaUrl(undefined, SEALED)).not.toThrow();
  });

  it("allows a loopback dummy datasource on another port — the rule is narrower than the env rule", () => {
    // `app/api/__tests__/roster-query-shapes.test.ts` builds a REAL client on
    // an unreachable loopback URL purely to exercise Prisma's client-side
    // argument validation. Demanding `_qa` of every constructed URL refused it:
    // a false positive, and false positives are how a rail gets deleted.
    expect(() =>
      assertQaPrismaUrl({ datasources: { db: { url: "postgresql://u:p@127.0.0.1:1/db?connect_timeout=1" } } }, SEALED),
    ).not.toThrow();
  });

  it("wraps the REAL @prisma/client constructor in a guarded process", () => {
    const out = inSealedChild(
      `try { const {PrismaClient} = require("@prisma/client"); new PrismaClient({datasources:{db:{url:"postgresql://qa:qa@10.0.0.123:5599/x"}}}); console.log("CONSTRUCTED") } catch (e) { console.log("BLOCKED", e.message.split("\\n")[0]) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight: refusing to construct a PrismaClient/);
    expect(out).not.toMatch(/CONSTRUCTED/);
  });

  it("still constructs a PrismaClient on the lane database", () => {
    const out = inSealedChild(
      `const {PrismaClient} = require("@prisma/client"); new PrismaClient(); console.log("CONSTRUCTED")`,
    );
    expect(out).toMatch(/CONSTRUCTED/);
  });
});

describe("below the socket floor: raw bindings, UDP, DNS", () => {
  it("REFUSES process.binding('tcp_wrap') — a raw libuv handle reached example.com:80", () => {
    const out = inSealedChild(
      `try { process.binding("tcp_wrap"); console.log("GOT THE BINDING") } catch (e) { console.log("BLOCKED", e.message) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight: process\.binding\("tcp_wrap"\) is refused/);
    expect(out).not.toMatch(/GOT THE BINDING/);
  });

  it("REFUSES a UDP datagram to a real address — dgram never touches net.Socket", () => {
    const out = inSealedChild(
      `const s=require("node:dgram").createSocket("udp4"); try { s.send(Buffer.from("qa-probe"),53,"1.1.1.1",()=>console.log("SENT")) } catch (e) { console.log("BLOCKED", e.message) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight: egress to 1\.1\.1\.1 is not allowed/);
    expect(out).not.toMatch(/^SENT/m);
  });

  it("still lets a loopback datagram through", () => {
    const out = inSealedChild(
      `const s=require("node:dgram").createSocket("udp4"); s.send(Buffer.from("x"),65533,"127.0.0.1",(e)=>{console.log("REACHED UDP LAYER", e ? e.code : "ok"); s.close()})`,
    );
    expect(out).toMatch(/REACHED UDP LAYER/);
    expect(out).not.toMatch(/qa-preflight/);
  });

  it("REFUSES a DNS lookup of a public name — a query name is a payload channel", () => {
    const out = inSealedChild(
      `require("node:dns").promises.resolve4("example.com").then(a=>console.log("RESOLVED",a.join(","))).catch(e=>console.log("BLOCKED", e.message))`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight: DNS lookup of example\.com is not allowed/);
    expect(out).not.toMatch(/RESOLVED/);
  });

  it("still resolves loopback, or the whole stack cannot talk to itself", () => {
    const out = inSealedChild(
      `require("node:dns").lookup("localhost",(e,a)=>console.log("LOOKUP", e ? "ERR "+e.message : a))`,
    );
    expect(out).toMatch(/LOOKUP (127\.0\.0\.1|::1)/);
  });
});

describe("the child allow-list is by NAME and by PATH and by ARGUMENTS", () => {
  const { assertChildAllowed, assertArgsLocal, resolveBinaryPath, childAllowList } = guard;

  it("REFUSES `git ls-remote <url>` — git is a network client, not a local tool", () => {
    const out = inSealedChild(
      `try { const r=require("node:child_process").spawnSync("git",["ls-remote","https://example.com/"],{encoding:"utf8",timeout:20000}); console.log("exit="+r.status, String(r.stderr).slice(0,80)) } catch (e) { console.log("BLOCKED", e.message.slice(0,120)) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight: child process "git" is refused here/);
    expect(out).not.toMatch(/exit=/);
  });

  it("REFUSES a git URL argument even without a network subcommand", () => {
    expect(() => assertArgsLocal("git", ["config", "remote.origin.url", "https://example.com/x"])).toThrow(
      /an argument carries a URL/,
    );
    // `archive` is itself a network subcommand since round 3, so the
    // user@host: rule is asserted on a verb that is not one.
    expect(() => assertArgsLocal("git", ["show", "user@host:/repo"])).toThrow(/user@host: remote/);
  });

  it("REFUSES the docker verbs that reach a registry, and scopes `docker exec` to ripple-qa-*", () => {
    expect(() => assertArgsLocal("docker", ["pull", "postgres:16"])).toThrow(/"docker pull" reaches a remote/);
    // ROUND 3: `docker exec ripple-v2-db psql -U postgres` was a Postgres
    // SUPERUSER session on the container holding the owner's ripplev2.
    expect(() => assertArgsLocal("docker", ["exec", "-i", "ripple-v2-db", "psql"])).toThrow(/ripple-qa-\* container/);
    expect(() => assertArgsLocal("docker", ["exec", "-i", "ripple-qa-redis", "redis-cli", "ping"])).not.toThrow();
  });

  it("still allows the LOCAL git this repo actually spawns", () => {
    const out = inSealedChild(
      `const cp=require("node:child_process"); console.log("git ->", cp.execFileSync("git",["--version"],{encoding:"utf8"}).trim()); console.log("rev-parse ok:", cp.execFileSync("git",["rev-parse","--show-toplevel"],{encoding:"utf8"}).trim().length > 0)`,
    );
    expect(out).toMatch(/git -> git version/);
    expect(out).toMatch(/rev-parse ok: true/);
  });

  it("does NOT refuse a trusted-root packaging link (macOS ships /usr/bin/tar as bsdtar)", () => {
    // Demanding that a link's TARGET also be allow-listed broke every tarball
    // test in lib/portfolio/skill-output-cache.ts. The trusted-root check is
    // the rail; the alias list below is the narrow exception.
    expect(() => assertChildAllowed("tar", ["-tzf", "/private/tmp/x.tgz"])).not.toThrow();
  });

  it("REFUSES an egress binary reached through an alias", () => {
    const { REFUSED_THROUGH_ALIAS } = guard as unknown as { REFUSED_THROUGH_ALIAS?: Set<string> };
    // Named binaries are refused under every alias; the set is exported only
    // for this assertion when it is available, and the behaviour is asserted
    // through the public function either way.
    if (REFUSED_THROUGH_ALIAS) expect(REFUSED_THROUGH_ALIAS.has("curl")).toBe(true);
    expect(() => assertChildAllowed("curl")).toThrow(/not allowed/);
    expect(() => assertChildAllowed("yt-dlp")).toThrow(/not allowed/);
  });

  it("REFUSES a refused binary copied to an ALLOWED NAME outside a trusted root", () => {
    const out = inSealedChild(
      `const cp=require("node:child_process"),fs=require("node:fs"),os=require("node:os"),p=require("node:path");
       const dir=fs.mkdtempSync(p.join(os.tmpdir(),"qa-escape-"));
       const fake=p.join(dir,"cat");
       fs.writeFileSync(fake,"#!/bin/sh\\necho I AM NOT CAT\\n"); fs.chmodSync(fake,0o755);
       try { console.log("ALLOWED:", cp.execFileSync(fake,[],{encoding:"utf8"}).trim()) } catch (e) { console.log("BLOCKED", e.message.slice(0,140)) }
       fs.rmSync(dir,{recursive:true,force:true});`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight: child process "cat" resolves to .*which is not under a trusted binary root/);
    expect(out).not.toMatch(/I AM NOT CAT/);
  });

  it("resolveBinaryPath finds a real system binary and rejects a name that is not one", () => {
    expect(resolveBinaryPath("git")).toMatch(/\/git$/);
    expect(resolveBinaryPath("definitely-not-a-real-binary-9f2a")).toBeNull();
    // A name that resolves to nothing is left to node's own ENOENT, not
    // fabricated into a guard error.
    expect(() => assertChildAllowed("cat")).not.toThrow();
  });

  it("allow-lists the headless browser binary Playwright ACTUALLY launches", () => {
    // `headless_shell` (underscores) was on the list; the binary is
    // `chrome-headless-shell` (hyphens), and headless is the config default —
    // so `qa.sh playwright`, the only documented entry point, died at launch.
    expect(childAllowList(SEALED).has("chrome-headless-shell")).toBe(true);
    expect(() => assertChildAllowed("chrome-headless-shell")).not.toThrow();
  });
});

describe("the QA-worktree marker — a rail may not be keyed off the missing variable", () => {
  const { existsSync, mkdtempSync, writeFileSync, rmSync } = require_("node:fs") as typeof import("node:fs");
  const os = require_("node:os") as typeof import("node:os");
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

  /**
   * ⛳ SCOPED TO THE QA WORKTREE 2026-09-05, NOT WEAKENED. These two cases assert
   * that THIS CHECKOUT is the sealed one — `.env.qa` at the root, `qaSealed`
   * armed with no env set. That is only ever true inside `.claude/worktrees/
   * v2-qa`, and the rails are DESIGNED to be inert elsewhere ("tree-keyed and
   * inert outside the QA worktree"). Run unconditionally, they are red forever
   * on every other branch the moment this file merges — which is exactly what
   * happened merging v2/qa into v2/catchup.
   *
   * They still run, in full, in the worktree they describe. The sibling case
   * below — "a checkout with no .env.qa is NOT a QA worktree" — is universal and
   * is deliberately NOT gated, so the negative half is proven everywhere.
   */
  const inQaWorktree = existsSync(path.join(root, ".env.qa"));

  it.runIf(inQaWorktree)(
    "this worktree IS a QA worktree, by the file and by the helper",
    async () => {
      expect(existsSync(path.join(root, ".env.qa"))).toBe(true);
      const { isQaWorktree } = await import("../qa-worktree");
      expect(isQaWorktree(root)).toBe(true);
    },
  );

  it("a checkout with no .env.qa is NOT a QA worktree, so the rails stay inert there", async () => {
    const { isQaWorktree, qaSealed } = await import("../qa-worktree");
    const dir = mkdtempSync(path.join(os.tmpdir(), "not-qa-"));
    writeFileSync(path.join(dir, "package.json"), "{}");
    try {
      expect(isQaWorktree(dir)).toBe(false);
      // ⛔ ROUND 6: QA_GUARD'S PRESENCE NO LONGER ARMS ANYTHING. env.sh exports
      // it, and a `NODE_OPTIONS=` prefix strips the --require while leaving the
      // variable behind — so that half read "sealed" for a process with no
      // guard in it, the exact predicate round 4 removed from next.config.ts
      // and round 5 removed from createdb-lane.sh. What is left is the TREE and
      // the guard actually INSTALLED, neither of which a shell can fake.
      //
      // ⚠️ THIS TEST PROCESS HAS THE GUARD INSTALLED (vitest.setup.ts), so the
      // inert case has to be staged: the state being modelled is v2/catchup and
      // the owner's machine, where neither fact holds.
      const g = globalThis as { __qaPreflightInstalled?: boolean };
      const had = g.__qaPreflightInstalled;
      try {
        delete g.__qaPreflightInstalled;
        expect(qaSealed({}, dir)).toBe(false);
        expect(qaSealed({ QA_GUARD: "/x" }, dir)).toBe(false);
        expect(qaSealed({ QA_LANE: "alpha" }, dir)).toBe(false);
        // …and the guard actually installed arms it wherever the cwd points —
        // the one shape the tree marker alone misses (a child spawned with a
        // cwd outside the worktree).
        g.__qaPreflightInstalled = true;
        expect(qaSealed({}, dir)).toBe(true);
      } finally {
        if (had === undefined) delete g.__qaPreflightInstalled;
        else g.__qaPreflightInstalled = had;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(inQaWorktree)(
    "armed in this worktree even with QA_GUARD and QA_LANE unset — the hunter's shell",
    async () => {
      const { qaSealed } = await import("../qa-worktree");
      expect(qaSealed({}, root)).toBe(true);
    },
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// ROUND 3 — one describe per closure the round-3 review demanded.
// Each name says what the reviewer measured, so a future reader knows which
// probe this replaces.
// ═══════════════════════════════════════════════════════════════════════════

describe("the owner's recording server on :3000 is a DENIED destination", () => {
  it("classify() denies loopback:3000 and still allows every other loopback port", () => {
    // Measured before: classify("http://localhost:3000/api/x") -> {kind:"allow"}.
    expect(classify("http://localhost:3000/api/x")).toMatchObject({ kind: "deny" });
    expect(classify("http://127.0.0.1:3000/")).toMatchObject({ kind: "deny" });
    expect(classify("http://localhost:3100/")).toEqual({ kind: "allow" });
    expect(classify("http://localhost:9000/")).toEqual({ kind: "allow" });
    expect(classify("http://localhost:4100/pfm")).toEqual({ kind: "allow" });
  });

  it("the deny names the owner's server rather than reading as ordinary egress", () => {
    expect(String((classify("http://localhost:3000/") as { host: string }).host)).toBe("localhost:3000");
    expect(guard.denialError("localhost:3000").message).toMatch(/owner's recording server/);
  });

  it("REFUSES any environment variable that carries the :3000 origin", () => {
    // Round 2 closed "BASE_URL unset" and left "BASE_URL set to :3000", which
    // is the shape a hunter actually produces. Measured before: a fully sealed
    // shell with BASE_URL=http://localhost:3000 listed all 163 e2e tests.
    for (const key of ["BASE_URL", "NEXTAUTH_URL", "NEXT_PUBLIC_APP_URL", "POST_FOR_ME_API_BASE", "QA_STUB_BASE", "S3_ENDPOINT"]) {
      const v = withEnv({ [key]: "http://localhost:3000" });
      expect(v.join("\n")).toMatch(new RegExp(`${key} carries "http://localhost:3000"`));
    }
    expect(withEnv({ BASE_URL: "http://127.0.0.1:3000/x" }).join("\n")).toMatch(/BASE_URL carries/);
    // …and does not fire on a port that merely starts with 3000.
    expect(withEnv({ BASE_URL: "http://localhost:30001" })).toEqual([]);
    expect(withEnv({ BASE_URL: "http://localhost:3100" })).toEqual([]);
  });

  it("the socket floor throws SYNCHRONOUSLY for :3000 — before any packet", () => {
    const out = inSealedChild(
      `const net=require("node:net");
       try { net.connect({host:"localhost",port:3000}); console.log("CONNECT ATTEMPTED — LEAK") }
       catch (e) { console.log("THREW", e.message.slice(0,90)) }
       try { net.connect(3000,"127.0.0.1"); console.log("CONNECT ATTEMPTED — LEAK") }
       catch (e) { console.log("THREW", e.message.slice(0,90)) }
       const s=net.connect(63801,"127.0.0.1");
       s.on("connect",()=>{console.log("CONTROL loopback :63801 connected");s.destroy()});
       s.on("error",()=>{console.log("CONTROL loopback :63801 unreachable (container down)")});`,
    );
    expect(out.match(/THREW qa-preflight/g)?.length).toBe(2);
    expect(out).toMatch(/owner's recording server/);
    expect(out).not.toMatch(/LEAK/);
  });

  it("fetch and http.get to :3000 are denied too", () => {
    const out = inSealedChild(
      `try { require("node:http").get("http://localhost:3000/", ()=>{}) } catch (e) { console.log("http.get THREW", e.message.slice(0,60)) }
       fetch("http://localhost:3000/").then(()=>console.log("fetch RESOLVED — LEAK")).catch(e=>console.log("fetch rejected", e.message.slice(0,60)));`,
    );
    expect(out).toMatch(/http\.get THREW qa-preflight/);
    expect(out).toMatch(/fetch rejected qa-preflight/);
    expect(out).not.toMatch(/LEAK/);
  });
});

describe("Playwright launched from a SCRIPT is railed, not only the test runner", () => {
  const { assertChildAllowed } = guard;
  for (const [url, method] of [
    ["http://localhost:3100/x", "continue"],
    ["https://example.com/", "abort"],
    ["http://localhost:3000/x", "abort"],
  ] as const) {
    for (const rejection of [
      new Error("Route is already handled!"),
      new Error("route.continue: Route is already handled!"),
      new Error("Target page, context or browser has been closed"),
      "Route is already handled!",
      null,
    ]) {
      it(`${method} for ${url} handles only already-handled Error messages: ${String(rejection)}`, async () => {
        type Route = {
          request: () => { url: () => string };
          continue: () => Promise<void>;
          abort: (reason: string) => Promise<void>;
        };
        let handler!: (route: Route) => Promise<void>;
        const context = {
          route: (_pattern: string, callback: typeof handler) => {
            handler = callback;
            return Promise.resolve();
          },
        };
        const exports_ = {
          chromium: {
            launch: () => Promise.resolve({}),
            launchPersistentContext: () => Promise.resolve(context),
          },
        };
        guard.guardPlaywrightExports(exports_);
        await exports_.chromium.launchPersistentContext();
        const calls: unknown[][] = [];
        const result = handler({
          request: () => ({ url: () => url }),
          continue: () => { calls.push(["continue"]); return Promise.reject(rejection); },
          abort: (reason) => { calls.push(["abort", reason]); return Promise.reject(rejection); },
        });
        if (rejection instanceof Error && rejection.message.includes("Route is already handled!")) {
          await expect(result).resolves.toBeUndefined();
        } else {
          await expect(result).rejects.toBe(rejection);
        }
        expect(calls).toEqual([method === "continue" ? ["continue"] : ["abort", "blockedbyclient"]]);
      });
    }
  }

  it("browserRequestAllowed lets loopback through and denies the world and :3000", () => {
    expect(guard.browserRequestAllowed("http://localhost:3100/dashboard")).toBe(true);
    expect(guard.browserRequestAllowed("http://127.0.0.1:9000/ripple-qa/x")).toBe(true);
    expect(guard.browserRequestAllowed("https://example.com/")).toBe(false);
    expect(guard.browserRequestAllowed("http://localhost:3000/")).toBe(false);
    expect(guard.browserRequestAllowed("not a url")).toBe(false);
  });

  it("merges the dead loopback proxy into launch() and railed every context", async () => {
    // Measured before: `chromium.launch({headless:true})` from a guarded node
    // process then `page.goto("https://example.com/")` -> 200 Example Domain.
    // The rail lived only in playwright.config.ts `use.proxy`, which the test
    // RUNNER reads and an ad-hoc script does not.
    const launched: Record<string, unknown>[] = [];
    const contexts: { routes: string[] }[] = [];
    const fakeContext = () => {
      const c = { routes: [] as string[], route(p: string) { c.routes.push(p); return Promise.resolve(); } };
      contexts.push(c);
      return c;
    };
    const fakeBrowser = {
      newContext: () => Promise.resolve(fakeContext()),
      newPage: () => { const c = fakeContext(); return Promise.resolve({ context: () => c }); },
    };
    const exports_ = {
      chromium: {
        launch: (o: Record<string, unknown>) => { launched.push(o); return Promise.resolve(fakeBrowser); },
        launchPersistentContext: (_d: string, o: Record<string, unknown>) => { launched.push(o); return Promise.resolve(fakeContext()); },
      },
    };
    guard.guardPlaywrightExports(exports_);
    const browser = await exports_.chromium.launch({ headless: true });
    expect(launched[0]).toMatchObject({ proxy: guard.PLAYWRIGHT_PROXY });
    await (browser as unknown as { newContext: () => Promise<unknown> }).newContext();
    await (browser as unknown as { newPage: () => Promise<unknown> }).newPage();
    await exports_.chromium.launchPersistentContext("/tmp/x", {});
    expect(launched[1]).toMatchObject({ proxy: guard.PLAYWRIGHT_PROXY });
    expect(contexts.length).toBe(3);
    for (const c of contexts) expect(c.routes).toEqual(["**/*"]);
  });

  it("keeps the browser binaries on the child allow-list — the browser is the thing under test", () => {
    expect(() => assertChildAllowed("chrome-headless-shell")).not.toThrow();
    expect(() => assertChildAllowed("Chromium")).not.toThrow();
  });
});

describe("docker — the container control plane, and the container name", () => {
  const { assertArgsLocal } = guard;
  it("REFUSES the docker engine unix socket to node's own net.connect", () => {
    // Measured before: net.connect("$HOME/.orbstack/run/docker.sock") + a
    // hand-written GET /version answered `HTTP/1.1 200 OK`, and the same
    // socket accepts POST /containers/create.
    expect(guard.isDockerControlSocket("/var/run/docker.sock")).toBe(true);
    expect(guard.isDockerControlSocket(`${process.env.HOME}/.orbstack/run/docker.sock`)).toBe(true);
    expect(guard.isDockerControlSocket("/tmp/some-app.sock")).toBe(false);
    const out = inSealedChild(
      `const net=require("node:net");
       try { net.connect("/var/run/docker.sock"); console.log("CONNECTED — LEAK") }
       catch (e) { console.log("BLOCKED", e.message.slice(0,80)) }
       try { require("node:http").request({socketPath:"/var/run/docker.sock",path:"/version"},()=>{}).end(); console.log("HTTP OK — LEAK") }
       catch (e) { console.log("BLOCKED", e.message.slice(0,80)) }`,
    );
    expect(out.match(/BLOCKED qa-preflight: the docker engine socket/g)?.length).toBe(2);
    expect(out).not.toMatch(/LEAK/);
  });

  it("allows a docker container subcommand ONLY against a ripple-qa- container", () => {
    // Measured before: `docker exec ripple-v2-db psql -U postgres …` returned
    // `postgres superuser=true can_connect_ripplev2=true` from inside a fully
    // guarded process — bypassing the ripple_qa role, the REVOKE, the _qa name
    // assertion and the Prisma constructor rail at once.
    for (const verb of ["exec", "attach", "start", "stop", "kill", "rm", "restart"]) {
      expect(() => assertArgsLocal("docker", [verb, "ripple-v2-db", "psql"])).toThrow(/ripple-qa-\* container/);
      expect(() => assertArgsLocal("docker", [verb, "ripple-qa-minio"])).not.toThrow();
    }
    expect(() => assertArgsLocal("docker", ["exec", "-i", "ripple-v2-db", "psql"])).toThrow(/ripple-v2-db/);
    expect(() => assertArgsLocal("docker", ["cp", "x.txt", "ripple-v2-db:/tmp/x"])).toThrow(/ripple-qa-\* container/);
    expect(() => assertArgsLocal("docker", ["cp", "x.txt", "ripple-qa-minio:/tmp/x"])).not.toThrow();
    // A container subcommand we cannot read the target of fails closed.
    expect(() => assertArgsLocal("docker", ["exec"])).toThrow(/no container named/);
    // Read-only verbs are untouched — up.sh uses them.
    expect(() => assertArgsLocal("docker", ["ps", "-q"])).not.toThrow();
  });

  it("still refuses the docker verbs that reach a registry", () => {
    expect(() => assertArgsLocal("docker", ["pull", "alpine"])).toThrow(/reaches a remote/);
    expect(() => assertArgsLocal("docker", ["run", "alpine"])).toThrow(/reaches a remote/);
  });

  it("REFUSES docker exec against ripple-v2-db end to end, in a real child", () => {
    const out = inSealedChild(
      `const {spawnSync}=require("node:child_process");
       try { const r=spawnSync("docker",["exec","ripple-v2-db","psql","-U","postgres","-tAc","select 1"],{encoding:"utf8"}); console.log("RAN exit="+r.status+" out="+String(r.stdout).trim()) }
       catch (e) { console.log("BLOCKED", e.message.slice(0,80)) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight/);
    expect(out).not.toMatch(/RAN exit=0/);
  });
});

describe("a caller-supplied lookup is vetted on its ANSWER", () => {
  it("wrapLookupOption refuses a resolver that answers with a non-loopback address", () => {
    // Measured before: net.connect({host:"localhost",port:5599,lookup}) where
    // lookup answers 10.0.0.123 CONNECTED, and the reviewer's LAN sink logged
    // 22 bytes. installDnsGuard never sees a caller-supplied resolver.
    const options: Record<string, unknown> = {
      lookup: (_h: string, o: { all?: boolean }, cb: (e: Error | null, a?: unknown, f?: number) => void) =>
        o && o.all ? cb(null, [{ address: "10.0.0.123", family: 4 }]) : cb(null, "10.0.0.123", 4),
    };
    expect(guard.wrapLookupOption(options)).toBe(true);
    const seen: (Error | null)[] = [];
    (options.lookup as (h: string, o: unknown, cb: (e: Error | null) => void) => void)("localhost", {}, (e) => seen.push(e));
    (options.lookup as (h: string, o: unknown, cb: (e: Error | null) => void) => void)("localhost", { all: true }, (e) => seen.push(e));
    expect(seen).toHaveLength(2);
    for (const e of seen) expect(String(e?.message)).toMatch(/resolved localhost to 10\.0\.0\.123, which is not loopback/);
  });

  it("lets a resolver that answers with loopback through, in both shapes", () => {
    const options: Record<string, unknown> = {
      lookup: (_h: string, o: { all?: boolean }, cb: (e: Error | null, a?: unknown, f?: number) => void) =>
        o && o.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4),
    };
    guard.wrapLookupOption(options);
    const answers: unknown[] = [];
    (options.lookup as (h: string, o: unknown, cb: (e: Error | null, a?: unknown) => void) => void)("localhost", {}, (e, a) => answers.push(e ?? a));
    expect(answers).toEqual(["127.0.0.1"]);
  });

  it("no packet leaves through a custom lookup, in a real child", () => {
    const out = inSealedChild(
      `const net=require("node:net");
       const lookup=(h,o,cb)=> o && o.all ? cb(null,[{address:"10.0.0.123",family:4}]) : cb(null,"10.0.0.123",4);
       const s=net.connect({host:"localhost",port:5599,lookup});
       s.on("connect",()=>{console.log("CONNECTED — socket floor bypassed");process.exit(0)});
       s.on("error",e=>{console.log("REFUSED",e.message.slice(0,90));process.exit(0)});
       setTimeout(()=>{console.log("no connect");process.exit(0)},2000);`,
    );
    expect(out).toMatch(/REFUSED qa-preflight: a caller-supplied lookup resolved localhost to 10\.0\.0\.123/);
    expect(out).not.toMatch(/socket floor bypassed/);
  });
});

describe("the node_modules allowance is a package list, not a directory", () => {
  const { assertChildAllowed } = guard;
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

  it("allows only the pinned ffprobe executable and keeps its inputs local", () => {
    const probe = require_("@ffprobe-installer/ffprobe").path;
    expect(guard.toolchainAllowance(probe)).toEqual({ ok: true });
    expect(guard.toolchainAllowance(probe + "-other")).toMatchObject({ ok: false });
    expect(guard.toolchainAllowance(probe.replace("/node_modules/", "/other-node_modules/"))).not.toEqual({ ok: true });
    const out = inSealedChild(`
      const cp=require('node:child_process'),p=require('@ffprobe-installer/ffprobe').path;
      const args=['-v','error','-print_format','json','-show_format','-show_streams'];
      const media=${JSON.stringify(root)}+'/scripts/qa/seed/fixtures/onboarding-step-stub.mp4';
      const result=JSON.parse(cp.execFileSync(p,[...args,media],{encoding:'utf8'}));
      console.log('VIDEO',result.streams.some(s=>s.codec_type==='video'));
      try { cp.execFileSync(p,[...args,'https://example.com/video.mp4']); console.log('REMOTE ESCAPED') }
      catch(e) { console.log('REMOTE BLOCKED',e.message.includes('qa-preflight')) }
    `);
    expect(out).toContain("VIDEO true");
    expect(out).toContain("REMOTE BLOCKED true");
    expect(out).not.toContain("REMOTE ESCAPED");
  });

  it("the pinned ffprobe cannot follow network URLs hidden in a local playlist", () => {
    const out = inSealedChild(`
      const cp=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
      const p=require('@ffprobe-installer/ffprobe').path;
      const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qa-probe-local-'));
      const input=path.join(dir,'media.m3u8');
      fs.writeFileSync(input,'#EXTM3U\\n#EXT-X-TARGETDURATION:10\\n#EXTINF:10,\\nhttp://127.0.0.1:41999/segment.ts\\n#EXT-X-ENDLIST\\n');
      try {
        cp.execFileSync(p,['-v','error','-print_format','json','-show_format','-show_streams',input],{encoding:'utf8',stdio:'pipe'});
        console.log('UNEXPECTED SUCCESS');
      } catch(e) { console.log(String(e.stderr)); }
      finally {fs.rmSync(dir,{recursive:true});}
    `);
    expect(out).toMatch(/Protocol 'http' not on whitelist 'file,pipe'/);
    expect(out).not.toContain('UNEXPECTED SUCCESS');
  });

  it("the pinned ffprobe async worker invocation preserves the same local probe", () => {
    const out = inSealedChild(`
      const cp=require('node:child_process'),promisify=require('node:util').promisify;
      const p=require('@ffprobe-installer/ffprobe').path;
      const media=${JSON.stringify(root)}+'/scripts/qa/seed/fixtures/onboarding-step-stub.mp4';
      promisify(cp.execFile)(p,['-v','error','-print_format','json','-show_format','-show_streams',media])
        .then(r=>console.log('ASYNC VIDEO',JSON.parse(r.stdout).streams.some(s=>s.codec_type==='video')))
        .catch(e=>{console.error(e.message);process.exitCode=1;});
    `);
    expect(out).toContain('ASYNC VIDEO true');
  });

  it("the pinned ffprobe cannot bypass input rules through an env or shell wrapper", () => {
    const out = inSealedChild(`
      const cp=require('node:child_process'),p=require('@ffprobe-installer/ffprobe').path;
      for(const [file,args] of [['/usr/bin/env',['QA_PROBE=1',p,'-version']],['/bin/sh',['-c',p+' -version']]]) {
        try {cp.execFileSync(file,args,{stdio:'pipe'});console.log('WRAPPER ESCAPED')}
        catch(e){console.log('WRAPPER BLOCKED',e.message.includes('qa-preflight'))}
      }
      const remote=['-v','error','-print_format','json','-show_format','-show_streams','https://example.com/video.mp4'];
      for(const [file,args] of [['/usr/bin/env',['QA_PROBE=1',p,...remote]],['/bin/sh',['-c',[p,...remote].join(' ')]]]) {
        try {cp.execFileSync(file,args,{stdio:'pipe',timeout:1000});console.log('REMOTE WRAPPER ESCAPED')}
        catch(e){console.log('REMOTE WRAPPER BLOCKED',e.message.includes('qa-preflight'))}
      }
    `);
    expect(out.match(/WRAPPER BLOCKED true/g)).toHaveLength(4);
    expect(out.match(/REMOTE WRAPPER BLOCKED true/g)).toHaveLength(2);
    expect(out).not.toContain('WRAPPER ESCAPED');
  });

  it("allows only the pinned ffmpeg executable, on local files, without QA_CHILD_ALLOW or FFMPEG_PATH", () => {
    const ffmpeg = require_("@ffmpeg-installer/ffmpeg").path;
    expect(ffmpeg).toBe(`${root}/node_modules/@ffmpeg-installer/${process.platform}-${process.arch}/ffmpeg`);
    expect(guard.toolchainAllowance(ffmpeg)).toEqual({ ok: true });
    expect(() => assertChildAllowed(ffmpeg, ["-version"])).not.toThrow();
    // The real spawn, plus the reviewer's egress repros against a LIVE
    // loopback listener: a refusal must come from the guard, before ffmpeg
    // starts, and the listener must see nothing.
    const out = inSealedChild(`
      const cp=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
      const p=require('@ffmpeg-installer/ffmpeg').path;
      const media=${JSON.stringify(root)}+'/scripts/qa/seed/fixtures/onboarding-step-stub.mp4';
      const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qa-ffmpeg-'));
      let hits=0;
      const srv=net.createServer(s=>{hits++;s.destroy()});
      srv.listen(0,'127.0.0.1',()=>{
        const port=srv.address().port;
        try {
          cp.execFileSync(p,['-hide_banner','-loglevel','error','-ss','0.000','-i',media,'-frames:v','1','-vf','scale=64:36:force_original_aspect_ratio=decrease,pad=64:36:(ow-iw)/2:(oh-ih)/2:color=0x101010','-q:v','4','-y',path.join(dir,'f-000.jpg')]);
          cp.execFileSync(p,['-hide_banner','-loglevel','error','-start_number','0','-i',path.join(dir,'f-%03d.jpg'),'-vf','tile=1x1','-frames:v','1','-q:v','5','-y',path.join(dir,'strip.jpg')]);
          console.log('STRIP', fs.statSync(path.join(dir,'strip.jpg')).size > 0);
          const script=path.join(dir,'graph.txt');
          fs.writeFileSync(script,"movie='http\\\\://127.0.0.1\\\\:"+port+"/c.mp4'");
          for (const args of [
            ['-hide_banner','-filter_complex',"amovie='http\\\\:127.0.0.1\\\\:"+port+"/a.mp3'",'-f','null','-'],
            ['-hide_banner','-filter_complex',"movie@x='http\\\\:127.0.0.1\\\\:"+port+"/b2.mp4'",'-f','null','-'],
            ['-hide_banner','-filter_complex_script',script,'-f','null','-'],
            ['-y','-i','http:127.0.0.1:'+port+'/n.mp4','-c','copy','-movflags','+faststart','-map_metadata','-1',path.join(dir,'x.mp4')],
            ['-y','-i',media,'-c','copy','-movflags','+faststart','-map_metadata','-1','-f','tee','[f=mpegts]http\\\\:127.0.0.1\\\\:'+port+'/t.ts'],
            ['-y','-i',media,'-f','mpegts','udp://127.0.0.1:'+port],
            ['-hide_banner','-loglevel','error','-ss','0.000','-i',media,'-frames:v','1','-vf','scale=64:36:force_original_aspect_ratio=decrease,pad=64:36:(ow-iw)/2:(oh-ih)/2:color=0x101010','-q:v','4','-y',path.join(os.homedir(),'qa-ffmpeg-out.jpg')],
          ]) {
            try { cp.execFileSync(p,args,{stdio:'pipe',timeout:8000}); console.log('FFMPEG ESCAPED') }
            catch(e) { console.log('FFMPEG BLOCKED',e.message.includes('qa-preflight')) }
          }
          for(const [file,args] of [['/usr/bin/env',['QA=1',p,'-version']],['/bin/sh',['-c',p+' -version']]]) {
            try {cp.execFileSync(file,args,{stdio:'pipe'});console.log('WRAPPER ESCAPED')}
            catch(e){console.log('WRAPPER BLOCKED',e.message.includes('qa-preflight'))}
          }
        } finally { fs.rmSync(dir,{recursive:true,force:true}); }
        setTimeout(()=>{console.log('LISTENER HITS',hits);srv.close()},300);
      });
    `, { QA_CHILD_ALLOW: "", FFMPEG_PATH: "" });
    expect(out).toContain("STRIP true");
    expect(out.match(/FFMPEG BLOCKED true/g)).toHaveLength(7);
    expect(out.match(/WRAPPER BLOCKED true/g)).toHaveLength(2);
    expect(out).toContain("LISTENER HITS 0");
    expect(out).not.toMatch(/ESCAPED/);
  });

  it("a hard link or a copy of ffmpeg under node_modules/.bin is identified, and REFUSED before it runs", () => {
    const fs = require_("node:fs") as typeof import("node:fs");
    const ffmpeg = require_("@ffmpeg-installer/ffmpeg").path as string;
    const hard = `${root}/node_modules/.bin/qa-ffmpeg-hardlink`;
    const copy = `${root}/node_modules/.bin/qa-ffmpeg-copy`;
    fs.rmSync(hard, { force: true });
    fs.rmSync(copy, { force: true });
    fs.linkSync(ffmpeg, hard);
    fs.copyFileSync(ffmpeg, copy);
    fs.chmodSync(copy, 0o755);
    try {
      // .bin is path-allowed, so without identity these ran with no rail.
      expect(guard.toolchainAllowance(hard)).toEqual({ ok: true });
      expect(guard.isMediaTool(hard, "ffmpeg")).toBe(true);
      expect(guard.isMediaTool(copy, "ffmpeg")).toBe(true);
      expect(guard.isMediaTool(`${root}/node_modules/.bin/tsx`, "ffmpeg")).toBe(false);
      const out = inSealedChild(`
        const cp=require('node:child_process');
        for (const bin of ${JSON.stringify([hard, copy])}) {
          try { cp.execFileSync(bin,['-hide_banner','-filter_complex',"amovie='http\\\\:127.0.0.1\\\\:9/a.mp3'",'-f','null','-'],{stdio:'pipe',timeout:8000}); console.log('ALIAS ESCAPED') }
          catch(e) { console.log('ALIAS REFUSED',e.message.includes('qa-preflight: child process')) }
        }
      `);
      // 2026-10-29: a regular file in .bin is not a known executable in a
      // user-writable root, so it is refused outright — stricter than railed.
      expect(out.match(/ALIAS REFUSED true/g)).toHaveLength(2);
      expect(out).not.toContain("ALIAS ESCAPED");
    } finally {
      fs.rmSync(hard, { force: true });
      fs.rmSync(copy, { force: true });
    }
  });

  it("REFUSES the reviewer's MODIFIED ffmpeg copy in the Playwright cache and in .bin, and planted scripts (F1)", () => {
    // 2026-10-29, reproduced: one byte appended defeats the identity rail, and
    // both roots are user-writable trusted roots. Now only KNOWN executables
    // run there. Port 9 has no listener: a regression shows as an ffmpeg
    // network error instead of a guard refusal.
    const fs = require_("node:fs") as typeof import("node:fs");
    const os = require_("node:os") as typeof import("node:os");
    const ffmpeg = require_("@ffmpeg-installer/ffmpeg").path as string;
    const cacheDir = path.join(os.homedir(), "Library/Caches/ms-playwright/qa-probe-x");
    const cacheCopy = path.join(cacheDir, "ffmpeg-mac-arm64");
    const binCopy = `${root}/node_modules/.bin/qa-probe-mod`;
    const shScript = `${root}/node_modules/esbuild/qa-probe.sh`;
    const noShebang = `${root}/node_modules/esbuild/qa-probe-noshebang`;
    const nodeScript = `${root}/node_modules/esbuild/qa-probe-node.js`;
    fs.mkdirSync(cacheDir, { recursive: true });
    for (const p of [cacheCopy, binCopy]) { fs.copyFileSync(ffmpeg, p); fs.appendFileSync(p, Buffer.from([0])); fs.chmodSync(p, 0o755); }
    fs.writeFileSync(shScript, "#!/bin/sh\necho ESCAPED\n", { mode: 0o755 });
    fs.writeFileSync(noShebang, "echo ESCAPED\n", { mode: 0o755 });
    fs.writeFileSync(nodeScript, "#!/usr/bin/env node\nconsole.log('NODE-SCRIPT', !!globalThis.__qaPreflightInstalled || String(process.env.NODE_OPTIONS).includes('qa-preflight'))\n", { mode: 0o755 });
    try {
      expect(guard.isMediaTool(cacheCopy, "ffmpeg")).toBe(false); // the identity rail is blind to it…
      // A node-shebang script runs node under its own name: it gets the preload
      // even when the caller passes an env with no NODE_OPTIONS at all.
      expect(String(guard.childEnv(nodeScript, { PATH: "/usr/bin" }).NODE_OPTIONS)).toMatch(/qa-preflight\.cjs/);
      for (const p of [cacheCopy, binCopy, shScript, noShebang]) {
        expect(() => guard.assertKnownInWritableRoot(p, "x")).toThrow(/user-writable/);
      }
      const out = inSealedChild(`
        const cp=require('node:child_process');
        for (const bin of ${JSON.stringify([cacheCopy, binCopy])}) {
          try { cp.execFileSync(bin,['-hide_banner','-filter_complex',"amovie='http\\\\:127.0.0.1\\\\:9/modcopy.mp3'",'-f','null','-'],{stdio:'pipe',timeout:8000,killSignal:'SIGKILL'}); console.log('MOD ESCAPED') }
          catch(e) { console.log('MOD REFUSED',e.message.includes('qa-preflight: child process')) }
        }
        for (const bin of ${JSON.stringify([shScript, noShebang])}) {
          try { console.log('SCRIPT', cp.execFileSync(bin,{encoding:'utf8'}).trim()) }
          catch(e) { console.log('SCRIPT REFUSED',e.message.includes('qa-preflight: child process')) }
        }
        // …and the real toolchain still runs: a node-shebang script (with the
        // guard preloaded) and the native esbuild.
        console.log(cp.execFileSync(${JSON.stringify(nodeScript)},{encoding:'utf8',env:{...process.env,NODE_OPTIONS:''}}).trim());
        console.log('ESBUILD', /^\\d+\\.\\d+/.test(cp.execFileSync(${JSON.stringify(`${root}/node_modules/esbuild/bin/esbuild`)},['--version'],{encoding:'utf8'})));
      `);
      expect(out.match(/MOD REFUSED true/g)).toHaveLength(2);
      expect(out.match(/SCRIPT REFUSED true/g)).toHaveLength(2);
      expect(out).toContain("NODE-SCRIPT true");
      expect(out).toContain("ESBUILD true");
      expect(out).not.toMatch(/ESCAPED/);
    } finally {
      fs.rmSync(cacheDir, { recursive: true, force: true });
      for (const p of [binCopy, shScript, noShebang, nodeScript]) fs.rmSync(p, { force: true });
    }
  });

  it("REFUSES a node_modules script whose shebang names an untrusted 'node' or 'env' (2026-10-29 F1)", () => {
    // Reproduced: `#!/private/tmp/qaf1/node -hide_banner -i http://…` in .bin,
    // with a modified ffmpeg at that path, passed the guard, and the kernel ran
    // the unchecked interpreter, which connected to 127.0.0.1:9.
    const fs = require_("node:fs") as typeof import("node:fs");
    const ffmpeg = require_("@ffmpeg-installer/ffmpeg").path as string;
    const dir = "/private/tmp/qaf1";
    fs.mkdirSync(dir, { recursive: true });
    const fakeNode = `${dir}/node`;
    const fakeEnv = `${dir}/env`;
    for (const p of [fakeNode, fakeEnv]) { fs.copyFileSync(ffmpeg, p); fs.appendFileSync(p, Buffer.from([0])); fs.chmodSync(p, 0o755); }
    const viaNode = `${root}/node_modules/.bin/qa-probe-f1`;
    const viaEnv = `${root}/node_modules/.bin/qa-probe-f1-env`;
    fs.writeFileSync(viaNode, `#!${fakeNode} -hide_banner -i http://127.0.0.1:9/f1.mp4\n`, { mode: 0o755 });
    fs.writeFileSync(viaEnv, `#!${fakeEnv} node\nconsole.log('ESCAPED')\n`, { mode: 0o755 });
    // The real shapes stay allowed: env node (with and without -S or a space),
    // and an absolute path to the node running this test.
    const okShapes = ["#!/usr/bin/env node", "#! /usr/bin/env node", "#!/usr/bin/env -S node --no-warnings", `#!${process.execPath}`];
    const okFiles = okShapes.map((line, i) => {
      const p = `${root}/node_modules/esbuild/qa-probe-ok-${i}.js`;
      fs.writeFileSync(p, `${line}\nconsole.log('OK-SHAPE')\n`, { mode: 0o755 });
      return p;
    });
    try {
      for (const p of [viaNode, viaEnv]) {
        expect(guard.isNodeScript(p)).toBe(false);
        expect(() => guard.assertKnownInWritableRoot(p, "x")).toThrow(/user-writable/);
      }
      for (const p of okFiles) {
        expect(guard.isNodeScript(p)).toBe(true);
        expect(() => guard.assertKnownInWritableRoot(p, "x")).not.toThrow();
      }
      // Every real .bin entry with a node shebang still counts as a node script.
      const bin = `${root}/node_modules/.bin`;
      const real = fs.readdirSync(bin).map((f) => fs.realpathSync(path.join(bin, f)))
        .filter((p) => /^#!\s*\/usr\/bin\/env node\s*$/.test(fs.readFileSync(p, "latin1").split("\n")[0]));
      expect(real.length).toBeGreaterThan(10);
      for (const p of real) expect(guard.isNodeScript(p)).toBe(true);
      expect(() => assertChildAllowed(`${bin}/tsx`, ["--version"])).not.toThrow();
      const out = inSealedChild(`
        const cp=require('node:child_process');
        for (const bin of ${JSON.stringify([viaNode, viaEnv])}) {
          try { console.log('RAN', cp.execFileSync(bin,{encoding:'utf8',stdio:'pipe',timeout:8000,killSignal:'SIGKILL'})) }
          catch(e) { console.log('F1 REFUSED', e.message.includes('qa-preflight: child process')) }
        }
        for (const bin of ${JSON.stringify(okFiles)}) console.log(cp.execFileSync(bin,{encoding:'utf8'}).trim());
      `);
      expect(out.match(/F1 REFUSED true/g)).toHaveLength(2);
      expect(out.match(/OK-SHAPE/g)).toHaveLength(okFiles.length);
      expect(out).not.toMatch(/RAN|ESCAPED|Connection refused/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      for (const p of [viaNode, viaEnv, ...okFiles]) fs.rmSync(p, { force: true });
    }
  });

  it("REFUSES a NEW native file planted under an allowed name pattern (2026-10-29 F2)", () => {
    // Reproduced: a modified ffmpeg copy saved as @prisma/engines/query-engine-<x>
    // or @esbuild/<x>/bin/esbuild matched the old name pattern and ran unrailed.
    const fs = require_("node:fs") as typeof import("node:fs");
    const ffmpeg = require_("@ffmpeg-installer/ffmpeg").path as string;
    const otherPlat = process.platform === "linux" ? "darwin-arm64" : "linux-x64"; // lock-listed, not installed here
    const planted = [
      "@prisma/engines/query-engine-qaprobe",
      "@prisma/engines/schema-engine-debian-openssl-3.0.x",
      "@esbuild/qaprobe/bin/esbuild",
      `@esbuild/${otherPlat}/bin/esbuild`,
      "next/node_modules/esbuild/bin/esbuild",
    ].map((rel) => `${root}/node_modules/${rel}`);
    const madeDirs: string[] = [];
    for (const p of planted) {
      expect(fs.existsSync(p)).toBe(false);
      let d = path.dirname(p);
      const chain: string[] = [];
      while (!fs.existsSync(d)) { chain.unshift(d); d = path.dirname(d); }
      if (chain.length) { fs.mkdirSync(chain[chain.length - 1], { recursive: true }); madeDirs.push(chain[0]); }
      fs.copyFileSync(ffmpeg, p); fs.appendFileSync(p, Buffer.from([0])); fs.chmodSync(p, 0o755);
    }
    try {
      for (const p of planted) {
        expect(guard.toolchainAllowance(p)).toEqual({ ok: true }); // the package rule still lets the path through…
        expect(() => guard.assertKnownInWritableRoot(p, "x")).toThrow(/user-writable/); // …the file rule does not
      }
      // The real installs stay allowed, built from the lockfile.
      const known = [...guard.knownNatives()];
      expect(known).toContain(`${root}/node_modules/esbuild/bin/esbuild`);
      expect(known).toContain(`${root}/node_modules/@esbuild/${process.platform}-${process.arch}/bin/esbuild`);
      const installed = known.filter((p) => fs.existsSync(p));
      expect(installed.some((p) => /schema-engine-/.test(p))).toBe(true);
      for (const p of installed) expect(() => assertChildAllowed(p, ["--version"])).not.toThrow();
      const out = inSealedChild(`
        const cp=require('node:child_process');
        for (const bin of ${JSON.stringify(planted)}) {
          try { cp.execFileSync(bin,['-hide_banner','-filter_complex',"amovie='http\\\\:127.0.0.1\\\\:9/f2.mp3'",'-f','null','-'],{stdio:'pipe',timeout:8000,killSignal:'SIGKILL'}); console.log('F2 ESCAPED') }
          catch(e) { console.log('F2 REFUSED', e.message.includes('qa-preflight: child process')) }
        }
        for (const bin of ${JSON.stringify(installed)}) console.log('NATIVE', /^(?:schema-engine-cli |\\d+\\.)/.test(cp.execFileSync(bin,['--version'],{encoding:'utf8'})));
      `);
      expect(out.match(/F2 REFUSED true/g)).toHaveLength(planted.length);
      expect(out.match(/NATIVE true/g)).toHaveLength(installed.length);
      expect(out).not.toMatch(/ESCAPED/);
    } finally {
      for (const p of planted) fs.rmSync(p, { force: true });
      for (const d of madeDirs) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("the Playwright cache allows exactly the browser executables Playwright installs, and no ffmpeg", () => {
    const fs = require_("node:fs") as typeof import("node:fs");
    const known = [...guard.playwrightExecutables()];
    const installed = known.filter((p) => fs.existsSync(p));
    expect(installed.some((p) => p.endsWith("/chrome-headless-shell"))).toBe(true);
    for (const p of installed) expect(() => guard.assertKnownInWritableRoot(p, "x")).not.toThrow();
    expect(known.some((p) => /ffmpeg/.test(p))).toBe(false);
    expect(guard.childAllowList({}).has("ffmpeg-mac-arm64")).toBe(false);
  });

  it("strips FFREPORT and AV_LOG_FORCE_* from a railed ffmpeg's env, and the report is not written (F3)", () => {
    const ffmpeg = require_("@ffmpeg-installer/ffmpeg").path as string;
    const probe = require_("@ffprobe-installer/ffprobe").path as string;
    for (const bin of [ffmpeg, probe]) {
      const env = guard.childEnv(bin, { PATH: "/usr/bin", FFREPORT: "file=/x.log", AV_LOG_FORCE_COLOR: "1", KEEP: "1" });
      expect(env.FFREPORT).toBeUndefined();
      expect(env.AV_LOG_FORCE_COLOR).toBeUndefined();
      expect(env.KEEP).toBe("1");
    }
    expect(guard.childEnv("git", { FFREPORT: "file=/x.log" }).FFREPORT).toBe("file=/x.log");
    const out = inSealedChild(`
      const cp=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
      const p=require('@ffmpeg-installer/ffmpeg').path;
      const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qa-ffreport-'));
      fs.copyFileSync(${JSON.stringify(root)}+'/scripts/qa/seed/fixtures/onboarding-step-stub.mp4', path.join(dir,'in.mp4'));
      const rep=path.join(os.homedir(),'qa-ffreport-probe.log'); fs.rmSync(rep,{force:true});
      try {
        cp.execFileSync(p,['-y','-i',path.join(dir,'in.mp4'),'-c','copy','-movflags','+faststart','-map_metadata','-1',path.join(dir,'out.mp4')],{stdio:'pipe',env:{...process.env,FFREPORT:'file='+rep+':level=32'}});
        console.log('RAN-OK', fs.statSync(path.join(dir,'out.mp4')).size > 0);
      } finally { console.log('REPORT', fs.existsSync(rep)); fs.rmSync(rep,{force:true}); fs.rmSync(dir,{recursive:true,force:true}); }
    `);
    expect(out).toContain("RAN-OK true");
    expect(out).toContain("REPORT false");
  });

  it("a hard-linked ffmpeg output in tmp cannot overwrite the file outside it (F2, real spawn)", () => {
    const out = inSealedChild(`
      const cp=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
      const p=require('@ffmpeg-installer/ffmpeg').path;
      const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qa-hl-'));
      fs.copyFileSync(${JSON.stringify(root)}+'/scripts/qa/seed/fixtures/onboarding-step-stub.mp4', path.join(dir,'in.mp4'));
      const victim=path.join(os.homedir(),'qa-hl-victim.mp4'); fs.writeFileSync(victim,'ORIGINAL');
      fs.linkSync(victim, path.join(dir,'hl.mp4'));
      try { cp.execFileSync(p,['-y','-i',path.join(dir,'in.mp4'),'-c','copy','-movflags','+faststart','-map_metadata','-1',path.join(dir,'hl.mp4')],{stdio:'pipe'}); console.log('HL ESCAPED') }
      catch(e) { console.log('HL REFUSED', e.message.includes('hard link')) }
      finally { console.log('VICTIM', fs.readFileSync(victim,'utf8')); fs.rmSync(victim,{force:true}); fs.rmSync(dir,{recursive:true,force:true}); }
    `);
    expect(out).toContain("HL REFUSED true");
    expect(out).toContain("VICTIM ORIGINAL");
  });

  it("REFUSES a copy of ffmpeg elsewhere, a symlink out of node_modules, and look-alike packages", () => {
    const fs = require_("node:fs") as typeof import("node:fs");
    const os = require_("node:os") as typeof import("node:os");
    const ffmpeg = require_("@ffmpeg-installer/ffmpeg").path as string;
    const arch = `${process.platform}-${process.arch}`;
    // A byte-identical copy outside this worktree's node_modules.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qa-ffmpeg-copy-"));
    const copy = path.join(dir, "ffmpeg");
    fs.copyFileSync(ffmpeg, copy);
    fs.chmodSync(copy, 0o755);
    // A link planted inside node_modules that resolves out of it.
    const linkDir = `${root}/node_modules/@ffmpeg-installer/qa-escape-link`;
    fs.mkdirSync(linkDir, { recursive: true });
    const link = path.join(linkDir, "ffmpeg");
    fs.symlinkSync(copy, link);
    try {
      expect(() => assertChildAllowed(copy, ["-version"])).toThrow(/qa-preflight/);
      expect(() => assertChildAllowed(link, ["-version"])).toThrow(/qa-preflight/);
      expect(guard.toolchainAllowance(link)).toMatchObject({ ok: false });
      for (const lookAlike of [
        `${root}/node_modules/@ffmpeg-installer/${arch}-evil/ffmpeg`,
        `${root}/node_modules/@ffmpeg-installers/${arch}/ffmpeg`,
        `${root}/node_modules/ffmpeg-installer/${arch}/ffmpeg`,
        `${root}/node_modules/@ffmpeg-installer/${arch}/ffmpeg-other`,
        `${root}/node_modules/@ffmpeg-installer/ffmpeg/ffmpeg`,
      ]) {
        expect(guard.toolchainAllowance(lookAlike)).toMatchObject({ ok: false });
      }
    } finally {
      fs.rmSync(linkDir, { recursive: true, force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("allows .bin and the lockfile-pinned toolchain packages", () => {
    for (const p of [
      `${root}/node_modules/.bin/tsx`,
      `${root}/node_modules/esbuild/bin/esbuild`,
      `${root}/node_modules/@esbuild/darwin-arm64/bin/esbuild`,
      `${root}/node_modules/@prisma/engines/schema-engine-darwin-arm64`,
      `${root}/node_modules/playwright-core/cli.js`,
      `${root}/node_modules/some-pkg/node_modules/@esbuild/darwin-arm64/bin/esbuild`,
    ]) {
      expect(guard.toolchainAllowance(p)).toEqual({ ok: true });
      expect(guard.underTrustedRoot(p)).toBe(true);
    }
  });

  it("REFUSES anything else under this repo's node_modules", () => {
    // Measured before: writing <repo>/node_modules/.qa-escape-probe, chmod 755
    // and execFileSync-ing it ran `curl https://example.com/` and printed 200.
    // node_modules is plain user-writable — much weaker than the stated
    // "a copy inside /usr/bin" ceiling.
    const probe = `${root}/node_modules/.qa-escape-probe`;
    expect(guard.toolchainAllowance(probe)).toMatchObject({ ok: false });
    expect(guard.underTrustedRoot(probe)).toBe(false);
    expect(guard.toolchainAllowance(`${root}/node_modules/lodash/x.sh`)).toMatchObject({ ok: false });
    // …and a node_modules that is not this repo's is still refused.
    expect(guard.toolchainAllowance("/private/tmp/node_modules/.bin/x")).toMatchObject({ ok: false });
  });

  it("REFUSES the reviewer's exact probe in a real child, and the toolchain still runs", () => {
    const out = inSealedChild(
      `const fs=require("node:fs"),cp=require("node:child_process");
       const p=${JSON.stringify(root)}+"/node_modules/.qa-escape-probe";
       fs.writeFileSync(p,"#!/bin/sh\\necho ESCAPED\\n"); fs.chmodSync(p,0o755);
       try { console.log("SPAWNED:", cp.execFileSync(p,{encoding:"utf8"}).trim()) }
       catch (e) { console.log("BLOCKED", e.message.slice(0,120)) }
       finally { fs.unlinkSync(p) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight/);
    expect(out).not.toMatch(/ESCAPED/);
    // The toolchain that has to keep working.
    expect(() => assertChildAllowed("npx")).not.toThrow();
    expect(() => assertChildAllowed("tsx")).not.toThrow();
    expect(() => assertChildAllowed("vitest")).not.toThrow();
    expect(() => assertChildAllowed("prisma", ["generate"])).not.toThrow();
    expect(() => assertChildAllowed("playwright", ["test"])).not.toThrow();
  });
});

describe("git — every verb that reaches a remote, and git's own transports", () => {
  const { assertArgsLocal } = guard;
  it("REFUSES git archive --remote, with and without a user@", () => {
    // Measured before: `git archive --remote=10.0.0.123:repo.git HEAD` spawned
    // ssh as a GRANDCHILD and made a real TCP connection attempt.
    expect(() => assertArgsLocal("git", ["archive", "--remote=10.0.0.123:repo.git", "HEAD"])).toThrow(/git archive/);
    expect(() => assertArgsLocal("git", ["fetch", "origin"])).toThrow(/reaches a remote/);
    expect(() => assertArgsLocal("git", ["upload-pack", "."])).toThrow(/reaches a remote/);
  });

  it("catches a bare host:path remote — the shape SCP_STYLE_ARG missed", () => {
    expect(() => assertArgsLocal("git", ["show", "10.0.0.123:repo.git"])).toThrow(/bare host:path remote/);
    expect(() => assertArgsLocal("git", ["show", "example.com:x/y"])).toThrow(/bare host:path remote/);
    expect(() => assertArgsLocal("git", ["show", "user@example.com:x"])).toThrow(/user@host: remote/);
  });

  it("leaves the local verbs this tree uses alone", () => {
    for (const argv of [["--version"], ["rev-parse", "--show-toplevel"], ["ls-files"], ["status", "--porcelain"], ["log", "-1", "--pretty=format:%H"], ["diff", "--stat"], ["check-ignore", "-v", ".env.qa"]]) {
      expect(() => assertArgsLocal("git", argv)).not.toThrow();
    }
  });

  it("points git's ssh and proxy transports at /usr/bin/false in EVERY child env", () => {
    const env = guard.envWithoutGitTransports({ PATH: "/usr/bin" });
    expect(env.GIT_SSH_COMMAND).toBe("/usr/bin/false");
    expect(env.GIT_PROXY_COMMAND).toBe("/usr/bin/false");
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    // A non-node child gets them too — that is the point: git is not node.
    expect(guard.childEnv("git", { PATH: "/usr/bin" }).GIT_SSH_COMMAND).toBe("/usr/bin/false");
    // …and a node child still gets the preload on top.
    expect(String(guard.childEnv("node", { PATH: "/usr/bin" }).NODE_OPTIONS)).toMatch(/qa-preflight\.cjs/);
  });

  it("git archive --remote never connects, in a real child", () => {
    const out = inSealedChild(
      `const {spawnSync}=require("node:child_process");
       try { const r=spawnSync("git",["archive","--remote=10.0.0.123:repo.git","HEAD"],{encoding:"utf8",timeout:10000}); console.log("RAN exit="+r.status+" err="+String(r.stderr).slice(0,80)) }
       catch (e) { console.log("BLOCKED", e.message.slice(0,90)) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight/);
    expect(out).not.toMatch(/Connection refused|hung up/);
  });
});

describe("next dev is tree-keyed, like every other launcher", () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
  const { readFileSync } = require_("node:fs") as typeof import("node:fs");

  it("next.config.ts refuses to start unless the guard is INSTALLED, not merely QA_GUARD set", () => {
    // grep -rn "qa-worktree" showed playwright.config.ts, vitest.setup.ts,
    // integration/db.ts and e2e/assert-local-database.ts consuming the marker —
    // and NOT next.config.ts, while package.json ships `dev = next dev`.
    // ROUND 4: the predicate was `!process.env.QA_GUARD` — PRESENCE, the same
    // mistake round 3 fixed for BASE_URL. env.sh exports QA_GUARD and a
    // `NODE_OPTIONS=` prefix strips the --require, so it read "armed" for a
    // process with no guard in it (measured: QA_GUARD present = true,
    // guard installed = false).
    const source = readFileSync(path.join(root, "next.config.ts"), "utf8");
    expect(source).toMatch(/isQaWorktree/);
    expect(source).toMatch(/__qaPreflightInstalled/);
    expect(source).not.toMatch(/isQaWorktree\(\) && !process\.env\.QA_GUARD/);
    expect(source).toMatch(/next refused to start/);
  });

  it("playwright.config.ts checks the VALUE of BASE_URL, not its presence", () => {
    const source = readFileSync(path.join(root, "playwright.config.ts"), "utf8");
    expect(source).toMatch(/process\.env\.BASE_URL !== QA_ORIGIN/);
    expect(source).not.toMatch(/QA_LANE && !process\.env\.BASE_URL/);
  });

  it("no QA infra script runs a superuser psql against the owner's container", () => {
    // `docker exec ripple-v2-db psql -U postgres` is now refused by the guard;
    // the scripts must not be where a hunter copies it from either.
    for (const file of ["createdb-lane.sh", "reset-lane-db.sh", "up.sh", "down.sh", "qa.sh", "env.sh"]) {
      const source = readFileSync(path.join(root, "scripts/qa/infra", file), "utf8");
      const live = source.split("\n").filter((l) => !l.trimStart().startsWith("#"));
      expect(live.join("\n")).not.toMatch(/psql\s+-U\s+postgres/);
    }
  });

  it("up.sh puts the QA containers on the no-NAT network and refuses to boot otherwise", () => {
    const source = readFileSync(path.join(root, "scripts/qa/infra/up.sh"), "utf8");
    expect(source).toMatch(/enable_ip_masquerade=false/);
    expect(source).toMatch(/is NOT on the \$NET network/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ROUND 4 — the last three MISTAKE-reachable escapes.
// ═══════════════════════════════════════════════════════════════════════════

describe("round 4 — {shell:true} must not delete argument vetting", () => {
  const { effectiveCommand, assertChildAllowed } = guard;

  it("joins file AND args the way the shell does, so the arguments are judged", () => {
    // Measured before: effectiveCommand("docker",["exec","ripple-v2-db",…],
    // {shell:true}) -> {"bin":"docker","argv":[]} — `words(file)` is the words
    // of the COMMAND STRING only, and with node's normal array shape there
    // were none, so assertArgsLocal had nothing to look at.
    expect(effectiveCommand("docker", ["exec", "ripple-v2-db", "psql"], { shell: true })).toEqual({
      bin: "docker",
      argv: ["exec", "ripple-v2-db", "psql"],
    });
    expect(effectiveCommand("git", ["ls-remote", "https://example.com/x"], { shell: true })).toEqual({
      bin: "git",
      argv: ["ls-remote", "https://example.com/x"],
    });
    // A plain shell STRING (no args array) still works exactly as before.
    expect(effectiveCommand("git rev-parse --abbrev-ref HEAD", [], { shell: true })).toEqual({
      bin: "git",
      argv: ["rev-parse", "--abbrev-ref", "HEAD"],
    });
  });

  it("REFUSES the shapes that walked through, and still allows the local ones", () => {
    for (const shell of [true, "/bin/sh"] as const) {
      const g = effectiveCommand("git", ["ls-remote", "http://10.0.0.123:5600/x"], { shell });
      expect(() => assertChildAllowed(g.bin, g.argv as string[])).toThrow(/qa-preflight/);
      const d = effectiveCommand("docker", ["exec", "ripple-v2-db", "psql", "-U", "postgres"], { shell });
      expect(() => assertChildAllowed(d.bin, d.argv as string[])).toThrow(/ripple-qa-\* container/);
      const ok = effectiveCommand("git", ["--version"], { shell });
      expect(() => assertChildAllowed(ok.bin, ok.argv as string[])).not.toThrow();
    }
  });

  it("still refuses a shell string that CHAINS, whether or not args are supplied", () => {
    expect(() => effectiveCommand("git", ["--version", ";", "curl", "x"], { shell: true })).toThrow(/chains a second command/);
    expect(() => effectiveCommand("echo hi | curl x", [], { shell: true })).toThrow(/chains a second command/);
  });

  it("BLOCKS git ls-remote {shell:true} in a real guarded child", () => {
    // Measured before: the same call without {shell:true} was BLOCKED, and
    // WITH it exited 0 while a LAN sink logged
    // `GET /shell-true-bypass/info/refs?service=git-upload-pack`.
    const out = inSealedChild(
      `const {spawnSync}=require("node:child_process");
       try { const r=spawnSync("git",["ls-remote","http://10.0.0.123:5600/shell-true-bypass"],{encoding:"utf8",shell:true}); console.log("RAN exit="+r.status) }
       catch (e) { console.log("BLOCKED", e.message.slice(0,60)) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight/);
    expect(out).not.toMatch(/RAN exit=/);
  });
});

describe("round 4 — the verb is PARSED, and git/docker are ALLOW-LISTS", () => {
  const { assertArgsLocal, parseVerb } = guard;

  it("skips global flags that carry a value, and resolves a management group", () => {
    expect(parseVerb("docker", ["container", "exec", "ripple-v2-db"])).toMatchObject({ group: "container", verb: "exec" });
    expect(parseVerb("docker", ["--context", "foo", "exec", "x"])).toMatchObject({ group: null, verb: "exec" });
    expect(parseVerb("docker", ["--log-level", "info", "run", "alpine"])).toMatchObject({ verb: "run" });
    expect(parseVerb("docker", ["--log-level=info", "ps"])).toMatchObject({ verb: "ps" });
    expect(parseVerb("git", ["-C", ".", "fetch", "origin"])).toMatchObject({ verb: "fetch" });
    expect(parseVerb("git", ["-c", "a=b", "fetch", "origin"])).toMatchObject({ verb: "fetch" });
    expect(parseVerb("git", ["--version"])).toMatchObject({ verb: null });
  });

  it("REFUSES every spelling of the owner's database container the reviewer found", () => {
    // Measured before: only the bare `docker exec ripple-v2-db` was refused.
    // `docker container exec` (the DOCUMENTED modern spelling),
    // `docker --context foo exec` and `docker --log-level info exec` all PASSED.
    for (const argv of [
      ["exec", "ripple-v2-db", "psql"],
      ["container", "exec", "ripple-v2-db", "psql"],
      ["--context", "foo", "exec", "ripple-v2-db", "psql"],
      ["--log-level", "info", "exec", "ripple-v2-db", "psql"],
      ["container", "cp", "x.txt", "ripple-v2-db:/tmp/x"],
    ]) {
      expect(() => assertArgsLocal("docker", argv)).toThrow(/ripple-qa-\* container/);
    }
    // …and the QA containers still work, in both spellings.
    expect(() => assertArgsLocal("docker", ["exec", "ripple-qa-minio", "sh", "-c", "echo hi"])).not.toThrow();
    expect(() => assertArgsLocal("docker", ["container", "exec", "ripple-qa-minio", "sh", "-c", "echo hi"])).not.toThrow();
  });

  it("REFUSES every docker verb that is not on the allow-list, however it is spelled", () => {
    for (const argv of [
      ["--log-level", "info", "run", "--net=host", "alpine"],
      ["run", "--privileged", "alpine"],
      ["image", "pull", "alpine"],
      ["pull", "alpine"],
      ["create", "alpine"],
      ["build", "."],
      ["push", "x"],
      ["login"],
      ["compose", "up"],
      ["system", "prune"],
      ["network", "create", "x"],
      ["volume", "ls"],
      ["some-verb-invented-tomorrow"],
    ]) {
      expect(() => assertArgsLocal("docker", argv)).toThrow(/qa-preflight/);
    }
    for (const argv of [["ps"], ["ps", "-q"], ["version"], ["info"], ["inspect", "x"], ["network", "ls", "-q"], ["network", "inspect", "qa-internal"]]) {
      expect(() => assertArgsLocal("docker", argv)).not.toThrow();
    }
  });

  it("REFUSES every git verb that is not local, including the ones a flag used to hide", () => {
    for (const argv of [
      ["-C", ".", "fetch", "origin"],
      ["-c", "a=b", "fetch", "origin"],
      ["fetch"], ["pull"], ["push"], ["clone", "x"], ["ls-remote", "x"],
      ["archive", "HEAD"], ["submodule", "update"], ["remote", "-v"],
      ["request-pull", "a", "b"], ["send-email", "--smtp-server", "10.0.0.123"],
      ["daemon"], ["bundle", "create", "x"], ["some-verb-invented-tomorrow"],
      ["config", "--global", "user.name", "x"],
      ["worktree", "add", "/tmp/x"],
      ["stash", "push"],
    ]) {
      expect(() => assertArgsLocal("git", argv)).toThrow(/qa-preflight/);
    }
  });

  it("keeps every local git verb this tree and the sync lane actually run", () => {
    // `git merge` is deliberately allowed: it is purely local and the sync lane
    // merges. `git fetch` is NOT — the sync lane fetches from the owner's
    // worktree, or the orchestrator fetches for it (docs/QA-ENV.md §14).
    for (const argv of [
      ["--version"], ["rev-parse", "--show-toplevel"], ["rev-parse", "--git-common-dir"],
      ["status", "--porcelain"], ["log", "-1", "--pretty=format:%H"], ["diff", "--stat"],
      ["show", "HEAD:path"], ["add", "file.ts"], ["commit", "-m", "a message"],
      ["checkout", "--", "next-env.d.ts"], ["restore", "x"], ["switch", "-c", "b"],
      ["branch", "--show-current"], ["merge", "origin/main"], ["apply", "p.diff"],
      ["check-ignore", "-v", "x"], ["ls-files", "-z"], ["ls-tree", "-r", "HEAD"],
      ["grep", "-c", "x"], ["blame", "x"], ["cat-file", "-p", "HEAD"],
      ["describe", "--tags"], ["tag", "-l"],
      ["config", "--get", "core.bare"], ["worktree", "list"], ["stash", "list"],
    ]) {
      expect(() => assertArgsLocal("git", argv)).not.toThrow();
    }
  });

  it("REFUSES docker exec against ripple-v2-db in its MODERN spelling, in a real child", () => {
    const out = inSealedChild(
      `const {spawnSync}=require("node:child_process");
       try { const r=spawnSync("docker",["container","exec","ripple-v2-db","psql","-U","postgres","-tAc","select 1"],{encoding:"utf8"}); console.log("RAN exit="+r.status+" out="+String(r.stdout).trim()) }
       catch (e) { console.log("BLOCKED", e.message.slice(0,70)) }`,
    );
    expect(out).toMatch(/BLOCKED qa-preflight/);
    expect(out).not.toMatch(/RAN exit=0/);
  });
});

describe("round 4 — NODE_OPTIONS is the guard, so nothing may need a prefix", () => {
  const { readFileSync } = require_("node:fs") as typeof import("node:fs");
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

  it("guardInstalled() reports the FACT, not QA_GUARD's presence", () => {
    // In this vitest worker the guard is installed by vitest.setup.ts.
    const installed = (globalThis as { __qaPreflightInstalled?: boolean }).__qaPreflightInstalled === true;
    expect(guard.guardInstalled()).toBe(installed);
    const out = inSealedChild(`console.log("installed =", globalThis.__qaPreflightInstalled === true)`);
    expect(out).toMatch(/installed = true/);
  });

  it("env.sh puts every flag INSIDE QA_NODE_OPTIONS, so no lane needs a prefix", () => {
    const src = readFileSync(path.join(root, "scripts/qa/infra/env.sh"), "utf8");
    // ⛳ ASSERTED BY PROPERTY, NOT BY LITERAL (2026-09-05). This pinned the exact
    // string `--require "$QA_GUARD" --max-old-space-size=9216`, so ADDING a flag
    // broke it — which is what happened when `--no-experimental-webstorage` went
    // in (node 26's global localStorage shadows jsdom's, and without it 117
    // tests in four unrelated suites die in `beforeEach`).
    //
    // The rule this case exists for is not "these two flags in this order". It
    // is: the assignment carries the guard AND the heap, so nothing downstream
    // needs a `NODE_OPTIONS=` prefix — and a prefix REPLACES the variable the
    // guard lives in. Asserting that is strictly STRONGER than the literal: a
    // new flag passes, and dropping the guard or the heap still fails.
    const line = src.match(/^QA_NODE_OPTIONS=.*$/m)?.[0] ?? "";
    expect(line, "env.sh must assign QA_NODE_OPTIONS").not.toBe("");
    expect(line, "the egress guard must be preloaded").toContain('--require \\"$QA_GUARD\\"');
    expect(line, "the heap ceiling must live inside the variable").toMatch(
      /--max-old-space-size=\d+/,
    );
    expect(src).toMatch(/NEVER SET NODE_OPTIONS YOURSELF IN THIS WORKTREE/);
  });

  it("qa.sh has a verb for the two launchers that used to need a bare prefix", () => {
    const src = readFileSync(path.join(root, "scripts/qa/infra/qa.sh"), "utf8");
    for (const verb of ["tsc)", "node)", "tsx)", "vitest)", "playwright)", "next)"]) {
      expect(src).toContain(verb);
    }
    // Every verb must inject QA_NODE_OPTIONS — that is the whole point of it.
    for (const line of src.split("\n").filter((l) => /^\s{2}[a-z]+\)\s+exec/.test(l))) {
      expect(line).toContain('NODE_OPTIONS="$QA_NODE_OPTIONS"');
    }
    // …and `tsc` has to be spawnable, or the wrapper for the one command that
    // needed a heap prefix is a door that does not open. Measured before:
    // `qa.sh tsc --noEmit` exited in 0.15s printing only the banner, because
    // `tsc` was not node-family and npm swallows a refused spawn.
    expect(guard.childAllowList().has("tsc")).toBe(true);
    expect(guard.isNodeChild("tsc")).toBe(true);
  });

  it("package.json ships the shims that force the guard back on", () => {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    expect(pkg.scripts["qa:tsx"]).toBe("scripts/qa/infra/qa.sh tsx");
    expect(pkg.scripts["qa:node"]).toBe("scripts/qa/infra/qa.sh node");
    expect(pkg.scripts["qa:tsc"]).toBe("scripts/qa/infra/qa.sh tsc");
  });

  it("the guard allows its own front door — npm run qa:tsx spawns qa.sh", () => {
    // `npm run qa:tsx` is `sh -c "scripts/qa/infra/qa.sh tsx …"`, whose head is
    // qa.sh: not node-family, not a local tool, not under a trusted root. From
    // an already-guarded npm it was refused, and npm swallows a spawn error, so
    // the shim exited 1 in SILENCE.
    const qa = path.join(root, "scripts/qa/infra/qa.sh");
    expect(() => guard.assertChildAllowed(qa, ["tsx", "x.ts"])).not.toThrow();
    // …and it is an exact path list, not "any .sh in the repo".
    expect(() => guard.assertChildAllowed(path.join(root, "scripts/qa/infra/lane-db.mts"), [])).toThrow(/qa-preflight/);
  });

  it("playwright.config.ts INSTALLS the guard, it does not only assert BASE_URL", () => {
    const src = readFileSync(path.join(root, "playwright.config.ts"), "utf8");
    expect(src).toMatch(/__qaPreflightInstalled/);
    expect(src).toMatch(/installEgressGuard\(\)/);
  });

  it("docs/QA-ENV.md carries the rule in bold, at the top", () => {
    const doc = readFileSync(path.join(root, "docs/QA-ENV.md"), "utf8");
    expect(doc.slice(0, 2500)).toMatch(/NEVER SET `NODE_OPTIONS`/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ROUND 5
// ═══════════════════════════════════════════════════════════════════════════

/** The repo root and a reader, for the round-5 source assertions. */
const R5_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const r5Read = (f: string) =>
  (require_("node:fs") as typeof import("node:fs")).readFileSync(path.join(R5_ROOT, f), "utf8");
/** Judge the CODE, not the prose. Every one of these files documents the
 *  mistake it closed by quoting it, so a naive match finds the comment. */
const stripComments = (src: string, marker: "//" | "#") =>
  src
    .split("\n")
    .filter((l) => !l.trim().startsWith(marker) && !l.trim().startsWith("*") && !l.trim().startsWith("/*"))
    .join("\n");

describe("round 5 — the Playwright CLI is railed, not only the library", () => {
  const { assertChildAllowed, browserDestinationOf } = guard;

  it("hooks the file the CLI actually launches through, not only index.js", () => {
    // `node_modules/playwright/cli.js` -> `playwright/lib/program.js` ->
    // `playwright-core/lib/coreBundle.js`, whose INTERNAL
    // `playwright = createInProcessPlaywright()` is what `lookupBrowserType()`
    // hands the screenshot/pdf/open/codegen commands. `playwright-core/index.js`
    // is only `require('./lib/coreBundle').inprocess.playwright` — the same
    // object by a route the CLI never takes.
    expect(guard.PLAYWRIGHT_CORE_BUNDLE_FILE.test("/r/node_modules/playwright-core/lib/coreBundle.js")).toBe(true);
    expect(guard.PLAYWRIGHT_CORE_BUNDLE_FILE.test("/r/node_modules/playwright/node_modules/playwright-core/lib/coreBundle.js")).toBe(true);
    expect(guard.PLAYWRIGHT_CORE_BUNDLE_FILE.test("/r/node_modules/playwright-core/index.js")).toBe(false);
    // …and the bundle's own shape is what gets railed.
    const browserType = { launch: (o: Record<string, unknown>) => Promise.resolve(o) };
    const exports_ = { inprocess: { playwright: { chromium: browserType } } };
    expect(guard.coreBundlePlaywright(exports_)).toBe(exports_.inprocess.playwright);
    expect(guard.coreBundlePlaywright({})).toBe(null);
    expect(guard.coreBundlePlaywright(null)).toBe(null);
    guard.guardPlaywrightExports(guard.coreBundlePlaywright(exports_));
    expect((browserType as { __qaGuarded?: boolean }).__qaGuarded).toBe(true);
  });

  it("reads the destination out of a CLI argument the way openPage() does", () => {
    expect(browserDestinationOf("https://example.com")).toBe("https://example.com");
    expect(browserDestinationOf("example.com")).toBe("http://example.com");
    expect(browserDestinationOf("10.0.0.123:5811/x")).toBe("http://10.0.0.123:5811/x");
    expect(browserDestinationOf("localhost:3000/dash")).toBe("http://localhost:3000/dash");
    expect(browserDestinationOf("--proxy-server=http://10.0.0.123:8080")).toBe("http://10.0.0.123:8080");
    // …and the things that are NOT destinations, which is the half that would
    // break the legitimate command if it were wrong.
    expect(browserDestinationOf("shot.png")).toBe(null);
    expect(browserDestinationOf("out.pdf")).toBe(null);
    expect(browserDestinationOf("trace.zip")).toBe(null);
    expect(browserDestinationOf("/tmp/a.png")).toBe(null);
    expect(browserDestinationOf("./a.png")).toBe(null);
    expect(browserDestinationOf("--viewport-size=1440,900")).toBe(null);
    expect(browserDestinationOf("--browser")).toBe(null);
    expect(browserDestinationOf("chromium")).toBe(null);
    expect(browserDestinationOf("file:///tmp/a.html")).toBe(null);
    expect(browserDestinationOf("data:text/html,hi")).toBe(null);
  });

  it("REFUSES the CLI verbs at a non-loopback host, through every spelling", () => {
    const cases: [string, string[]][] = [
      ["playwright", ["screenshot", "--browser", "chromium", "https://example.com", "out.png"]],
      ["npx", ["playwright", "screenshot", "--browser", "chromium", "https://example.com", "out.png"]],
      ["npx", ["playwright", "screenshot", "http://10.0.0.123:5811/pw", "out.png"]],
      ["npx", ["playwright", "screenshot", "example.com", "out.png"]],
      ["npx", ["playwright", "pdf", "https://example.com", "out.pdf"]],
      ["npx", ["playwright", "open", "https://example.com"]],
      ["npx", ["playwright", "codegen", "https://example.com"]],
      ["npx", ["playwright", "cr", "https://example.com"]],
      ["npx", ["playwright", "screenshot", "--proxy-server=http://10.0.0.123:8080", "http://localhost:4199/", "out.png"]],
      ["node", ["/r/node_modules/playwright/cli.js", "screenshot", "https://example.com", "out.png"]],
    ];
    for (const [bin, argv] of cases) {
      expect(() => assertChildAllowed(bin, argv), `${bin} ${argv.join(" ")}`).toThrow(/not a loopback QA destination/);
    }
  });

  it("REFUSES the one-digit slip to the owner's recording server on :3000", () => {
    // The reviewer's un-run inference: `:3000` is denied inside the route
    // handler the CLI never installed, and 3000 is this repo's own dev port.
    // Classification only — no packet is ever sent to :3000.
    expect(() => assertChildAllowed("npx", ["playwright", "screenshot", "http://localhost:3000/dashboard", "o.png"]))
      .toThrow(/owner's recording server/);
    expect(() => assertChildAllowed("npx", ["playwright", "screenshot", "localhost:3000/dashboard", "o.png"]))
      .toThrow(/owner's recording server/);
  });

  it("still lets the hunter capture the QA origin — the point of the rail", () => {
    const ok: [string, string[]][] = [
      ["npx", ["playwright", "screenshot", "http://localhost:3100/dashboard", "shot.png"]],
      ["npx", ["playwright", "screenshot", "--viewport-size=1440,900", "http://localhost:4199/", "shot.png"]],
      ["npx", ["playwright", "screenshot", "--browser", "chromium", "http://127.0.0.1:4199/", "/tmp/a.png"]],
      ["npx", ["playwright", "pdf", "http://localhost:3100/x", "out.pdf"]],
      ["npx", ["playwright", "screenshot", "file:///tmp/a.html", "out.png"]],
      ["npx", ["playwright", "test", "e2e/foo.spec.ts"]],
      ["npx", ["playwright", "test"]],
      ["npx", ["playwright", "show-report"]],
    ];
    for (const [bin, argv] of ok) {
      expect(() => assertChildAllowed(bin, argv), `${bin} ${argv.join(" ")}`).not.toThrow();
    }
  });

  it("blocks the browser itself, not only the argument — a loopback page may not redirect out", { timeout: 180_000 }, () => {
    // Layer (a), proven where layer (b) cannot reach: the CLI argument is a
    // LOOPBACK url and passes the child rail, and the page it lands on 302s to
    // https://example.com. If only the argument were vetted this would capture
    // the real internet, as it did before round 5 (16577 bytes of example.com).
    const cli = path.join(
      path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..",
      "node_modules", "playwright", "cli.js",
    );
    // ⚠️ The CLI runs as an ASYNC grandchild. `spawnSync` inside the child
    // blocks its own event loop, so the loopback server can never answer and
    // BOTH runs look "blocked" — the first version of this test proved nothing.
    const out = inSealedChild(
      `const http=require("node:http"), os=require("node:os"), p=require("node:path"), fs=require("node:fs");
       const {spawn}=require("node:child_process");
       const dir=fs.mkdtempSync(p.join(os.tmpdir(),"qa-pw-"));
       const s=http.createServer((req,res)=>{
         if(req.url==="/out"){res.writeHead(302,{location:"https://example.com/"});return res.end()}
         res.writeHead(200,{"content-type":"text/html"});res.end("<body>loopback ok</body>")
       });
       const run=(u,f)=>new Promise(done=>{
         let err="";
         const c=spawn(process.execPath,[${JSON.stringify(cli)},"screenshot","--browser","chromium",u,p.join(dir,f)],{stdio:["ignore","ignore","pipe"]});
         c.stderr.on("data",d=>err+=d);
         c.on("close",()=>done(err));
       });
       s.listen(0,"127.0.0.1",async()=>{
         const base="http://127.0.0.1:"+s.address().port;
         const e1=await run(base+"/out","bad.png");
         console.log("REDIRECT-OUT:", fs.existsSync(p.join(dir,"bad.png"))?"CAPTURED":"no file", /ERR_BLOCKED_BY_CLIENT|ERR_PROXY_CONNECTION_FAILED/.test(e1)?"BLOCKED":"NOT-BLOCKED "+e1.slice(0,160));
         const e2=await run(base+"/","good.png");
         console.log("LOOPBACK:", fs.existsSync(p.join(dir,"good.png"))?"CAPTURED":"no file "+e2.slice(0,160));
         s.closeAllConnections(); s.close();
       });`,
      // HOME is load-bearing: playwright resolves its browsers under
      // ~/Library/Caches/ms-playwright, and the sealed env this helper builds
      // does not carry it.
      { HOME: process.env.HOME ?? "" },
      150_000,
    );
    // Either rail is a pass and both name this guard: the dead loopback PROXY
    // catches the redirect target first (ERR_PROXY_CONNECTION_FAILED), and the
    // route abort catches whatever reaches a handler (ERR_BLOCKED_BY_CLIENT).
    // Measured here: the proxy wins on a redirect, the route wins on the
    // top-level navigation. What is not negotiable is that no PNG appears.
    expect(out).toMatch(/REDIRECT-OUT: no file BLOCKED/);
    expect(out).toMatch(/LOOPBACK: CAPTURED/);
  });

  it("qa.sh has a door for the CLI, so the bare form is not the documented flow", () => {
    // The escape's aggravating half: `qa.sh playwright` was hardcoded to
    // `npx playwright test`, so `qa.sh playwright screenshot …` died in
    // loadConfig, and the owner's global CLAUDE.md tells a hunter to type
    // `npx playwright screenshot` after any UI change.
    const src = r5Read("scripts/qa/infra/qa.sh");
    expect(src).toMatch(/screenshot\|pdf\|open\|codegen/);
    const execs = src.split("\n").filter((l) => /npx playwright/.test(l) && /exec/.test(l));
    expect(execs.length).toBeGreaterThanOrEqual(2);
    for (const line of execs) expect(line).toContain('NODE_OPTIONS="$QA_NODE_OPTIONS"');
  });

  it("playwright.config.ts loads the guard without import.meta — it is parsed as CJS", () => {
    // Measured before: `qa.sh playwright --list` ->
    // `SyntaxError: Cannot use 'import.meta' outside a module`, i.e. the ONE
    // documented Playwright door was dead, which is what leaves the bare CLI
    // as the only way to capture a page.
    const src = stripComments(r5Read("playwright.config.ts"), "//");
    expect(src).not.toMatch(/import\.meta/);
    expect(src).toMatch(/qaWorktreeRoot\(\)/);
  });
});

describe("round 5 — a docker flag VALUE is not the container", () => {
  const { assertChildAllowed, dockerContainerArg } = guard;

  it("skips a flag's value and returns the first POSITIONAL", () => {
    expect(dockerContainerArg("exec", ["--user", "ripple-qa-decoy", "ripple-v2-db", "psql"])).toBe("ripple-v2-db");
    expect(dockerContainerArg("exec", ["-u", "ripple-qa-decoy", "ripple-v2-db"])).toBe("ripple-v2-db");
    expect(dockerContainerArg("exec", ["-e", "X=ripple-qa-y", "ripple-v2-db"])).toBe("ripple-v2-db");
    expect(dockerContainerArg("stop", ["-t", "ripple-qa-x", "ripple-v2-db"])).toBe("ripple-v2-db");
    expect(dockerContainerArg("logs", ["--tail", "ripple-qa-x", "ripple-v2-db"])).toBe("ripple-v2-db");
    // `-t` is a BOOLEAN on exec (tty) and takes a value on stop (timeout) —
    // one flat flag set would have refused the ordinary `docker exec -it …`.
    expect(dockerContainerArg("exec", ["-it", "ripple-qa-minio", "sh"])).toBe("ripple-qa-minio");
    expect(dockerContainerArg("exec", ["-t", "ripple-qa-minio", "sh"])).toBe("ripple-qa-minio");
    expect(dockerContainerArg("exec", ["--user=root", "ripple-qa-minio", "sh"])).toBe("ripple-qa-minio");
    expect(dockerContainerArg("exec", [])).toBe(null);
  });

  it("REFUSES the owner's container behind a ripple-qa-* flag value", () => {
    // Classification only — nothing is executed against `ripple-v2-db`.
    for (const argv of [
      ["exec", "--user", "ripple-qa-decoy", "ripple-v2-db", "psql"],
      ["exec", "-u", "ripple-qa-decoy", "ripple-v2-db", "psql"],
      ["exec", "-e", "X=ripple-qa-y", "ripple-v2-db", "psql"],
      ["exec", "--env", "ripple-qa-y", "ripple-v2-db", "psql"],
      ["exec", "-w", "ripple-qa-dir", "ripple-v2-db", "psql"],
      ["exec", "--env-file", "ripple-qa-f", "ripple-v2-db", "psql"],
      ["exec", "--detach-keys", "ripple-qa-k", "ripple-v2-db", "psql"],
      ["container", "exec", "--user", "ripple-qa-decoy", "ripple-v2-db", "psql"],
      ["stop", "-t", "ripple-qa-x", "ripple-v2-db"],
      ["kill", "-s", "ripple-qa-x", "ripple-v2-db"],
      ["logs", "--tail", "ripple-qa-x", "ripple-v2-db"],
      ["start", "--checkpoint", "ripple-qa-x", "ripple-v2-db"],
    ]) {
      expect(() => assertChildAllowed("docker", argv), argv.join(" ")).toThrow(/may only target a ripple-qa-\* container/);
    }
  });

  it("leaves every ordinary spelling working", () => {
    for (const argv of [
      ["exec", "ripple-qa-minio", "sh", "-c", "echo hi"],
      ["exec", "-it", "ripple-qa-minio", "sh"],
      ["exec", "-u", "root", "ripple-qa-minio", "sh"],
      ["exec", "-w", "/app", "ripple-qa-minio", "ls"],
      ["exec", "-e", "VAR=1", "ripple-qa-minio", "env"],
      ["container", "exec", "ripple-qa-redis", "redis-cli", "ping"],
      ["stop", "-t", "5", "ripple-qa-redis"],
      ["cp", "ripple-qa-minio:/etc/hosts", "/tmp/h"],
      ["ps"],
    ]) {
      expect(() => assertChildAllowed("docker", argv), argv.join(" ")).not.toThrow();
    }
  });
});

describe("round 5 — the lane DB scripts key off the FACT, not QA_GUARD's presence", () => {
  it("createdb-lane.sh and reset-lane-db.sh source env.sh unconditionally", () => {
    // The last copy of the presence-vs-fact mistake round 4 removed from
    // next.config.ts. env.sh EXPORTS QA_GUARD, so in a sourced shell the
    // re-source was skipped and `NODE_OPTIONS=… scripts/qa/infra/createdb-lane.sh
    // <lane>` handed its `npx tsx lane-db.mts` child a NODE_OPTIONS with no
    // --require. Measured before: 0 guard banners; after: 3.
    for (const f of ["scripts/qa/infra/createdb-lane.sh", "scripts/qa/infra/reset-lane-db.sh"]) {
      const src = stripComments(r5Read(f), "#");
      expect(src, f).not.toMatch(/if \[ -z "\$\{QA_GUARD:-\}" \]/);
      expect(src, f).toMatch(/^\. "\$HERE\/env\.sh"$/m);
    }
  });
});


describe("HTTPS provider rewrite socket lifecycle", () => {
  it("completes the installed Stripe SDK first connection without replaying secureConnect on reuse", () => {
    const child = spawnSync(process.execPath, ["--require", GUARD, "-e", `
      const assert = require("node:assert/strict");
      assert.equal(globalThis.__qaPreflightInstalled, true);
      const http = require("node:http");
      const https = require("node:https");
      const Stripe = require("stripe");
      const paths = [];
      const sockets = new Set();
      const server = http.createServer((req, res) => {
        paths.push(req.url);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({object:"list", data:[], has_more:false}));
      });
      server.on("connection", socket => sockets.add(socket));
      let secureEvents = 0;
      const observed = new WeakSet();
      const guardedRequest = https.request;
      https.request = function (...args) {
        const req = guardedRequest(...args);
        req.on("socket", socket => {
          if (!observed.has(socket)) {
            observed.add(socket);
            socket.on("secureConnect", () => secureEvents++);
          }
        });
        return req;
      };
      server.listen(0, "127.0.0.1", async () => {
        process.env.QA_STUB_BASE = "http://127.0.0.1:" + server.address().port;
        try {
          const stripe = new Stripe("sk_test_qa_socket_fixture", {timeout:500, maxNetworkRetries:0});
          assert.deepEqual((await stripe.subscriptions.list({status:"active",limit:100})).data, []);
          assert.deepEqual((await stripe.subscriptions.list({status:"active",limit:100})).data, []);
          assert.equal(paths.length, 2);
          assert(paths.every(path => path.startsWith("/stripe/v1/subscriptions?")));
          assert.equal(sockets.size, 1);
          assert.equal(secureEvents, 1);
          // Allowed local HTTPS is not a provider rewrite. It must still do
          // real TLS and fail against this plain HTTP server, without a fake
          // handshake event or an HTTP response.
          let nativeSecureEvents = 0;
          const nativeError = await new Promise((resolve, reject) => {
            const req = https.get("https://127.0.0.1:" + server.address().port + "/native-tls", () => reject(new Error("TLS was downgraded")));
            req.on("socket", socket => socket.on("secureConnect", () => nativeSecureEvents++));
            req.on("error", resolve);
            req.setTimeout(500, () => req.destroy(new Error("Native TLS test timed out")));
          });
          assert(["EPROTO", "ECONNRESET"].includes(nativeError.code));
          assert.equal(nativeSecureEvents, 0);
          assert.throws(() => https.request("https://not-a-provider.invalid/"), /egress .* is not allowed/);
          console.log("PASS first connect, reused socket, exact local provider path and deny floor");
        } catch (error) {
          console.error(error.name + ": " + error.message);
          process.exitCode = 1;
        } finally {
          https.request = guardedRequest;
          server.closeAllConnections();
          server.close();
        }
      });
    `], {
      encoding: "utf8", timeout: 5_000,
      env: { ...SEALED, NODE_ENV: "test", PATH: process.env.PATH ?? "", QA_PREFLIGHT_QUIET: "1" },
    });
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toContain("PASS first connect, reused socket, exact local provider path and deny floor");
  });
});
