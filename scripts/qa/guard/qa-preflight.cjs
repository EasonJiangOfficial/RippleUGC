"use strict";

/**
 * qa-preflight — the ONE rail between a V2 QA process and the owner's real
 * world. Preloaded with `NODE_OPTIONS=--require` into the QA dev server, the
 * QA worker, vitest and Playwright (exact lines in docs/QA-ENV.md).
 *
 * It does two things, in this order, before a single line of app code runs:
 *
 *   1. ASSERTS the environment is the sealed QA one (methodology §2). The
 *      first violation prints and exits. "I could not tell" is a violation.
 *   2. Installs DEFAULT-DENY egress. Loopback passes. The known third-party
 *      hosts are REWRITTEN to the stub on QA_STUB_BASE, path and method
 *      preserved. Every other host throws with its own name in the message.
 *
 * ═══ WHY BOTH HALVES, AND WHY A PRELOAD ═══════════════════════════════════
 * The env assertions alone are not enough: `POST_FOR_ME_API_BASE` and
 * `S3_ENDPOINT` are the only two redirect knobs the app actually has. Discord
 * hardcodes `https://discord.com/api/v10` in `lib/discord/rest.ts` AND
 * `lib/messaging/discord.ts`; Resend, Stripe, Google Sheets, RapidAPI,
 * Supabase, OpenAI, Groq and SES have no base knob at all. There is no
 * in-app seam, so the seam is outside the app — the same `--require`
 * technique `e2e/fixtures/wise-fetch-intercept.cjs` already uses for Wise,
 * widened from "redirect three Wise hosts" to "deny everything unknown".
 *
 * The egress deny is also what makes `ALLOW_REAL_PUBLISH=true` survivable.
 * That flag removes the last in-app rail (lib/publish-kill-switch.ts); this
 * file is what replaces it. Never set that flag in a process this file is not
 * preloaded into.
 *
 * ⚠️ CEILINGS, stated rather than papered over:
 *   - `fetch` is patched, plus `http`/`https` `request`/`get` (the AWS SDK,
 *     the Stripe SDK and every `node:https` caller route through those).
 *     A raw `net.connect`/`tls.connect` speaking HTTP by hand would slip
 *     past — nothing in this repo does that.
 *   - `undici` is not a dependency of this repo (Node's built-in fetch uses
 *     the bundled internal copy, which the `globalThis.fetch` patch covers).
 *     If it is ever added, the block at the bottom patches its `fetch` and
 *     `request` too.
 *   - A denied `fetch` returns a REJECTED PROMISE rather than throwing
 *     synchronously, so `await` still throws and an existing `.catch(...)`
 *     still sees it. `http.request` throws synchronously, as callers expect.
 *
 * No dependencies beyond node core, by design: it must load before anything
 * else, including before `next` has resolved a single module.
 */

// ─── Loopback ───────────────────────────────────────────────────────────────

const LOOPBACK_NAMES = new Set([
  "localhost",
  "::1",
  "[::1]",
  "0.0.0.0",
  "host.docker.internal",
]);

/** True for localhost, any 127.x.x.x, ::1, 0.0.0.0 and the Docker host alias. */
function isLoopbackHost(hostname) {
  if (typeof hostname !== "string" || hostname.length === 0) return false;
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (LOOPBACK_NAMES.has(h) || LOOPBACK_NAMES.has(hostname.toLowerCase())) return true;
  return /^127(?:\.\d{1,3}){3}$/.test(h);
}

// ─── The known third-party hosts, and which stub route they become ─────────
//
// Every entry here was found in this tree, not guessed. The comment on each
// group names where.

/** hostname (lowercase) -> stub service segment. */
const EXACT_HOSTS = {
  // lib/sheets/client.ts, lib/sheets/handoff-writer.ts
  "sheets.googleapis.com": "sheets",
  // lib/drive/access-token.ts, lib/sheets/access-token.ts, OAuth callbacks
  "oauth2.googleapis.com": "google-oauth",
  "accounts.google.com": "google-oauth",
  // Drive file metadata / download, YouTube Data API
  "www.googleapis.com": "googleapis",
  // lib/providers/post-for-me.ts DEFAULT_BASE (only used if the knob is unset)
  "api.postforme.dev": "pfm",
  "app.postforme.dev": "pfm",
  // lib/discord/rest.ts AND lib/messaging/discord.ts both hardcode this base,
  // plus three route handlers. There is no env knob — this is the seam.
  "discord.com": "discord",
  "www.discord.com": "discord",
  "discordapp.com": "discord",
  "www.discordapp.com": "discord",
  "cdn.discordapp.com": "discord",
  // lib/email/providers.ts, via the `resend` SDK
  "api.resend.com": "resend",
  // the `stripe` SDK
  "api.stripe.com": "stripe",
  "files.stripe.com": "stripe",
  // lib/inspiration/*, lib/scrape/*
  "api.openai.com": "openai",
  "api.groq.com": "groq",
  "api.deepgram.com": "deepgram",
};

/** [regexp, stub service segment] for the host families. */
const HOST_PATTERNS = [
  // instagram-looter2.p.rapidapi.com, tiktok-api23.p.rapidapi.com (metered!)
  [/(^|\.)rapidapi\.com$/, "rapidapi"],
  // lib/supabase.ts — SUPABASE_URL points at the stub, but the service-role
  // client is constructed from env and a stray project URL must not escape.
  [/(^|\.)supabase\.(co|in)$/, "supabase"],
  // lib/email/providers.ts SES failover — it uses the SAME AWS credentials as
  // S3, so "remove RESEND_API_KEY" does not disable email, it fails OVER.
  [/^email(?:-smtp)?[.-][a-z0-9-]+\.amazonaws\.com$/, "ses"],
];

/** The stub service segment for a hostname, or null if it is not a known one. */
function stubServiceFor(hostname) {
  if (typeof hostname !== "string") return null;
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (Object.prototype.hasOwnProperty.call(EXACT_HOSTS, h)) return EXACT_HOSTS[h];
  for (const [re, service] of HOST_PATTERNS) if (re.test(h)) return service;
  return null;
}

function stubBase() {
  return process.env.QA_STUB_BASE || "http://localhost:4100";
}

/**
 * The stub URL a known third-party URL becomes: <stub base>/<service> then the
 * ORIGINAL path and query, unchanged. `https://sheets.googleapis.com/v4/
 * spreadsheets/X?y=1` becomes `http://localhost:4100/sheets/v4/spreadsheets/X?y=1`,
 * so the stub can route on the first segment and still see the real request.
 */
function rewrittenUrl(url, service, base = stubBase()) {
  const target = new URL(base);
  const prefix = target.pathname.replace(/\/$/, "");
  target.pathname = `${prefix}/${service}${url.pathname}`;
  target.search = url.search;
  target.hash = url.hash;
  return target.toString();
}

/**
 * The verdict for one outbound URL.
 *   { kind: "allow" }                      loopback — let it through untouched
 *   { kind: "rewrite", url, service }      a known third party — send to the stub
 *   { kind: "deny", host }                 anything else
 */
function classify(rawUrl) {
  let url;
  try {
    url = rawUrl instanceof URL ? rawUrl : new URL(String(rawUrl));
  } catch {
    // Unparseable is not "probably fine". Fail closed, like every other
    // "I could not tell" in this file.
    return { kind: "deny", host: String(rawUrl) };
  }
  if (url.protocol === "data:" || url.protocol === "blob:" || url.protocol === "file:") {
    return { kind: "allow" };
  }
  if (isLoopbackHost(url.hostname)) return { kind: "allow" };
  const service = stubServiceFor(url.hostname);
  if (service) return { kind: "rewrite", url: rewrittenUrl(url, service), service };
  return { kind: "deny", host: url.hostname };
}

function denialError(host) {
  return new Error(`qa-preflight: egress to ${host} is not allowed`);
}

// ─── The environment invariants (methodology §2) ────────────────────────────

const QA_ORIGIN = "http://localhost:3100";

/**
 * Every violation of the sealed-environment contract, in a fixed order, as
 * human sentences. Empty array means the environment is the QA one.
 *
 * Pure and exported so `__tests__/qa-preflight.test.ts` can assert each rule
 * without a subprocess.
 */
function environmentViolations(env) {
  const bad = [];
  const say = (m) => bad.push(`qa-preflight: ${m}`);

  // 1. Database: loopback AND a _qa name. `lib/local-db-guard.ts` only checks
  //    loopback, which is why `ripplev2` and `ripplev2_qa` look alike to it.
  const rawDb = env.DATABASE_URL;
  if (!rawDb) {
    say("DATABASE_URL is unset — a QA worktree with no DATABASE_URL resolves to the MAIN checkout's production pooler");
  } else {
    let db = null;
    try { db = new URL(rawDb); } catch { /* handled below */ }
    if (!db) say("DATABASE_URL is unparseable — refusing to guess");
    else {
      const name = db.pathname.replace(/^\//, "");
      if (!isLoopbackHost(db.hostname)) say(`DATABASE_URL host is ${db.hostname}, not loopback`);
      if (!name.includes("_qa")) say(`DATABASE_URL database is "${name}" — a QA database name must contain _qa (the owner's is ripplev2)`);
    }
  }
  if (env.DIRECT_URL && env.DIRECT_URL !== rawDb) {
    let direct = null;
    try { direct = new URL(env.DIRECT_URL); } catch { /* fall through */ }
    if (!direct || !isLoopbackHost(direct.hostname) || !direct.pathname.replace(/^\//, "").includes("_qa")) {
      say("DIRECT_URL does not point at the same loopback _qa database as DATABASE_URL");
    }
  }

  // 2. Redis: the QA container's port, not the shared production instance.
  const rawRedis = env.REDIS_URL;
  if (!rawRedis) say("REDIS_URL is unset");
  else {
    let redis = null;
    try { redis = new URL(rawRedis); } catch { /* handled below */ }
    if (!redis) say("REDIS_URL is unparseable — refusing to guess");
    else {
      if (redis.port !== "63801") say(`REDIS_URL port is ${redis.port || "(default)"}, not 63801 — that is not the QA Redis`);
      if (!isLoopbackHost(redis.hostname)) say(`REDIS_URL host is ${redis.hostname}, not loopback`);
    }
  }

  // 3. Origin: 3100. The owner records on 3000.
  for (const key of ["NEXTAUTH_URL", "NEXT_PUBLIC_APP_URL"]) {
    if (env[key] !== QA_ORIGIN) say(`${key} is ${env[key] || "(unset)"}, not ${QA_ORIGIN}`);
  }

  // 4. Storage: the endpoint override must be ON, and never the real bucket.
  if (!env.S3_ENDPOINT || env.S3_ENDPOINT.trim() === "") {
    say("S3_ENDPOINT is unset — lib/storage.ts would sign against real AWS S3");
  }
  if (env.S3_BUCKET_NAME !== "ripple-qa") {
    say(`S3_BUCKET_NAME is ${env.S3_BUCKET_NAME || "(unset)"}, not ripple-qa`);
  }

  // 5. Stripe: a QA-shaped test key, never a live one.
  if (!env.STRIPE_SECRET_KEY || !env.STRIPE_SECRET_KEY.startsWith("sk_test_qa")) {
    const shown = env.STRIPE_SECRET_KEY ? env.STRIPE_SECRET_KEY.slice(0, 8) : "(unset)";
    say(`STRIPE_SECRET_KEY starts "${shown}" — QA requires a key starting sk_test_qa`);
  }

  // 6. Sheets: set to the QA values, so the boosted rail resolves to
  //    EXTERNAL_SHEET. Missing vars make a boosted post AUTO-PUBLISH instead.
  const SHEET = { HANDOFF_SHEET_ID: "qa-sheet", HANDOFF_SHEET_TAB: "Untitled", HANDOFF_SHEET_REFRESH_TOKEN: "qa-token" };
  for (const [key, want] of Object.entries(SHEET)) {
    if (env[key] !== want) say(`${key} is ${env[key] || "(unset)"}, not the QA value "${want}" — the boosted rail must resolve to EXTERNAL_SHEET, never the publish-queue fallback`);
  }

  // 7. Post for Me: the stub, not api.postforme.dev.
  const rawPfm = env.POST_FOR_ME_API_BASE;
  if (!rawPfm) say("POST_FOR_ME_API_BASE is unset — it defaults to https://api.postforme.dev");
  else {
    let pfm = null;
    try { pfm = new URL(rawPfm); } catch { /* handled below */ }
    if (!pfm || !isLoopbackHost(pfm.hostname)) say(`POST_FOR_ME_API_BASE is ${rawPfm}, not the loopback stub`);
  }

  // 8. The publish kill switch is deliberately OFF, and this file is why.
  if (env.ALLOW_REAL_PUBLISH !== "true") {
    say('ALLOW_REAL_PUBLISH must be "true" in QA — publishing is exercised against the stub, and the egress deny below is what makes that safe');
  }

  // 9. Roles: unset means ALL roles, including escrow-disburse every 5 minutes
  //    and metered RapidAPI ingest. A finding without roles is not reproducible.
  if (!env.WORKER_ROLES || env.WORKER_ROLES.trim() === "") {
    say("WORKER_ROLES is unset — that means ALL roles (escrow disburse, metered scrape, real email crons). Set it explicitly, per lane");
  }

  return bad;
}

// ─── Installing the interceptors ────────────────────────────────────────────

function urlStringOf(input) {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  if (input && typeof input === "object" && "url" in input) return input.url;
  return String(input);
}

function installFetchGuard(target) {
  const original = target.fetch;
  if (typeof original !== "function") return false;
  target.fetch = function qaGuardedFetch(input, init) {
    const decision = classify(urlStringOf(input));
    if (decision.kind === "deny") return Promise.reject(denialError(decision.host));
    if (decision.kind === "allow") return original.call(this, input, init);
    // Rebuild a Request when one was passed, so method/headers/body/signal
    // survive the rewrite (the same move wise-fetch-intercept.cjs makes).
    if (input && typeof input === "object" && "url" in input && !(input instanceof URL)) {
      return original.call(this, new Request(decision.url, input), init);
    }
    return original.call(this, decision.url, init);
  };
  return true;
}

function installNodeHttpGuard() {
  const http = require("node:http");
  const https = require("node:https");
  const originals = {
    "http:": { request: http.request, get: http.get },
    "https:": { request: https.request, get: https.get },
  };

  /** Rebuild a URL from any of node's five request() call shapes. */
  function urlFromArgs(args, defaultProtocol) {
    const first = args[0];
    if (typeof first === "string" || first instanceof URL) {
      try { return new URL(String(first)); } catch { return null; }
    }
    if (first && typeof first === "object") {
      const protocol = first.protocol || defaultProtocol;
      const hostRaw = first.hostname || first.host || "localhost";
      const host = String(hostRaw).replace(/:\d+$/, "");
      const port = first.port ? `:${first.port}` : "";
      try { return new URL(`${protocol}//${host}${port}${first.path || "/"}`); } catch { return null; }
    }
    return null;
  }

  function patch(mod, protocol) {
    const originalRequest = originals[protocol].request;

    mod.request = function qaGuardedRequest(...args) {
      const url = urlFromArgs(args, protocol);
      // A call shape we cannot read is a call we cannot vet. Fail closed.
      if (!url) throw denialError("(unparseable http request)");
      const decision = classify(url);
      if (decision.kind === "deny") throw denialError(decision.host);
      if (decision.kind === "allow") return originalRequest.apply(this, args);

      // Rewritten targets are always http on loopback, so they must go out
      // through the http module even when https.request was called.
      const callback = typeof args[args.length - 1] === "function" ? args[args.length - 1] : undefined;
      const supplied = args.find((a) => a && typeof a === "object" && !(a instanceof URL) && typeof a !== "string") || {};
      const options = { ...supplied };
      for (const k of ["protocol", "host", "hostname", "port", "path", "href", "agent"]) delete options[k];
      const rebuilt = [decision.url, options];
      if (callback) rebuilt.push(callback);
      return originals["http:"].request.apply(http, rebuilt);
    };

    // node's `get` is `request` + `end()`; keep that contract on the patch.
    mod.get = function qaGuardedGet(...args) {
      const req = mod.request(...args);
      req.end();
      return req;
    };
  }

  patch(http, "http:");
  patch(https, "https:");
}

function installEgressGuard() {
  if (globalThis.__qaPreflightInstalled) return;
  installFetchGuard(globalThis);
  installNodeHttpGuard();
  // undici is not a dependency today; if it becomes one, its own fetch is a
  // second door into the network and gets the same patch.
  try {
    const undici = require("undici");
    installFetchGuard(undici);
  } catch { /* not installed — the built-in fetch patch is the whole story */ }
  globalThis.__qaPreflightInstalled = true;
}

// ─── Preload behaviour ──────────────────────────────────────────────────────

function run(env = process.env) {
  const violations = environmentViolations(env);
  if (violations.length > 0) {
    process.stderr.write(
      [
        "",
        "  ⛔ qa-preflight REFUSED to start this process.",
        "",
        ...violations.map((v) => `     ${v}`),
        "",
        "  Load the sealed environment first:  . scripts/qa/infra/env.sh",
        "  See docs/QA-ENV.md for the whitelist and the exact NODE_OPTIONS lines.",
        "",
      ].join("\n") + "\n",
    );
    process.exit(1);
  }
  installEgressGuard();
  if (process.env.QA_PREFLIGHT_QUIET !== "1") {
    process.stderr.write(
      `[qa-preflight] sealed: db=${new URL(env.DATABASE_URL).pathname.slice(1)} redis=:63801 origin=${QA_ORIGIN} bucket=ripple-qa roles=${env.WORKER_ROLES} — egress default-deny, known hosts -> ${stubBase()}\n`,
    );
  }
}

module.exports = {
  isLoopbackHost,
  stubServiceFor,
  rewrittenUrl,
  classify,
  environmentViolations,
  installEgressGuard,
  denialError,
  run,
  QA_ORIGIN,
};

// `--require` runs this file for its side effects. Tests import it for its
// functions and set QA_PREFLIGHT_NO_SIDE_EFFECTS=1 to keep them.
if (process.env.QA_PREFLIGHT_NO_SIDE_EFFECTS !== "1") run();
