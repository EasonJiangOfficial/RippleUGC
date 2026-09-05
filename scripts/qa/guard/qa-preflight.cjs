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
  if (/^::ffff:127(?:\.\d{1,3}){3}$/.test(h)) return true;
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

/** [regexp, stub service segment] for the host families.
 *  @type {Array<[RegExp, string]>} */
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

/**
 * Every stub service segment this guard can rewrite a host onto, derived from
 * the two tables above rather than typed a second time. `scripts/qa/stubs/
 * __tests__/guard-stub-service-agreement.test.ts` boots the real stub and
 * asserts it answers on every one of these — three of them (google-oauth,
 * googleapis, ses) were 404 "no service" for a whole lane because the two
 * sides were written from separate lists.
 */
const KNOWN_SERVICES = Object.freeze(
  [...new Set([...Object.values(EXACT_HOSTS), ...HOST_PATTERNS.map(([, svc]) => svc)])].sort(),
);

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

const DEFAULT_QA_ORIGIN = "http://localhost:3100";

/**
 * The sealed app origin. Read from QA_ORIGIN so a SECOND sealed stack (the
 * onboarding rebuild) can run on its own port against its own database; 3100
 * stays the default, so every existing lane is unchanged by this knob. :3000
 * is refused outright whatever the knob says — the owner records there.
 */
/** @param {Record<string, string | undefined>} [env] */
function qaOrigin(env = process.env) {
  const raw = env.QA_ORIGIN;
  return (raw && raw.trim() ? raw.trim() : DEFAULT_QA_ORIGIN).replace(/\/+$/, "");
}

const QA_ORIGIN = DEFAULT_QA_ORIGIN;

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
      // The clone source. Nothing runs on it, so creating the next lane never
      // has to terminate a live backend the way it used to.
      if (name === "ripplev2_qa_template") say('DATABASE_URL is "ripplev2_qa_template" — that database exists only to be cloned by createdb-lane.sh; no process may run on it');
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

  // 3. Origin: QA_ORIGIN (3100 by default). The owner records on 3000.
  const origin = qaOrigin(env);
  let originPort = null;
  try { originPort = new URL(origin).port || "80"; } catch { /* reported below */ }
  if (originPort === null) say(`QA_ORIGIN is ${env.QA_ORIGIN} — unparseable, refusing to guess`);
  else if (originPort === "3000") say("QA_ORIGIN resolves to port 3000 — that is the owner's recording server, never a QA stack");
  for (const key of ["NEXTAUTH_URL", "NEXT_PUBLIC_APP_URL"]) {
    if (env[key] !== origin) say(`${key} is ${env[key] || "(unset)"}, not ${origin}`);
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

// ─── The socket floor — only loopback destinations exist ────────────────────
//
// The fetch/http patch above is a REWRITE layer (known host -> stub path). It
// was also, wrongly, the deny, and two holes proved it cannot be:
//
//   * an HTTP 3xx out of an ALLOWED loopback origin escaped it entirely —
//     undici follows redirects INTERNALLY without re-entering the patched
//     `fetch`, so the QA stub, MinIO on :9000 or the app itself could bounce a
//     process onto the real internet (a loopback 302 to api.stripe.com came
//     back 401 FROM STRIPE);
//   * `net.connect` / `tls.connect` spoke HTTP by hand straight past it.
//
// Both are the same hole one level down, so the deny moves down there.
// `net.Socket.prototype.connect` is the single funnel every TCP client in this
// process goes through: node's http/https agents, undici (the built-in fetch,
// redirects included), `pg`, `ioredis`, the AWS and Stripe SDKs, and
// `tls.connect` (a TLSSocket IS a net.Socket). One patch, and the production
// database host and the production Redis host stop being addresses a QA
// process can reach — that is no longer an env assertion, it is a floor.
//
// Unix-domain sockets (an `options.path`, or a non-numeric string first
// argument) are local by construction and pass.

/** The destination host of a `Socket.prototype.connect` call, or null when the
 *  call is a local IPC/unix-socket connect that has no host at all. */
function socketTargetHost(args) {
  const first = args[0];
  // node's own `net.createConnection` calls `socket.connect(normalizeArgs(...))`,
  // i.e. it hands the prototype a SINGLE ARRAY `[options, cb]`. Missing that
  // shape is how `net.connect({host:"example.com"})` walked straight through
  // the first version of this patch while `tls.connect` was correctly denied.
  if (Array.isArray(first)) return socketTargetHost(first);
  if (first && typeof first === "object") {
    if (first.path) return null;
    return first.host || first.hostname || "localhost";
  }
  // connect(path[, cb]) — a unix socket, never a network destination.
  if (typeof first === "string" && !/^\d+$/.test(first)) return null;
  // connect(port[, host][, cb])
  return typeof args[1] === "string" ? args[1] : "localhost";
}

function installSocketGuard() {
  const net = require("node:net");
  const originalConnect = net.Socket.prototype.connect;
  if (originalConnect.__qaGuarded) return;
  function qaGuardedSocketConnect(...args) {
    const host = socketTargetHost(args);
    // Synchronous throw, with the host named: `net.connect` and `tls.connect`
    // both surface it to their caller, and undici turns it into a rejected
    // fetch — the same shape a denied fetch already had.
    if (host !== null && !isLoopbackHost(host)) throw denialError(host);
    return originalConnect.apply(this, args);
  }
  qaGuardedSocketConnect.__qaGuarded = true;
  net.Socket.prototype.connect = qaGuardedSocketConnect;
}

// ─── The child-process allow-list ──────────────────────────────────────────
//
// A NODE_OPTIONS preload cannot follow a child binary, so every rail above is
// worth nothing to a `spawn`. Proven twice: `lib/transcription.ts#resolveVideoUrl`
// ran `yt-dlp --get-url <youtube url>` from inside a fully guarded process and
// came back with a real signed media URL, and `spawnSync("curl", …)` returned
// 200 from example.com.
//
// So: default-deny here too. A node-family child is allowed AND gets the guard
// injected into its NODE_OPTIONS (even when the caller passes a custom env), so
// the rails follow it down. A short list of local tools this repo actually
// spawns is allowed. Everything else — yt-dlp, curl, wget, ffmpeg with a URL,
// `claude`, and every shell — is refused by name.

/** node itself and the launchers that ARE node — these inherit the guard. */
const NODE_FAMILY = new Set([
  "node", "npm", "npx", "pnpm", "yarn", "tsx", "next", "prisma", "vitest", "playwright",
]);

/** Local tools with no network reach, taken from the spawn call sites in this
 *  tree (`git` in scripts/qa/seed/shape-survey.mts, `tar` in
 *  lib/portfolio/skill-output-cache.ts, `which` in worker/scrape.ts and
 *  worker/example-video.ts).
 *  ⚠️ `docker` is the one entry that CAN reach a registry; it is here because
 *  scripts/qa/infra/build-deploy-db.mts and createdb-lane.sh reach the local
 *  ripple-v2-db container through it, and every use in this tree is `docker
 *  exec`. Named rather than hidden. */
const LOCAL_TOOLS = new Set([
  "git", "tar", "which", "ls", "cat", "cp", "mv", "mkdir", "rm", "chmod",
  "dirname", "basename", "uname", "sw_vers", "printf", "echo", "docker",
]);

/** Playwright launches its browser as a child. The browser is the thing under
 *  test and it drives the QA origin, so it is allowed — and it is a stated
 *  ceiling: a page it loads can fetch whatever the page asks for. */
const BROWSERS = new Set([
  "Chromium", "chrome", "Google Chrome", "Google Chrome for Testing",
  "headless_shell", "chrome_crashpad_handler",
]);

/** @param {Record<string, string | undefined>} [env] */
function extraChildAllow(env = process.env) {
  return String(env.QA_CHILD_ALLOW || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** @param {Record<string, string | undefined>} [env] */
function childAllowList(env = process.env) {
  return new Set([...NODE_FAMILY, ...LOCAL_TOOLS, ...BROWSERS, ...extraChildAllow(env)]);
}

function binaryName(file) {
  return String(file).replace(/\\/g, "/").split("/").pop().replace(/\.exe$/i, "");
}

function isNodeChild(file) {
  return file === process.execPath || NODE_FAMILY.has(binaryName(file));
}

/** The shells. They are not refused outright — `npm`/`npx` runs everything
 *  through `sh -c`, so a blanket refusal simply deletes the environment. They
 *  are UNWRAPPED instead: the command after `-c` is put through the same
 *  allow-list, so `sh -c "tsx …"` passes and `sh -c "curl …"` does not. */
const SHELL_NAMES = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);

/** The chaining characters — the ones that turn one allowed word into a
 *  second, unvetted command. They are only chaining when UNQUOTED: the
 *  argument `-e 'const {x}=await import("y"); …'` contains a `;` inside a
 *  quote and is one command, and refusing it refused every `npx` in the
 *  environment (npm runs everything through `sh -c`, and it swallows the
 *  spawn error, so the refusal looked like a silent exit 1). */
const CHAINING_CHARS = ";|&`\n\r<>";

/**
 * The binary a `sh -c` style command string would actually run, scanning the
 * string with quote awareness rather than pattern-matching it. Leading
 * `VAR=value` assignments are skipped. Throws when the string chains.
 */
function shellHead(command) {
  const cmd = String(command).trim();
  let quote = null;
  let token = "";
  let head = null;
  const finish = () => {
    if (!token) return;
    if (head === null && /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) { token = ""; return; }
    if (head === null) head = token;
    token = "";
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      if (c === quote) quote = null;
      else token += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "\\") { token += cmd[++i] ?? ""; continue; }
    if (/\s/.test(c)) { finish(); continue; }
    if (CHAINING_CHARS.includes(c) || (c === "$" && cmd[i + 1] === "(")) {
      throw new Error(
        `qa-preflight: shell command "${cmd.slice(0, 80)}" chains a second command (unquoted "${c}") — refused, because a chain reaches every binary the allow-list refuses`,
      );
    }
    token += c;
  }
  finish();
  return head === null ? cmd : head;
}

/** A binary that came out of this worktree's own node_modules: the
 *  lockfile-pinned toolchain (esbuild's transform service, prisma's schema
 *  engine, the Playwright driver). Refusing these does not seal anything, it
 *  just breaks `tsx` — the first version of this patch killed every `npx tsx`
 *  in the environment because esbuild's helper binary was not on the list.
 *  Stated ceiling: a dependency's own binary is trusted exactly as far as the
 *  lockfile is. */
const TOOLCHAIN_PATH = /[\\/]node_modules[\\/]/;

/** The real binary a spawn will run: a shell's `-c` command is unwrapped to
 *  the command inside it, so the allow-list judges what actually executes. */
function effectiveBinary(file, args = [], options = {}) {
  if (options.shell) return shellHead(file);
  if (!SHELL_NAMES.has(binaryName(file))) return file;
  const i = args.indexOf("-c");
  if (i === -1 || typeof args[i + 1] !== "string") {
    throw new Error(
      `qa-preflight: child process "${binaryName(file)}" is a shell with no -c command — refused (an interactive shell is an unvetted door to every binary)`,
    );
  }
  return shellHead(args[i + 1]);
}

function assertChildAllowed(file) {
  const name = binaryName(file);
  if (TOOLCHAIN_PATH.test(String(file))) return name;
  if (childAllowList().has(name)) return name;
  throw new Error(
    `qa-preflight: child process "${name}" is not allowed. A NODE_OPTIONS preload cannot follow a non-node binary, so this one would reach the real internet unguarded (that is how yt-dlp and curl escaped). Allowed: the node family (${[...NODE_FAMILY].join(", ")}), local tools (${[...LOCAL_TOOLS].join(", ")}) and the Playwright browsers. Extend a lane with QA_CHILD_ALLOW=<name>,<name>.`,
  );
}

/** A child env that carries this guard, whatever env the caller supplied. The
 *  quotes are load-bearing: this repo's path contains spaces and node silently
 *  ignores a NODE_OPTIONS it cannot split. */
/** @param {Record<string, string | undefined>} [env] */
function envWithGuard(env) {
  const base = { ...(env || process.env) };
  if (!String(base.NODE_OPTIONS || "").includes(__filename)) {
    const line = `--require "${__filename}"`;
    base.NODE_OPTIONS = base.NODE_OPTIONS ? `${base.NODE_OPTIONS} ${line}` : line;
  }
  return base;
}

/** (args?, options?) as node's spawn family accepts them, normalised. */
function splitSpawnArgs(rest) {
  const args = Array.isArray(rest[0]) ? rest[0] : [];
  const options = (Array.isArray(rest[0]) ? rest[1] : rest[0]) || {};
  return { args, options };
}

function installChildProcessGuard() {
  const cp = require("node:child_process");
  if (cp.spawn.__qaGuarded) return;
  const util = require("node:util");
  const original = {
    spawn: cp.spawn, spawnSync: cp.spawnSync,
    exec: cp.exec, execSync: cp.execSync,
    execFile: cp.execFile, execFileSync: cp.execFileSync,
    fork: cp.fork,
  };

  /** spawn / spawnSync: (command, args?, options?) */
  const spawnStyle = (name) => {
    const fn = function qaGuardedSpawn(command, ...rest) {
      const { args, options } = splitSpawnArgs(rest);
      const bin = effectiveBinary(command, args, options);
      assertChildAllowed(bin);
      const opts = isNodeChild(bin) ? { ...options, env: envWithGuard(options.env) } : options;
      return original[name](command, args, opts);
    };
    fn.__qaGuarded = true;
    cp[name] = fn;
  };
  spawnStyle("spawn");
  spawnStyle("spawnSync");

  /** execFile / execFileSync: (file, args?, options?[, callback]) */
  const execFileStyle = (name) => {
    const fn = function qaGuardedExecFile(file, ...rest) {
      const cb = typeof rest[rest.length - 1] === "function" ? rest.pop() : undefined;
      const { args, options } = splitSpawnArgs(rest);
      const bin = effectiveBinary(file, args, options);
      assertChildAllowed(bin);
      const opts = isNodeChild(bin) ? { ...options, env: envWithGuard(options.env) } : options;
      return cb ? original[name](file, args, opts, cb) : original[name](file, args, opts);
    };
    fn.__qaGuarded = true;
    cp[name] = fn;
  };
  execFileStyle("execFile");
  execFileStyle("execFileSync");

  /** exec / execSync: (command, options?[, callback]) — a shell string. */
  const execStyle = (name) => {
    const fn = function qaGuardedExec(command, ...rest) {
      const cb = typeof rest[rest.length - 1] === "function" ? rest.pop() : undefined;
      const options = rest[0] || {};
      const bin = shellHead(command);
      assertChildAllowed(bin);
      const opts = isNodeChild(bin) ? { ...options, env: envWithGuard(options.env) } : options;
      return cb ? original[name](command, opts, cb) : original[name](command, opts);
    };
    fn.__qaGuarded = true;
    cp[name] = fn;
  };
  execStyle("exec");
  execStyle("execSync");

  // `fork` is always node — it needs no allow check, only the injection.
  const forked = function qaGuardedFork(modulePath, ...rest) {
    const { args, options } = splitSpawnArgs(rest);
    return original.fork(modulePath, args, { ...options, env: envWithGuard(options.env) });
  };
  forked.__qaGuarded = true;
  cp.fork = forked;

  // `promisify(execFile)` is used by worker/cover-render.ts, worker/filmstrip.ts
  // and worker/lesson-transcode.ts. Copying node's own promisify.custom would
  // hand those callers the UNGUARDED original, so define one that goes through
  // the guarded function and keeps the { stdout, stderr } resolution shape.
  for (const name of ["exec", "execFile"]) {
    cp[name][util.promisify.custom] = (...args) =>
      new Promise((resolve, reject) => {
        cp[name](...args, (err, stdout, stderr) => {
          if (err) reject(Object.assign(err, { stdout, stderr }));
          else resolve({ stdout, stderr });
        });
      });
  }
}

function installEgressGuard() {
  if (globalThis.__qaPreflightInstalled) return;
  installFetchGuard(globalThis);
  installNodeHttpGuard();
  installSocketGuard();
  installChildProcessGuard();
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
      `[qa-preflight] sealed: db=${new URL(env.DATABASE_URL).pathname.slice(1)} redis=:63801 origin=${qaOrigin(env)} bucket=ripple-qa roles=${env.WORKER_ROLES} — sockets loopback-only, known hosts -> ${stubBase()}, children allow-listed${extraChildAllow(env).length ? ` (+QA_CHILD_ALLOW: ${extraChildAllow(env).join(", ")})` : ""}\n`,
    );
  }
}

module.exports = {
  isLoopbackHost,
  KNOWN_SERVICES,
  qaOrigin,
  socketTargetHost,
  binaryName,
  isNodeChild,
  shellHead,
  assertChildAllowed,
  envWithGuard,
  childAllowList,
  installSocketGuard,
  installChildProcessGuard,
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
