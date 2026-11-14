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
 *   - Every rail here is a JAVASCRIPT patch. A NATIVE ADDON opens its own
 *     sockets in C and never enters any of them. That is not a theory: the
 *     Prisma query engine is a Rust addon, and it wrote a Postgres SSLRequest
 *     packet to a non-loopback address out of a fully guarded process. So the
 *     one native client this repo actually has gets its OWN rail — the
 *     PrismaClient constructor is wrapped and its resolved connection URL is
 *     asserted loopback-and-_qa before the engine ever sees it
 *     (`installPrismaGuard`). A NEW native network client added to this repo
 *     would need the same treatment; there is no floor that covers it for free.
 *   - `process.binding("tcp_wrap")` handed out a raw libuv handle that reached
 *     example.com straight past the socket patch, so the network bindings are
 *     refused outright (`installProcessBindingGuard`). `process.dlopen` is NOT
 *     refused — Prisma needs it — which is the same ceiling as the line above.
 *   - The child allow-list is by NAME plus TRUSTED PATH: a refused binary
 *     copied to an allowed name in /private/tmp is refused, because the
 *     resolved real path must sit under a system/toolchain root. A copy placed
 *     INSIDE /usr/bin or /opt/homebrew under an allowed name would still pass;
 *     at that point the box is already lost.
 *   - The Playwright browser is a child that reaches the network by design.
 *     The QA Playwright config points it at a dead proxy with a loopback
 *     bypass, so a page can reach the QA origin and nothing else — that rail
 *     lives in playwright.config.ts, not here.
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

// ─── The owner's recording server ───────────────────────────────────────────
//
// Round 3. "Loopback is allowed" was unconditional, so :3000 — the one asset
// this whole environment exists to protect — was an ALLOWED destination for
// every QA process. Measured by the reviewer: `classify("http://localhost:3000/
// api/x")` returned `{kind:"allow"}`, and `BASE_URL=http://localhost:3000 npx
// playwright test --list` listed all 163 tests in a FULLY SEALED shell, because
// the config rail only checked that BASE_URL was SET.
//
// So loopback:3000 is now its own deny, in all four places a destination is
// judged: `classify` (fetch + http/https), the socket floor, the env
// assertion, and the browser route rail.
//
// `QA_PORT=3000` is refused by env.sh and by rule 3 of the env assertion, so
// this can never collide with a legitimate lane.

const OWNER_SERVER_PORT = "3000";

/** True when a destination port is the owner's recording server's. */
function isOwnerServerPort(port) {
  return port !== null && port !== undefined && String(port) === OWNER_SERVER_PORT;
}

function ownerServerError(where) {
  return new Error(
    `qa-preflight: ${where} is the owner's recording server on port ${OWNER_SERVER_PORT} — it is a DENIED destination, loopback or not`,
  );
}

/** A loopback origin on :3000, anywhere inside a string. Used to refuse an
 *  environment VARIABLE that carries it (BASE_URL is the one that aims the
 *  browser, but NEXTAUTH_URL, NEXT_PUBLIC_APP_URL, POST_FOR_ME_API_BASE,
 *  QA_STUB_BASE, S3_ENDPOINT and SUPABASE_URL all aim something). */
const OWNER_ORIGIN_IN_VALUE =
  /\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|0\.0\.0\.0|host\.docker\.internal):3000(?!\d)/i;

// ─── The two Postgres servers on this box ──────────────────────────────────
//
// Until this round every QA database lived on `ripple-v2-db` — the OWNER'S
// Postgres container, the one that holds `ripplev2`. The role separation was
// real (non-superuser, `REVOKE ALL ON DATABASE ripplev2`) but the SERVER was
// shared, so a mistake on the QA side landed one `docker exec` away from the
// database the owner is recording against, and every round-5 reviewer could
// still classify `docker exec ripple-v2-db` as mistake-reachable.
//
// QA now has its own server: container `ripple-qa-db`, same image and same
// major version, on the `qa-internal` bridge, published on 127.0.0.1:5434
// ONLY. Nothing QA remains on 5433, so 5433 is simply a denied destination —
// the same shape as :3000 for HTTP, and for the same reason.
const OWNER_DB_PORT = "5433";
const DEFAULT_QA_DB_PORT = "5434";

/** The QA Postgres server's port. Knob-able (a second QA server, a rebuild on
 *  another port) the way QA_ORIGIN is, and 5433 is refused whatever it says. */
/** @param {Record<string, string | undefined>} [env] */
function qaDbPort(env = process.env) {
  const raw = env.QA_DB_PORT;
  return raw && raw.trim() ? raw.trim() : DEFAULT_QA_DB_PORT;
}

/** Everything wrong with a Postgres URL's PORT, as human sentences. Shared by
 *  the env assertion and the Prisma constructor rail so both say the same
 *  thing about the same address. */
/** @param {URL} url @param {string} label @param {Record<string, string | undefined>} env */
function postgresPortViolations(url, label, env) {
  if (url.port === OWNER_DB_PORT) {
    return [
      `${label} is on port ${OWNER_DB_PORT} — that is the owner's Postgres container (ripple-v2-db), which holds the ripplev2 he is recording against. QA has its own server on ${qaDbPort(env)} (ripple-qa-db); nothing QA lives on ${OWNER_DB_PORT} any more`,
    ];
  }
  if (url.port !== qaDbPort(env)) {
    return [`${label} port is ${url.port || "(default)"}, not the QA Postgres server's ${qaDbPort(env)}`];
  }
  return [];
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
  // Exact Wise API hosts only; the local adapter refuses monetary writes.
  "api.wise.com": "wise",
  "api.sandbox.transferwise.tech": "wise",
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

/** The lane's stub base. Per-lane, so it is read from the env the same way
 *  QA_ORIGIN is rather than hardcoded to 4100. */
/** @param {Record<string, string | undefined>} [env] */
function stubBase(env = process.env) {
  const raw = env.QA_STUB_BASE;
  return raw && raw.trim() ? raw.trim().replace(/\/+$/, "") : "http://localhost:4100";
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
  if (isLoopbackHost(url.hostname)) {
    // Round 3: loopback is allowed EXCEPT the owner's recording server.
    if (isOwnerServerPort(url.port)) return { kind: "deny", host: `${url.hostname}:${OWNER_SERVER_PORT}`, owner: true };
    return { kind: "allow" };
  }
  const service = stubServiceFor(url.hostname);
  if (service) return { kind: "rewrite", url: rewrittenUrl(url, service), service };
  return { kind: "deny", host: url.hostname };
}

function denialError(host) {
  if (String(host).endsWith(`:${OWNER_SERVER_PORT}`)) return ownerServerError(String(host));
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
/**
 * Everything wrong with one Postgres URL, as human sentences. Extracted from
 * rule 1 below so the PRISMA CONSTRUCTOR RAIL can reuse the identical rule:
 * the preload assertion is a one-shot check of `process.env.DATABASE_URL`, and
 * a URL handed to `new PrismaClient({datasources:{db:{url}}})` — or one written
 * into `process.env` after preload — never went past it. Same rule, two places.
 *
 * @param {string | undefined} rawDb
 * @param {string} [label]
 * @param {Record<string, string | undefined>} [env]
 */
function databaseUrlViolations(rawDb, label = "DATABASE_URL", env = process.env) {
  const bad = [];
  const say = (m) => bad.push(m);
  if (!rawDb) {
    say(`${label} is unset — a QA worktree with no DATABASE_URL resolves to the MAIN checkout's production pooler`);
    return bad;
  }
  let db = null;
  try { db = new URL(rawDb); } catch { /* handled below */ }
  if (!db) { say(`${label} is unparseable — refusing to guess`); return bad; }
  const name = db.pathname.replace(/^\//, "");
  if (!isLoopbackHost(db.hostname)) say(`${label} host is ${db.hostname}, not loopback`);
  for (const v of postgresPortViolations(db, label, env)) say(v);
  if (!name.includes("_qa")) say(`${label} database is "${name}" — a QA database name must contain _qa (the owner's is ripplev2)`);
  // The clone source. Nothing runs on it, so creating the next lane never has
  // to terminate a live backend the way it used to.
  if (name === "ripplev2_qa_template") say(`${label} is "ripplev2_qa_template" — that database exists only to be cloned by createdb-lane.sh; no process may run on it`);
  return bad;
}

/**
 * Does this `WORKER_ROLES` value resolve to EVERY role?
 *
 * The parser's rule, verbatim (`parseWorkerRoles`, lib/worker/roles.ts):
 * undefined or whitespace-only is ALL, and otherwise the value is split on
 * commas, each token trimmed, and the EMPTY ones dropped — if nothing survives
 * that, it is ALL as well. `",,,"`, `" , "` and `",  ,"` are therefore all ALL,
 * which is the half a `.trim() === ""` check could not see.
 *
 * Case and unknown tokens are deliberately not considered here: a token the
 * parser does not recognise makes it THROW at boot (its documented fail-loud
 * invariant), which is already loud. This function answers exactly one
 * question — "is this lane silently running the whole fleet?".
 *
 * ⚠️ Bound to the real parser by scripts/qa/guard/__tests__/qa-preflight.test.ts,
 * which runs both over one table. Change one, run that test.
 */
/** lib/worker/roles.ts VALID_ROLES. A copy because this preload cannot import
 *  TypeScript; the parity suite in the guard test pins the two together. */
const ALL_WORKER_ROLES = ["publish", "warmup", "scrape", "enrich", "housekeeping"];

function resolvesToAllRoles(raw) {
  if (raw === undefined || raw === null) return true;
  if (typeof raw !== "string") return true;
  const tokens = new Set(raw.split(",").map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0));
  // ⛔ 2026-10-29: now that a lane's own WORKER_ROLES wins over `.env.qa`, the
  // explicit full list (`publish,warmup,scrape,enrich,housekeeping`, any order,
  // case, spacing or duplicates) is the same fleet as unset — refuse it too.
  return tokens.size === 0 || ALL_WORKER_ROLES.every((r) => tokens.has(r));
}

function environmentViolations(env) {
  const bad = [];
  const say = (m) => bad.push(`qa-preflight: ${m}`);

  // 1. Database: loopback AND a _qa name. `lib/local-db-guard.ts` only checks
  //    loopback, which is why `ripplev2` and `ripplev2_qa` look alike to it.
  const rawDb = env.DATABASE_URL;
  for (const v of databaseUrlViolations(rawDb, "DATABASE_URL", env)) say(v);
  if (env.DIRECT_URL && env.DIRECT_URL !== rawDb) {
    let direct = null;
    try { direct = new URL(env.DIRECT_URL); } catch { /* fall through */ }
    if (!direct || !isLoopbackHost(direct.hostname) || !direct.pathname.replace(/^\//, "").includes("_qa")) {
      say("DIRECT_URL does not point at the same loopback _qa database as DATABASE_URL");
    } else {
      for (const v of postgresPortViolations(direct, "DIRECT_URL", env)) say(v);
    }
  }

  // 2. Redis: THIS LANE's container port, not another lane's and not the
  //    shared production instance.
  //
  //    ROUND 7. This used to be the literal `63801`, because there was one QA
  //    Redis. There is one PER LANE now: `getQueuePrefix()` returns `bull-dev`
  //    for every non-production environment and takes no knob, so two lanes on
  //    one Redis share one BullMQ keyspace and either worker can claim the
  //    other's job. A logical database (`…:63801/5`) does NOT separate them —
  //    `getRedisConnection()` rebuilds its options field by field and never
  //    copies `db` (measured; see scripts/qa/infra/env.sh) — so the separation
  //    is a server per lane, and the port is what identifies it.
  //
  //    FAIL CLOSED when QA_REDIS_PORT is unset. It is derived and exported by
  //    env.sh for every lane including the base one, so unset means the
  //    environment was assembled by something other than env.sh — and the one
  //    thing this check must never do is fall back to a default port and call
  //    another lane's Redis "the QA Redis".
  const rawRedis = env.REDIS_URL;
  const wantRedisPort = env.QA_REDIS_PORT;
  if (!rawRedis) say("REDIS_URL is unset");
  else {
    let redis = null;
    try { redis = new URL(rawRedis); } catch { /* handled below */ }
    if (!redis) say("REDIS_URL is unparseable — refusing to guess");
    else {
      // The loopback check first, and unconditionally: it is what refuses the
      // shared production Redis, and it must not be skipped by a missing knob.
      if (!isLoopbackHost(redis.hostname)) say(`REDIS_URL host is ${redis.hostname}, not loopback`);
      if (!wantRedisPort) {
        say("QA_REDIS_PORT is unset — this lane's Redis port is unknown, so REDIS_URL cannot be checked against it. Refusing to guess (source scripts/qa/infra/env.sh)");
      } else if (redis.port !== String(wantRedisPort)) {
        say(`REDIS_URL port is ${redis.port || "(default)"}, not ${wantRedisPort} — that is not THIS lane's QA Redis`);
      }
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

  // 3b. The stub base. PARALLEL LANES: each lane runs its own stub on its own
  //     port, so QA_STUB_BASE is a per-lane knob exactly like QA_ORIGIN — and
  //     an unasserted knob that aims every rewritten third-party call is the
  //     same shape of hazard BASE_URL was in round 3. Loopback only; :3000 is
  //     caught a second time by rule 10 below.
  const rawStub = env.QA_STUB_BASE;
  if (rawStub) {
    let stub = null;
    try { stub = new URL(rawStub); } catch { /* below */ }
    if (!stub) say(`QA_STUB_BASE is ${rawStub} — unparseable, refusing to guess`);
    else if (!isLoopbackHost(stub.hostname)) say(`QA_STUB_BASE host is ${stub.hostname}, not loopback — every rewritten third-party call would leave this box`);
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
  //
  //    ⛳ ASK THE PARSER'S QUESTION, NOT A SIMPLER ONE (2026-09-06). This read
  //    `!env.WORKER_ROLES || env.WORKER_ROLES.trim() === ""`, which is a
  //    STRICTLY WEAKER test than the thing it is guarding. `parseWorkerRoles`
  //    (lib/worker/roles.ts) splits on commas, trims each token and DROPS the
  //    empty ones — and when nothing survives that, it returns ALL_ROLES. So
  //    `WORKER_ROLES=",,,"` and `WORKER_ROLES=" , "` are non-empty strings that
  //    sailed past this guard and booted the entire fleet: escrow disburse
  //    every five minutes, metered RapidAPI ingest, the real email crons. The
  //    lane looked explicitly scoped and was not, which is worse than unset,
  //    because the banner below would have printed `roles=,,,` and read as
  //    deliberate.
  //
  //    `resolvesToAllRoles` below IS the parser's rule, not a second opinion
  //    about it. It cannot literally import `parseWorkerRoles`: this file is a
  //    `--require` preload that runs BEFORE any TypeScript loader, and pulling
  //    a transpiler in ahead of the egress guard would execute repo code
  //    through esbuild before a single rail is installed — a hole in the one
  //    thing this file exists to be. So the two are bound by a TEST instead:
  //    scripts/qa/guard/__tests__/qa-preflight.test.ts drives BOTH this
  //    function and the real `parseWorkerRoles` over the same table and fails
  //    the moment they disagree, which is a stronger guarantee than an import
  //    (an import still drifts if the parser's contract changes shape).
  if (resolvesToAllRoles(env.WORKER_ROLES)) {
    say(`WORKER_ROLES is ${env.WORKER_ROLES === undefined ? "unset" : `"${env.WORKER_ROLES}"`} — parseWorkerRoles resolves that to ALL roles (escrow disburse, metered scrape, real email crons). Set it explicitly, per lane`);
  }

  // 10. ROUND 3 — no variable may CARRY the owner's recording origin.
  //     Rule 3 above only inspects QA_ORIGIN, NEXTAUTH_URL and
  //     NEXT_PUBLIC_APP_URL. The variable that actually aims the browser is
  //     BASE_URL, and nothing looked at its VALUE: a fully sealed shell with
  //     `BASE_URL=http://localhost:3000` listed all 163 e2e tests against the
  //     owner's live tutorial session. Every base URL in this environment goes
  //     through the same check now, by scanning the whole env rather than by
  //     naming a list that the next variable falls off.
  //     Only the KEY and the matched origin are printed — never the value.
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string") continue;
    const hit = OWNER_ORIGIN_IN_VALUE.exec(value);
    if (!hit) continue;
    say(`${key} carries "http:${hit[0]}" — that is the owner's recording server, never a QA destination`);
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
      const req = originals["http:"].request.apply(http, rebuilt);
      if (url.protocol === "https:") {
        // SDKs such as stripe-node wait for secureConnect before ending an
        // HTTPS request. This classified provider target is now plain HTTP
        // on the approved loopback stub, so relay its first TCP connection.
        // Reused sockets are already connected: real TLS does not repeat the
        // handshake event there, and neither should this adapter.
        req.once("socket", (socket) => {
          if (socket.connecting) {
            socket.once("connect", () => socket.emit("secureConnect"));
          }
        });
      }
      return req;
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

/** The destination PORT of a `Socket.prototype.connect` call, or null when the
 *  call is a local IPC/unix-socket connect. Round 3: the host alone was not
 *  enough — loopback:3000 is the owner's recording server. */
function socketTargetPort(args) {
  const first = args[0];
  if (Array.isArray(first)) return socketTargetPort(first);
  if (first && typeof first === "object") {
    if (first.path) return null;
    return first.port === undefined || first.port === null ? null : String(first.port);
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) return null;
  return first === undefined || first === null ? null : String(first);
}

/** The unix-socket path of a `Socket.prototype.connect` call, or null. */
function socketUnixPath(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === "object" && first.path) return String(first.path);
  if (typeof first === "string" && !/^\d+$/.test(first)) return first;
  return null;
}

/** ⛔ THE CONTAINER CONTROL PLANE. `socketTargetHost` returns null for a unix
 *  socket and the comment called that "local by construction" — and the docker
 *  engine socket is the one unix socket on this box that is the opposite of
 *  local. Measured by the round-3 reviewer, from a fully guarded process:
 *  `net.connect("$HOME/.orbstack/run/docker.sock")` + a hand-written
 *  `GET /version` answered `HTTP/1.1 200 OK`, `GET /containers/json` listed the
 *  live containers, and the same socket accepts `POST /containers/create` —
 *  i.e. a container with unrestricted network and any host path mounted, below
 *  every rail in this file. `http.request({socketPath})` reaches it too.
 *
 *  Only the `docker` CLI (a child, already judged by subcommand AND by
 *  container name) may talk to the engine now. */
const DOCKER_SOCKET_PATH =
  /(?:^|\/)docker(?:[-.][\w.]+)?\.sock$|[\\/]\.(?:orbstack|colima|rd|docker|lima)[\\/]/i;

function isDockerControlSocket(p) {
  if (typeof p !== "string" || p.length === 0) return false;
  if (DOCKER_SOCKET_PATH.test(p)) return true;
  try {
    return DOCKER_SOCKET_PATH.test(require("node:fs").realpathSync(p));
  } catch {
    return false;
  }
}

function dockerSocketError(p) {
  return new Error(
    `qa-preflight: the docker engine socket (${p}) is refused — it is the host's CONTAINER CONTROL PLANE, not a local IPC endpoint. Through it a guarded process can create a container with unrestricted network and any host path mounted, which is below every rail in this file. Use the \`docker\` CLI, which is judged by subcommand and by container name.`,
  );
}

/** The options object a connect call was given, or null. This is where a
 *  caller-supplied `lookup` lives. */
function socketConnectOptions(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  return first && typeof first === "object" && !Array.isArray(first) ? first : null;
}

/** ⛔ A CUSTOM `lookup` DEFEATS A HOST-STRING CHECK. `net.Socket.prototype.
 *  connect` vets the host STRING, before resolution, and node lets the caller
 *  supply the resolver. Measured: `net.connect({host:"localhost", port:5599,
 *  lookup: (h,o,cb)=>cb(null,"10.0.0.123",4)})` CONNECTED to 10.0.0.123 and the
 *  reviewer's LAN sink logged the bytes. `installDnsGuard` is irrelevant there
 *  — a caller-supplied lookup never enters the dns module.
 *
 *  So the resolver is wrapped and vetted on its ANSWER. Both callback shapes
 *  (`address` and, with `all:true`, an array of `{address}`) are covered. */
function wrapLookupOption(options) {
  if (!options || typeof options.lookup !== "function" || options.lookup.__qaGuarded) return false;
  const original = options.lookup;
  const wrapped = function qaGuardedLookup(hostname, optionsOrCb, maybeCb) {
    const cb = typeof optionsOrCb === "function" ? optionsOrCb : maybeCb;
    const opts = typeof optionsOrCb === "function" ? {} : optionsOrCb;
    const vet = (err, address, family) => {
      if (err) return cb(err);
      const list = Array.isArray(address) ? address.map((a) => (a && a.address) || a) : [address];
      const bad = list.find((a) => a !== undefined && a !== null && !isLoopbackHost(String(a)));
      if (bad !== undefined) {
        return cb(
          new Error(
            `qa-preflight: a caller-supplied lookup resolved ${hostname} to ${bad}, which is not loopback. The socket floor vets the host STRING before resolution, so a custom resolver is vetted on its ANSWER.`,
          ),
        );
      }
      return cb(err, address, family);
    };
    return original.call(this, hostname, opts, vet);
  };
  wrapped.__qaGuarded = true;
  try {
    options.lookup = wrapped;
  } catch {
    return false;
  }
  return true;
}

function installSocketGuard() {
  const net = require("node:net");
  const originalConnect = net.Socket.prototype.connect;
  if (originalConnect.__qaGuarded) return;
  function qaGuardedSocketConnect(...args) {
    const unix = socketUnixPath(args);
    if (unix !== null && isDockerControlSocket(unix)) throw dockerSocketError(unix);
    const host = socketTargetHost(args);
    // Synchronous throw, with the host named: `net.connect` and `tls.connect`
    // both surface it to their caller, and undici turns it into a rejected
    // fetch — the same shape a denied fetch already had.
    if (host !== null && !isLoopbackHost(host)) throw denialError(host);
    if (host !== null && isOwnerServerPort(socketTargetPort(args))) {
      throw ownerServerError(`${host}:${OWNER_SERVER_PORT}`);
    }
    if (host !== null) {
      const options = socketConnectOptions(args);
      const custom = wrapLookupOption(options);
      // Belt and braces, and the rail that covers a `lookup` we could not
      // reach: node emits 'lookup' with the RESOLVED address and then checks
      // `if (!self.connecting) return;` before it opens the socket, so
      // destroying here happens strictly before any packet.
      // `host.docker.internal` legitimately resolves off-loopback, so the
      // platform's own answer for it is trusted — a caller-supplied resolver
      // for it never is.
      if (custom || String(host).toLowerCase() !== "host.docker.internal") {
        this.once("lookup", (err, address) => {
          if (!err && address && !isLoopbackHost(String(address))) {
            this.destroy(
              new Error(
                `qa-preflight: ${host} resolved to ${address}, which is not loopback — refused at the 'lookup' event, before connect`,
              ),
            );
          }
        });
      }
    }
    return originalConnect.apply(this, args);
  }
  qaGuardedSocketConnect.__qaGuarded = true;
  net.Socket.prototype.connect = qaGuardedSocketConnect;
}

// ─── Below the socket floor: raw bindings, UDP, DNS ────────────────────────
//
// "Floor" was the wrong word for a JS prototype patch, and three probes proved
// it. Each of these is the same shape: a door that never enters
// `net.Socket.prototype.connect`.

/** `process.binding("tcp_wrap")` still hands out the raw libuv handle node's
 *  own net module is built on. A guarded process used it to GET example.com.
 *  It is deprecated, nothing in this tree calls it, so the network bindings
 *  are refused by name. (`process.dlopen` is deliberately NOT refused: Prisma
 *  needs it, and that ceiling is why Prisma gets its own rail below.) */
const REFUSED_BINDINGS = new Set([
  "tcp_wrap", "udp_wrap", "pipe_wrap", "cares_wrap", "tls_wrap", "http_parser",
]);

function installProcessBindingGuard() {
  if (typeof process.binding !== "function" || process.binding.__qaGuarded) return;
  const original = process.binding.bind(process);
  const guarded = function qaGuardedBinding(name) {
    if (REFUSED_BINDINGS.has(String(name))) {
      throw new Error(
        `qa-preflight: process.binding("${name}") is refused — a raw libuv handle opens sockets without entering net.Socket.prototype.connect, which is how a guarded process reached example.com:80`,
      );
    }
    return original(name);
  };
  guarded.__qaGuarded = true;
  try { process.binding = guarded; } catch { /* frozen: nothing else to do */ }
}

/** UDP never touches `net.Socket`, so `dgram` was completely unguarded: an
 *  8-byte datagram left a fully guarded process for 1.1.1.1:53. Nothing in
 *  this tree speaks UDP today; that is a reason to deny it, not to skip it. */
function installDgramGuard() {
  const dgram = require("node:dgram");
  const proto = dgram.Socket.prototype;
  if (proto.send.__qaGuarded) return;
  const originals = { send: proto.send, connect: proto.connect };

  /** The first non-loopback host among the string arguments from `from` on.
   *  `send()`'s message is argument 0 and may itself be a string, so it is
   *  never inspected; every later string argument is a candidate address. */
  const remoteHost = (args, from) => {
    for (let i = from; i < args.length; i++) {
      const a = args[i];
      if (typeof a === "string" && !isLoopbackHost(a)) return a;
    }
    return null;
  };

  const wrap = (name, from) => {
    const fn = function qaGuardedDgram(...args) {
      const host = remoteHost(args, from);
      if (host !== null) throw denialError(host);
      return originals[name].apply(this, args);
    };
    fn.__qaGuarded = true;
    proto[name] = fn;
  };
  wrap("send", 1);
  wrap("connect", 1);
}

/** A DNS QUERY NAME is a payload channel, and `dns.resolve*` runs on c-ares —
 *  its own UDP socket in C, below every patch above. The doc used to claim
 *  "no payload leaves"; this makes that true at the JS layer by refusing to
 *  look up anything that is not loopback. Nothing legitimate here resolves a
 *  public name: the socket floor would refuse the connection anyway. */
function installDnsGuard() {
  const dns = require("node:dns");
  const denyDns = (host) =>
    new Error(`qa-preflight: DNS lookup of ${host} is not allowed — a query name is itself a payload channel`);

  const METHODS = [
    "lookup", "lookupService", "resolve", "resolve4", "resolve6", "resolveAny",
    "resolveCname", "resolveCaa", "resolveMx", "resolveNaptr", "resolveNs",
    "resolvePtr", "resolveSoa", "resolveSrv", "resolveTxt", "reverse",
  ];

  const patch = (target, promiseStyle) => {
    if (!target) return;
    for (const name of METHODS) {
      const original = target[name];
      if (typeof original !== "function" || original.__qaGuarded) continue;
      const fn = function qaGuardedDns(...args) {
        const host = args[0];
        if (typeof host === "string" && host && !isLoopbackHost(host)) {
          const err = denyDns(host);
          if (promiseStyle) return Promise.reject(err);
          const cb = args[args.length - 1];
          // Callback style: report asynchronously, the way a real DNS failure
          // arrives, so a caller's error path runs instead of its stack
          // unwinding from inside node's own net internals.
          if (typeof cb === "function") { process.nextTick(cb, err); return undefined; }
          throw err;
        }
        return original.apply(this, args);
      };
      fn.__qaGuarded = true;
      try { target[name] = fn; } catch { /* getter-only: leave it */ }
    }
  };

  patch(dns, false);
  patch(dns.Resolver && dns.Resolver.prototype, false);
  patch(dns.promises, true);
  patch(dns.promises && dns.promises.Resolver && dns.promises.Resolver.prototype, true);
}

// ─── The Prisma rail — the one native client this repo has ──────────────────
//
// The socket patch does NOT cover Prisma. Its query engine is a Rust addon
// with its own TCP stack: a guarded process handed `new PrismaClient({
// datasources:{db:{url:"postgresql://qa:qa@10.0.0.123:5599/x"}}})` completed
// the connection and wrote the Postgres SSLRequest packet to a non-loopback
// address, and a counting patch on `net.Socket.prototype.connect` logged
// nothing. So Postgres had ONE rail — the preload-time env assertion — and a
// URL passed programmatically, or written into `process.env` after preload,
// had none at all.
//
// The seam that IS in JavaScript is the constructor. Every Prisma connection
// in this process is configured there, so the URL is asserted there with the
// SAME rule the env assertion uses. That is the second rail.

/** The connection URL a `new PrismaClient(options)` will actually use.
 *  @param {any} options
 *  @param {Record<string, string | undefined>} [env] */
function prismaUrlOf(options, env = process.env) {
  if (options && typeof options === "object") {
    const explicit =
      (options.datasources && options.datasources.db && options.datasources.db.url) ||
      options.datasourceUrl;
    if (explicit) return String(explicit);
  }
  return env.DATABASE_URL;
}

/**
 * What is wrong with a Prisma connection URL, as human sentences.
 *
 * ⚠️ This is NARROWER than `databaseUrlViolations` on purpose, and the
 * difference is measured, not guessed. The env rule demands a `_qa` name of
 * `DATABASE_URL`, because that is the one database the whole process runs on.
 * A constructor rule that demanded the same refused
 * `app/api/__tests__/roster-query-shapes.test.ts`, which builds a REAL client on
 * `postgresql://u:p@127.0.0.1:1/db?connect_timeout=1` precisely so it can
 * exercise Prisma's client-side argument validation and never connect. That is
 * not a hazard; refusing it is a false positive.
 *
 * The two things that ARE hazards, both proven live:
 *   1. a NON-LOOPBACK host — the reviewer's `10.0.0.123:5599` completed a TCP
 *      connection and wrote the Postgres SSLRequest packet;
 *   2. a database on the SAME SERVER as the lane database whose name is not a
 *      `_qa` one — that server is the owner's `ripple-v2-db` container, and
 *      `ripplev2` on it is the database he is recording against.
 * @param {string | undefined} rawUrl
 * @param {Record<string, string | undefined>} [env]
 */
function prismaUrlViolations(rawUrl, env = process.env) {
  const bad = [];
  if (!rawUrl) return ["no connection URL at all — neither datasources.db.url, datasourceUrl, nor DATABASE_URL"];
  let url = null;
  try { url = new URL(String(rawUrl)); } catch { /* below */ }
  if (!url) return ["the connection URL is unparseable — refusing to guess"];
  if (!isLoopbackHost(url.hostname)) {
    bad.push(`host is ${url.hostname}, not loopback — Prisma's engine is a native addon and would open that socket itself`);
    return bad;
  }
  if (url.port === OWNER_DB_PORT) {
    // Round 6. The name rule below only ever caught `ripplev2`; every other
    // database on the owner's server passed it. The server itself is the thing
    // QA has no business on now that it has its own.
    bad.push(`is on port ${OWNER_DB_PORT} — the owner's Postgres container (ripple-v2-db). QA runs on ${qaDbPort(env)}`);
    return bad;
  }
  const name = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (name === "ripplev2_qa_template") {
    bad.push('database is "ripplev2_qa_template" — that database exists only to be cloned by createdb-lane.sh; no process may run on it');
  }
  // The lane server, taken from the sealed DATABASE_URL rather than hardcoded.
  let lanePort = null;
  try { lanePort = new URL(String(env.DATABASE_URL)).port; } catch { /* no lane URL: the env assertion already refused */ }
  if (lanePort && url.port === lanePort && !name.includes("_qa")) {
    bad.push(`database is "${name}" on the lane server (port ${lanePort}) and its name does not contain _qa — that server holds the owner's ripplev2`);
  }
  return bad;
}

/** Throw unless a Prisma connection URL is one this process may open.
 *  @param {any} options
 *  @param {Record<string, string | undefined>} [env] */
function assertQaPrismaUrl(options, env = process.env) {
  const url = prismaUrlOf(options, env);
  const violations = prismaUrlViolations(url, env);
  if (violations.length === 0) return;
  throw new Error(
    [
      "qa-preflight: refusing to construct a PrismaClient.",
      ...violations.map((v) => `  PrismaClient connection URL ${v}`),
      "",
      "  Prisma's query engine is a native addon — it opens its own sockets and",
      "  never enters the socket guard, so this constructor is the rail.",
    ].join("\n"),
  );
}

/** Wrap the `PrismaClient` on one module's exports, in place. */
function guardPrismaExports(exports) {
  if (!exports || typeof exports !== "object") return;
  let Original;
  try { Original = exports.PrismaClient; } catch { return; }
  if (typeof Original !== "function" || Original.__qaGuarded) return;
  class GuardedPrismaClient extends Original {
    constructor(options) {
      assertQaPrismaUrl(options);
      super(options);
    }
  }
  Object.defineProperty(GuardedPrismaClient, "name", { value: "PrismaClient" });
  GuardedPrismaClient.__qaGuarded = true;
  try {
    Object.defineProperty(exports, "PrismaClient", {
      value: GuardedPrismaClient,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } catch { /* frozen exports: the env assertion is still the first rail */ }
}

/** Every CJS module goes through `Module.prototype.load`, whether it was
 *  reached by `require` or by an ESM `import` of a CommonJS package — which
 *  `Module._load` alone does not cover, and `@prisma/client` is imported both
 *  ways in this tree. */
const PRISMA_CLIENT_FILE = /[\\/](?:@prisma|\.prisma)[\\/]client[\\/]/;

// ─── The Playwright rail — a browser launched from a SCRIPT ────────────────
//
// The browser's rail lived in `playwright.config.ts` `use.proxy`, which only
// the TEST RUNNER reads. Measured by the round-3 reviewer, from a fully
// guarded node process: `chromium.launch({headless:true})` then
// `page.goto('https://example.com/')` -> `NO-PROXY NAVIGATION: 200 Example
// Domain`. The documented entry point was covered and an ad-hoc browser script
// was not — and an ad-hoc browser script is exactly what a hunter writes.
//
// So the rail moves into the guard, on the same `Module.prototype.load` hook
// Prisma uses. Two layers, because each covers what the other cannot:
//   1. the dead loopback PROXY is merged into every launch(), so a request
//      that never reaches a route still cannot leave;
//   2. a route on '**/*' ABORTS anything that is not loopback, and anything on
//      the owner's :3000 — synchronously, in the browser, before a connection.
//      `abort("blockedbyclient")` is chosen so the failure NAMES this rail
//      (`net::ERR_BLOCKED_BY_CLIENT`) instead of looking like a proxy fault.

const PLAYWRIGHT_MODULE_FILE = /[\\/]node_modules[\\/]playwright(?:-core)?[\\/]index\.js$/;

// ⛔ ROUND 5: THE `index.js` HOOK ABOVE NEVER SEES THE PLAYWRIGHT **CLI**, AND
// THE CLI IS THE ONE PLAYWRIGHT COMMAND THE OWNER'S GLOBAL CLAUDE.md TELLS A
// HUNTER TO TYPE ("when you change UI, capture the changed state:
// `npx playwright screenshot …`"). Measured from a fully sealed shell, with the
// `playwright railed` banner printed in the very same process:
//   npx playwright screenshot --browser chromium https://example.com out.png
//     -> exit=0, and out.png was 16577 bytes of the REAL example.com page
//   npx playwright screenshot --browser chromium http://10.0.0.123:5811/pw-before
//     -> the LAN sink logged `HTTP GET /pw-before from 10.0.0.123`
// Root cause: `node_modules/playwright/cli.js` requires `./lib/program`, which
// reaches the browser through `playwright-core/lib/coreBundle.js` — a single
// bundled file whose INTERNAL `playwright = createInProcessPlaywright()` is what
// `lookupBrowserType()` reads. `playwright-core/index.js` is merely
// `require('./lib/coreBundle').inprocess.playwright`, so it is the SAME object —
// the CLI just never loads the file the old regex matched.
//
// So hook the bundle too and rail `inprocess.playwright`. Both layers then
// apply to the CLI exactly as they do to a hand-written script: the dead
// loopback proxy is merged into the `launch()` the CLI performs, and
// `railPlaywrightBrowser` puts the aborting route on the context the CLI opens
// through `browser.newContext()`.
const PLAYWRIGHT_CORE_BUNDLE_FILE =
  /[\\/]node_modules[\\/]playwright-core[\\/]lib[\\/]coreBundle\.js$/;

/** The in-process Playwright object a bundled `playwright-core` hands its own
 *  CLI. Null on a version that moved the seam — which is why
 *  `qa-preflight.test.ts` runs the real CLI against the LAN-shaped host and
 *  fails if it is ever unrailed again. */
function coreBundlePlaywright(exports) {
  try {
    return exports && exports.inprocess ? exports.inprocess.playwright : null;
  } catch {
    return null;
  }
}

const PLAYWRIGHT_PROXY = Object.freeze({
  server: "http://127.0.0.1:1",
  bypass: "localhost,127.0.0.1,::1",
});

/** Should the browser be allowed to make this request? Loopback only, and
 *  never the owner's recording server. */
function browserRequestAllowed(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    return false;
  }
  if (url.protocol === "data:" || url.protocol === "blob:" || url.protocol === "about:") return true;
  if (!isLoopbackHost(url.hostname)) return false;
  return !isOwnerServerPort(url.port);
}

// A spec can unroute during its in-flight fulfill; an already-handled route leaves nothing for the rail to decide.
function ignoreRouteAlreadyHandled(err) {
  if (err && typeof err.message === "string" && err.message.includes("Route is already handled!")) return;
  throw err;
}

function railPlaywrightContext(context) {
  if (!context || context.__qaRailed) return context;
  context.__qaRailed = true;
  const routed = context.route("**/*", (route) => {
    const url = route.request().url();
    if (browserRequestAllowed(url)) return route.continue().catch(ignoreRouteAlreadyHandled);
    return route.abort("blockedbyclient").catch(ignoreRouteAlreadyHandled);
  });
  return Promise.resolve(routed).then(() => context);
}

function railPlaywrightBrowser(browser) {
  if (!browser || browser.__qaRailed) return browser;
  browser.__qaRailed = true;
  const originalNewContext = browser.newContext.bind(browser);
  const originalNewPage = browser.newPage.bind(browser);
  browser.newContext = async (...args) => railPlaywrightContext(await originalNewContext(...args));
  browser.newPage = async (...args) => {
    const page = await originalNewPage(...args);
    await railPlaywrightContext(page.context());
    return page;
  };
  return browser;
}

/** Wrap every `BrowserType` on one playwright module's exports, in place. The
 *  patch is on the INSTANCE, not the prototype: `playwright` and
 *  `playwright-core` hand out different BrowserType instances. */
function guardPlaywrightExports(exports) {
  if (!exports || typeof exports !== "object") return;
  for (const key of ["chromium", "firefox", "webkit"]) {
    let browserType;
    try {
      browserType = exports[key];
    } catch {
      continue;
    }
    if (!browserType || typeof browserType.launch !== "function" || browserType.__qaGuarded) continue;
    const originalLaunch = browserType.launch.bind(browserType);
    const originalPersistent =
      typeof browserType.launchPersistentContext === "function"
        ? browserType.launchPersistentContext.bind(browserType)
        : null;
    browserType.launch = async (options = {}) =>
      railPlaywrightBrowser(await originalLaunch({ ...options, proxy: options.proxy || PLAYWRIGHT_PROXY }));
    if (originalPersistent) {
      browserType.launchPersistentContext = async (dir, options = {}) =>
        railPlaywrightContext(
          await originalPersistent(dir, { ...options, proxy: options.proxy || PLAYWRIGHT_PROXY }),
        );
    }
    browserType.__qaGuarded = true;
  }
}

function installPrismaGuard() {
  const Module = require("node:module");
  const originalLoad = Module.prototype.load;
  if (originalLoad.__qaGuarded) return;
  function qaGuardedModuleLoad(filename) {
    const result = originalLoad.call(this, filename);
    const name = String(filename);
    if (PRISMA_CLIENT_FILE.test(name)) guardPrismaExports(this.exports);
    if (PLAYWRIGHT_MODULE_FILE.test(name)) guardPlaywrightExports(this.exports);
    if (PLAYWRIGHT_CORE_BUNDLE_FILE.test(name)) guardPlaywrightExports(coreBundlePlaywright(this.exports));
    return result;
  }
  qaGuardedModuleLoad.__qaGuarded = true;
  Module.prototype.load = qaGuardedModuleLoad;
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
  // ⚠️ ROUND 4 added `tsc`. It is `node_modules/.bin/tsc`, a node script that
  // inherits the guard like every other launcher — and it was NOT on this list,
  // so `qa.sh tsc --noEmit` was refused and npm swallowed the spawn error: the
  // sealed type-check exited 0.15s with nothing but the banner. The one command
  // that used to need a heap prefix has to have a working door, or the ceiling
  // this round closes reopens as "the wrapper does not work".
  "node", "npm", "npx", "pnpm", "yarn", "tsx", "tsc", "next", "prisma", "vitest", "playwright",
]);

/** Local tools, taken from the spawn call sites in this tree (`git` in
 *  lib/__tests__/no-nul-bytes-in-source.test.ts, `tar` in
 *  lib/portfolio/skill-output-cache.ts, `which` in worker/scrape.ts and
 *  worker/example-video.ts).
 *
 *  ⚠️ "Local tools with no network reach" was WRONG about two of them, and
 *  `git ls-remote https://example.com/` proved it: a guarded process got
 *  git's verdict on a real HTTPS response. `git` and `docker` are network
 *  clients, so they are allow-listed BY SUBCOMMAND (`assertArgsLocal` below):
 *  the local verbs this tree actually uses pass, and clone/fetch/push/pull/
 *  ls-remote, `docker pull|push|build|run|login`, and any argument carrying a
 *  URL or an scp-style `user@host:path` are refused. */
const LOCAL_TOOLS = new Set([
  "git", "tar", "which", "ls", "cat", "cp", "mv", "mkdir", "rm", "chmod",
  "dirname", "basename", "uname", "sw_vers", "printf", "echo", "docker",
]);

/** Playwright launches its browser as a child. The browser is the thing under
 *  test and it drives the QA origin, so it is allowed — and it is a stated
 *  ceiling: a page it loads can fetch whatever the page asks for. */
const BROWSERS = new Set([
  "Chromium", "chrome", "Google Chrome", "Google Chrome for Testing",
  // ⚠️ `chrome-headless-shell` (hyphens) is the binary Playwright ACTUALLY
  // launches for `headless: true`, which is the config default. Listing only
  // the underscore form meant `qa.sh playwright` — the one documented entry
  // point — died at browser launch with "child process chrome-headless-shell
  // is not allowed". Both spellings, plus the driver's helper processes.
  "headless_shell", "chrome-headless-shell", "chrome_crashpad_handler",
  // ⛔ 2026-10-29: "ffmpeg-mac-arm64" is gone. Playwright's real recorder is
  // `ffmpeg-<rev>/ffmpeg-mac` and this tree records no video, so the name only
  // ever let a planted ffmpeg copy in the cache run with no argv rail.
  "crashpad_handler", "firefox", "webkit", "pw_run.sh",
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

/** ⛔ ROUND 3: `node_modules` IS USER-WRITABLE, so "anything under this repo's
 *  node_modules runs" was much weaker than the stated ceiling ("a copy inside
 *  /usr/bin"). Measured: writing `<repo>/node_modules/.qa-escape-probe`,
 *  chmod 755, and execFileSync-ing it ran a `curl https://example.com/` and
 *  printed `200` from a fully guarded process.
 *
 *  So the allowance is narrowed to `node_modules/.bin/*` plus an explicit
 *  package list — the lockfile-pinned toolchain that actually ships binaries.
 *  Everything else under node_modules is judged by the ordinary name rule. */
const TOOLCHAIN_PACKAGES = new Set([
  "esbuild", "prisma", "playwright", "playwright-core", "next", "typescript",
  "tsx", "vitest", "vite", "sharp", "ffmpeg-static",
]);
const TOOLCHAIN_SCOPES = new Set(["@esbuild", "@prisma", "@playwright", "@vitest"]);

// The worker probes downloaded media with this optional platform dependency,
// and renders filmstrip/cover stills with its @ffmpeg-installer sibling.
// Permit one installed file per tool, not every executable in the scope.
function isPinnedInstallerBinary(p, tool) {
  const fs = require("node:fs"), path = require("node:path");
  const pkg = `@${tool}-installer/${process.platform}-${process.arch}`;
  const dir = path.join(REPO_ROOT, "node_modules", pkg);
  const expected = path.join(dir, tool);
  if (path.resolve(String(p)) !== expected) return false;
  try {
    const stat = fs.lstatSync(expected);
    if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(expected) !== expected) return false;
    if (process.getuid && stat.uid !== process.getuid()) return false;
    const installed = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    const lock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package-lock.json"), "utf8"));
    const pinned = lock.packages?.[`node_modules/${pkg}`];
    return installed.name === pkg && installed.version === pinned?.version && /^sha512-/.test(pinned?.integrity || "");
  } catch { return false; }
}
const isPinnedFfprobe = (p) => isPinnedInstallerBinary(p, "ffprobe");
const isPinnedFfmpeg = (p) => isPinnedInstallerBinary(p, "ffmpeg");

// ─── The media rails apply by IDENTITY, not by path ────────────────────────
//
// ⛔ 2026-10-29 review: `node_modules/.bin/*` and every TOOLCHAIN package are
// allowed by path, so a hard link or a copy of the pinned ffmpeg placed there
// ran with NO argument rail. The rail now follows the binary: the pinned file
// itself, any hard link to it (same dev+ino), or a byte-identical copy (same
// size, then same sha256 — hashed only on a size match, cached per inode).
// Ceiling: a MODIFIED copy is a different binary and is judged by the ordinary
// allow-list only. The pinned binary itself is not hashed against anything
// external — the lockfile's sha512 is of the npm tarball, not of this file.
const PINNED_IDENTITY = new Map();
const COPY_VERDICT = new Map();
function sha256File(p) {
  return require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(p)).digest("hex");
}
function pinnedIdentity(tool) {
  if (PINNED_IDENTITY.has(tool)) return PINNED_IDENTITY.get(tool);
  const fs = require("node:fs"), path = require("node:path");
  const p = path.join(REPO_ROOT, "node_modules", `@${tool}-installer/${process.platform}-${process.arch}`, tool);
  let id = null;
  try { const st = fs.statSync(p); if (st.isFile()) id = { dev: st.dev, ino: st.ino, size: st.size, sha: null, path: p }; }
  catch { /* not installed */ }
  PINNED_IDENTITY.set(tool, id);
  return id;
}
function isMediaTool(p, tool) {
  if (p === null || p === undefined) return false;
  const id = pinnedIdentity(tool);
  if (!id) return false;
  let st;
  try { st = require("node:fs").statSync(String(p)); } catch { return false; }
  if (!st.isFile()) return false;
  if (st.dev === id.dev && st.ino === id.ino) return true;
  if (st.size !== id.size) return false;
  const key = `${tool}:${st.dev}:${st.ino}:${st.mtimeMs}`;
  if (!COPY_VERDICT.has(key)) {
    try { id.sha ??= sha256File(id.path); COPY_VERDICT.set(key, sha256File(String(p)) === id.sha); }
    catch { COPY_VERDICT.set(key, true); } // unreadable but same size: fail closed, rail it
  }
  return COPY_VERDICT.get(key);
}
const isFfmpegBinary = (p) => isMediaTool(resolveBinaryPath(p) ?? p, "ffmpeg");
const isFfprobeBinary = (p) => isMediaTool(resolveBinaryPath(p) ?? p, "ffprobe");

// ─── ffmpeg: an EXACT-SHAPE allow-list of the argv this tree sends ─────────
//
// ⛔ 2026-10-29 review, reproduced against a loopback listener: the first
// version of this rail was a DENYLIST, and filtergraph sources open their own
// inputs (`amovie=`, `movie@x=`, `-filter_complex_script <file>`), so the
// `-protocol_whitelist` in front of `-i` never applied to them and the regex
// missed every one. So, like ffprobe: only the argv shapes the real call sites
// build, token for token, with numeric parameters as the only free values.
//   filmstrip  lib/posts/filmstrip.ts         buildFrameArgs, buildTileArgs
//   cover      lib/posts/cover-render.ts      buildCoverCropArgs
//   asr        lib/asr/extract-audio.ts       extractAudio, splitAudio
//   instagram  lib/posting/transcode-for-instagram.ts  remuxStreamCopy, reencodeToCompliant
//   lesson     lib/community/lesson-transcode.ts  buildLessonTranscodeArgs, buildLessonRemuxArgs
// A new call site is refused in QA until its shape is added here.
// (lib/transcode.ts drives fluent-ffmpeg and has no importer; it is refused.)
// Every `-i` must be an existing local file (or a `%0Nd` frame pattern) and
// every output a local path, both absolute and inside this worktree or the
// temp dir as it was when the guard loaded; each `-i` gets
// `-protocol_whitelist file,pipe` in front of it.
const QA_TMP_AT_LOAD = require("node:os").tmpdir();
const FF_SEP = "\u0001";
const FF_IN = "\u0002IN";
const FF_OUT = "\u0002OUT";
const SEEK = /\d+\.\d{3}/;
const N = /\d+/;
const KBPS = /\d+k/;
const FRAME_VF = /scale=\d+:\d+:force_original_aspect_ratio=decrease,pad=\d+:\d+:\(ow-iw\)\/2:\(oh-ih\)\/2:color=0x101010/;
const TILE_VF = /tile=\d+x1/;
const COVER_VF = /crop=\d+:\d+:\d+:\d+,scale='min\(\d+,iw\)':-2/;
const LESSON_VF = /scale='if\(gte\(iw,ih\),min\(\d+,iw\),-2\)':'if\(gte\(iw,ih\),-2,min\(\d+,ih\)\)'/;
const FFMPEG_SHAPES = {
  "filmstrip-frame": ["-hide_banner", "-loglevel", "error", "-ss", SEEK, "-i", FF_IN, "-frames:v", "1", "-vf", FRAME_VF, "-q:v", "4", "-y", FF_OUT],
  "filmstrip-tile": ["-hide_banner", "-loglevel", "error", "-start_number", "0", "-i", FF_IN, "-vf", TILE_VF, "-frames:v", "1", "-q:v", "5", "-y", FF_OUT],
  "cover-crop": ["-hide_banner", "-loglevel", "error", "-ss", SEEK, "-i", FF_IN, "-frames:v", "1", "-vf", COVER_VF, "-q:v", "3", "-y", FF_OUT],
  "asr-extract": ["-nostdin", "-y", "-v", "error", "-i", FF_IN, "-vn", "-sn", "-dn", "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "libopus", "-b:a", KBPS, "-vbr", "off", "-f", "ogg", FF_OUT],
  "asr-split": ["-nostdin", "-y", "-v", "error", "-i", FF_IN, "-f", "segment", "-segment_time", N, "-reset_timestamps", "1", "-c", "copy", FF_OUT],
  "instagram-remux": ["-y", "-i", FF_IN, "-c", "copy", "-movflags", "+faststart", "-map_metadata", "-1", FF_OUT],
  "instagram-reencode": ["-y", "-i", FF_IN, "-c:v", "libx264", "-crf", N, "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", KBPS, "-movflags", "+faststart", "-map_metadata", "-1", FF_OUT],
  "lesson-transcode": ["-y", "-i", FF_IN, { opt: ["-vf", LESSON_VF] }, "-c:v", "libx264", "-crf", N, "-preset", "veryfast", "-profile:v", "high", "-pix_fmt", "yuv420p", { opt: ["-r", N] }, { alt: [["-an"], ["-c:a", "aac", "-b:a", KBPS, "-ac", "2"]] }, "-movflags", "+faststart", "-threads", N, "-max_muxing_queue_size", N, FF_OUT],
  "lesson-remux": ["-y", "-i", FF_IN, "-c", "copy", "-movflags", "+faststart", "-max_muxing_queue_size", N, FF_OUT],
};
function compileShape(parts) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tok = (p) =>
    typeof p === "string" ? FF_SEP + esc(p)
    : p instanceof RegExp ? FF_SEP + `(?:${p.source})`
    : p.opt ? `(?:${p.opt.map(tok).join("")})?`
    : `(?:${p.alt.map((a) => a.map(tok).join("")).join("|")})`;
  return new RegExp(`^${parts.map(tok).join("")}$`);
}
const FFMPEG_SHAPE_RES = Object.entries(FFMPEG_SHAPES).map(([name, parts]) => [name, compileShape(parts)]);

function mediaRoots(roots = [REPO_ROOT, QA_TMP_AT_LOAD]) {
  const fs = require("node:fs");
  return roots.flatMap((r) => { try { return [fs.realpathSync(r)]; } catch { return []; } });
}
function underRoot(real, roots) {
  const sep = require("node:path").sep;
  return roots.some((r) => real === r || real.startsWith(r + sep));
}
/**
 * Throws unless `p` is an absolute local path inside the media roots, and
 * returns the CANONICAL path that was checked — the caller hands ffmpeg that
 * string, not the original, so a directory symlink swapped in after the
 * check is not followed (2026-10-29, F5).
 *
 * ⛔ 2026-10-29, reproduced:
 *  - an OUTPUT may only go to the temp dir. REPO_ROOT as an output root let
 *    the instagram-remux shape overwrite a tracked `*.ts` (MPEG-TS muxer) or
 *    name the guard file itself. Inputs may still be repo fixtures.
 *  - a HARD LINK is refused on either side (nlink > 1). realpath does not
 *    follow one, so tmp/hl.mp4 linked to ~/victim.mp4 passed and ffmpeg
 *    truncated the victim in $HOME. For a `%0Nd` pattern every existing match
 *    in the directory is checked the same way.
 * Ceiling: a race that replaces a REAL directory component, or the target
 * itself, between this check and ffmpeg's open is not closed — that needs an
 * fd-passing spawn, not a path.
 */
function assertFfmpegLocalPath(p, role) {
  const fs = require("node:fs"), path = require("node:path");
  const refuse = (why) => { throw new Error(`qa-preflight: ffmpeg ${role} "${String(p).slice(0, 120)}" refused — ${why}`); };
  if (typeof p !== "string" || !p.startsWith("/") || /[\0\n\r]/.test(p)) refuse("not an absolute local path");
  const base = path.basename(p);
  const pattern = base.includes("%");
  if (pattern && !/^[A-Za-z0-9._-]*%0\dd[A-Za-z0-9._-]*$/.test(base)) refuse("only a %0Nd frame pattern may contain %");
  let dir;
  try { dir = fs.realpathSync(path.dirname(p)); } catch { refuse("its directory does not exist"); }
  const roots = role === "input" ? mediaRoots() : mediaRoots([QA_TMP_AT_LOAD]);
  if (!underRoot(dir, roots)) refuse(`it is outside ${roots.join(" and ")}`);
  const onlyPlainFile = (st) => {
    if (!st.isFile()) refuse("it exists and is not a regular file");
    if (st.nlink > 1) refuse("it is a hard link, which can point outside the media roots");
  };
  if (pattern) {
    const [pre, digits, post] = base.split(/%0(\d)d/);
    const re = new RegExp(`^${pre.replace(/\./g, "\\.")}\\d{${digits},}${post.replace(/\./g, "\\.")}$`);
    for (const entry of fs.readdirSync(dir)) if (re.test(entry)) onlyPlainFile(fs.lstatSync(path.join(dir, entry)));
    return path.join(dir, base);
  }
  const target = path.join(dir, base);
  if (role === "input") {
    let real;
    try { if (!fs.statSync(target).isFile()) throw new Error("x"); real = fs.realpathSync(target); }
    catch { refuse("it is not an existing local file"); }
    if (!underRoot(real, roots)) refuse("it links outside the media roots");
    onlyPlainFile(fs.statSync(real));
    return real;
  }
  let st = null;
  try { st = fs.lstatSync(target); } catch { /* a new file */ }
  if (st) onlyPlainFile(st);
  return target;
}

/** The shape name an ffmpeg argv matches, or a throw. Exported for tests. */
const ffmpegShape = (args) => ffmpegCanonical(args).shape;

/** { shape, args } — args with every path replaced by the canonical path
 *  that was checked, which is what ffmpeg is actually handed. */
function ffmpegCanonical(args) {
  if (!Array.isArray(args) || args.length < 2 || args.some((a) => typeof a !== "string" || /[\u0001\u0002]/.test(a))) {
    throw new Error("qa-preflight: ffmpeg accepts only the worker's argv shapes (see FFMPEG_SHAPES)");
  }
  const last = args.length - 1;
  const canonical = [...args];
  const shaped = args.map((a, i) => {
    if (i > 0 && args[i - 1] === "-i") { canonical[i] = assertFfmpegLocalPath(a, "input"); return FF_IN; }
    if (i === last) { canonical[i] = assertFfmpegLocalPath(a, "output"); return FF_OUT; }
    return a;
  });
  const line = FF_SEP + shaped.join(FF_SEP);
  const hit = FFMPEG_SHAPE_RES.find(([, re]) => re.test(line));
  if (!hit) {
    throw new Error(`qa-preflight: ffmpeg argv matches none of the worker's shapes (${Object.keys(FFMPEG_SHAPES).join(", ")}) — refused: ${args.join(" ").slice(0, 160)}`);
  }
  return { shape: hit[0], args: canonical };
}

function localFfmpegArgs(file, args, options, effectiveBin = file) {
  const direct = isFfmpegBinary(file);
  if (!direct && isFfmpegBinary(effectiveBin)) {
    throw new Error("qa-preflight: wrapped ffmpeg invocation is refused; use direct execFile/spawn");
  }
  if (!direct) return args;
  if (options?.shell) throw new Error("qa-preflight: ffmpeg must use execFile/spawn with local-file arguments, not a shell");
  const safe = ffmpegCanonical(args).args;
  return safe.flatMap((a, i) => (i > 0 && safe[i - 1] === "-i" ? [a] : a === "-i" ? ["-protocol_whitelist", "file,pipe", a] : [a]));
}

/** Both pinned media tools' argument rails, in one call. */
const localMediaArgs = (file, args, options, bin) =>
  localFfmpegArgs(file, localFfprobeArgs(file, args, options, bin), options, bin);

function localFfprobeArgs(file, args, options, effectiveBin = file) {
  const directProbe = isFfprobeBinary(file);
  if (!directProbe && isFfprobeBinary(effectiveBin)) {
    throw new Error("qa-preflight: wrapped ffprobe invocation is refused; use direct execFile/spawn");
  }
  if (!directProbe) return args;
  const fs = require("node:fs");
  const expected = ["-v", "error", "-print_format", "json", "-show_format", "-show_streams"];
  const input = args[expected.length];
  if (options?.shell || args.length !== expected.length + 1 ||
      expected.some((value, index) => args[index] !== value) ||
      typeof input !== "string" || /^[a-z][a-z0-9+.-]*:/i.test(input)) {
    throw new Error("qa-preflight: ffprobe accepts only the worker's local-file probe arguments");
  }
  try { if (!fs.statSync(input).isFile()) throw new Error("not a file"); }
  catch { throw new Error("qa-preflight: ffprobe input must be an existing local file"); }
  // Even a local playlist may reference a remote URL. Restrict protocols in
  // the native process, where a Node socket preload cannot follow it.
  return ["-protocol_whitelist", "file,pipe", ...args];
}

/** null when `p` is not a node_modules path at all; otherwise the verdict on
 *  it. `.../node_modules/a/node_modules/@esbuild/x/bin/esbuild` is judged on
 *  the INNERMOST package, and on THIS repo's node_modules as the root. */
function toolchainAllowance(p) {
  const norm = String(p).replace(/\\/g, "/");
  const at = norm.indexOf("/node_modules/");
  if (at === -1) return null;
  const root = norm.slice(0, at);
  if (root !== String(REPO_ROOT).replace(/\\/g, "/")) {
    return { ok: false, why: `it is under a node_modules that is not this repo's (${root}/node_modules)` };
  }
  const inner = norm.slice(at + "/node_modules/".length).split("/node_modules/").pop();
  const seg = inner.split("/");
  if (seg[0] === ".bin") return { ok: true };
  const scope = seg[0].startsWith("@") ? seg[0] : null;
  const pkg = scope ? `${scope}/${seg[1] ?? ""}` : seg[0];
  if (scope === "@ffprobe-installer" && isPinnedFfprobe(p)) return { ok: true };
  if (scope === "@ffmpeg-installer" && isPinnedFfmpeg(p)) return { ok: true };
  if (TOOLCHAIN_PACKAGES.has(pkg) || (scope && TOOLCHAIN_SCOPES.has(scope))) return { ok: true };
  return {
    ok: false,
    why: `node_modules/${pkg} is not one of the lockfile-pinned toolchain packages (${[...TOOLCHAIN_PACKAGES].join(", ")}, ${[...TOOLCHAIN_SCOPES].map((s) => `${s}/*`).join(", ")}) and it is not node_modules/.bin`,
  };
}

/** The real binary a spawn will run AND the arguments it will run with: a
 *  shell's `-c` command is unwrapped to the command inside it, so the
 *  allow-list judges what actually executes — and so `sh -c "git ls-remote
 *  <url>"` is vetted on its arguments the same way `spawn("git", [...])` is. */
function effectiveCommand(file, args = [], options = {}) {
  const words = (command) => String(command).trim().split(/\s+/).slice(1);
  /** ⛔ ROUND 4: `{shell:true}` DELETED ARGUMENT VETTING. This line used to be
   *  `return { bin: shellHead(file), argv: words(file) }` — the words of the
   *  COMMAND STRING only. With node's normal array shape the args live in
   *  `args`, so `argv` came back `[]` and `assertArgsLocal` had nothing to
   *  judge. Measured, one guarded process:
   *    spawnSync("git",["ls-remote","http://10.0.0.123:5600/x"])              -> BLOCKED
   *    the same call + {shell:true}                                          -> exit 0,
   *  and the sink logged `GET /x/info/refs?service=git-upload-pack` — real
   *  unguarded egress to a non-loopback address. `{shell:true}` is the reflex
   *  option on a throwaway spawn, so this was reachable by habit.
   *
   *  node runs `sh -c "<file> <args joined by spaces>"`, so JOIN THEM THE WAY
   *  THE SHELL WOULD and vet the result: `shellHead` still refuses a string
   *  that chains, pipes, redirects or substitutes, and `words` now carries the
   *  arguments into the same subcommand and argument checks. */
  if (options.shell) {
    const joined = [String(file), ...(args || []).map(String)].join(" ").trim();
    return { bin: shellHead(joined), argv: words(joined) };
  }
  if (!SHELL_NAMES.has(binaryName(file))) return { bin: file, argv: args };
  const i = args.indexOf("-c");
  if (i === -1 || typeof args[i + 1] !== "string") {
    throw new Error(
      `qa-preflight: child process "${binaryName(file)}" is a shell with no -c command — refused (an interactive shell is an unvetted door to every binary)`,
    );
  }
  return { bin: shellHead(args[i + 1]), argv: words(args[i + 1]) };
}

/** Where a trusted binary is allowed to live. The allow-list was BASENAME
 *  ONLY, and that is not an allow-list: `cp /opt/homebrew/bin/yt-dlp
 *  /private/tmp/x/cat && execFileSync("/private/tmp/x/cat")` ran yt-dlp, and
 *  a copy of curl named `git` passed too. So an allow-listed name must also
 *  RESOLVE to a real file under one of these roots. Stated ceiling: a copy
 *  placed inside /usr/bin or /opt/homebrew under an allowed name still
 *  passes — writing there is already game over. */
const TRUSTED_BIN_ROOTS = [
  "/bin", "/sbin", "/usr/bin", "/usr/sbin", "/usr/libexec",
  "/usr/local/bin", "/usr/local/sbin", "/usr/local/opt", "/usr/local/Cellar",
  "/opt/homebrew", "/System", "/Library/Developer", "/Applications",
  require("node:path").dirname(process.execPath),
  require("node:path").join(require("node:os").homedir(), "Library/Caches/ms-playwright"),
];

/** The repo's own root — the only tree whose node_modules is the trusted
 *  lockfile-pinned toolchain. `/private/tmp/node_modules/anything` is not. */
const REPO_ROOT = require("node:path").resolve(__dirname, "..", "..", "..");

/** ⛔ ROUND 4: THE GUARD REFUSED ITS OWN FRONT DOOR.
 *
 *  `npm run qa:tsx` — the shim that FORCES the guard when a caller's
 *  NODE_OPTIONS prefix has stripped it — runs as
 *  `sh -c "scripts/qa/infra/qa.sh tsx …"`, whose head is `qa.sh`: not a
 *  node-family name, not a local tool, not under a trusted binary root. From
 *  an ALREADY-guarded npm it was refused, and npm swallows a spawn error, so
 *  the shim exited 1 in silence. These are tracked files in this repo, named
 *  by exact resolved path — not "any .sh under the repo", which would be the
 *  node_modules door again. */
const REPO_ENTRY_SCRIPTS = new Set(
  ["scripts/qa/infra/qa.sh", "scripts/qa/infra/up.sh", "scripts/qa/infra/down.sh"]
    .map((rel) => require("node:path").join(REPO_ROOT, rel)),
);

/** The real file a spawn of `file` would execute, or null when there is none
 *  on disk (a shell builtin, or a typo node will ENOENT on by itself). */
function resolveBinaryPath(file) {
  const path = require("node:path");
  const fs = require("node:fs");
  const raw = String(file);
  const candidates = raw.includes("/")
    ? [path.resolve(raw)]
    : String(process.env.PATH || "").split(path.delimiter).filter(Boolean).map((d) => path.join(d, raw));
  for (const candidate of candidates) {
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      return fs.realpathSync(candidate);
    } catch { /* next candidate */ }
  }
  return null;
}

/** The egress binaries the allow-list exists to refuse. Named so a rename or a
 *  symlink cannot launder one into an allowed name. (A COPY inside a trusted
 *  root under an allowed name is the stated ceiling — see the header.) */
const REFUSED_THROUGH_ALIAS = new Set([
  "yt-dlp", "youtube-dl", "curl", "wget", "nc", "ncat", "netcat", "ssh", "scp",
  "sftp", "rsync", "ftp", "telnet", "openssl", "socat", "aria2c", "http", "httpie",
]);

function underTrustedRoot(resolved) {
  // Trusted roots FIRST: a globally installed launcher lives at
  // /opt/homebrew/lib/node_modules/npm/bin/npx-cli.js, which is a node_modules
  // path under a trusted root. Judging node_modules first refused `npx`.
  if (TRUSTED_BIN_ROOTS.some((root) => resolved === root || resolved.startsWith(`${root}/`))) return true;
  const toolchain = toolchainAllowance(resolved);
  return Boolean(toolchain && toolchain.ok);
}

// ─── User-writable trusted roots: only KNOWN executables run there ─────────
//
// ⛔ 2026-10-29 review, reproduced: a copy of the pinned ffmpeg with ONE byte
// appended, at ~/Library/Caches/ms-playwright/qa-probe-x/ffmpeg-mac-arm64 or
// node_modules/.bin/<x>, ran `amovie=http…` and connected. The identity rail
// (isMediaTool) cannot see a modified copy, and these two roots are plain
// user-writable, so "under a trusted root" proved nothing about the FILE.
// So inside them an executable must be one of:
//   • an exact path Playwright installs (from the browsers.json revisions
//     the installed playwright-core copies pin) — browsers only, no ffmpeg;
//   • an exact native path the lockfile toolchain ships (esbuild, the prisma
//     engines, the pinned ffmpeg/ffprobe);
//   • a script whose shebang runs node (it then gets this guard preloaded).
// Anything else — a shell script, a file with no shebang (execvp hands that
// to /bin/sh), an unknown native binary — is refused.
// Ceiling: OVERWRITING one of those exact installed files is trusted as far as
// the install is, the same ceiling as a copy inside /usr/bin or /opt/homebrew.
const PLAYWRIGHT_CACHE = require("node:path").join(require("node:os").homedir(), "Library/Caches/ms-playwright");
const NODE_MODULES = require("node:path").join(REPO_ROOT, "node_modules");
const CHROME_APP = "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const PW_EXECUTABLES = {
  chromium: [`chrome-mac-arm64/${CHROME_APP}`, `chrome-mac-x64/${CHROME_APP}`, "chrome-linux64/chrome", "chrome-linux/chrome"],
  "chromium-headless-shell": [
    "chrome-headless-shell-mac-arm64/chrome-headless-shell", "chrome-headless-shell-mac-x64/chrome-headless-shell",
    "chrome-headless-shell-linux64/chrome-headless-shell", "chrome-linux/headless_shell",
  ],
  firefox: ["firefox/Nightly.app/Contents/MacOS/firefox", "firefox/firefox"],
  webkit: ["pw_run.sh"],
};
PW_EXECUTABLES["chromium-tip-of-tree"] = PW_EXECUTABLES.chromium;
PW_EXECUTABLES["chromium-tip-of-tree-headless-shell"] = PW_EXECUTABLES["chromium-headless-shell"];
PW_EXECUTABLES["firefox-beta"] = PW_EXECUTABLES.firefox;
let PW_KNOWN = null;
function playwrightExecutables() {
  if (PW_KNOWN) return PW_KNOWN;
  const fs = require("node:fs"), path = require("node:path");
  PW_KNOWN = new Set();
  for (const pkg of ["playwright-core", "playwright/node_modules/playwright-core", "patchright-core", "patchright/node_modules/patchright-core"]) {
    let browsers = [];
    try { browsers = JSON.parse(fs.readFileSync(path.join(NODE_MODULES, pkg, "browsers.json"), "utf8")).browsers || []; }
    catch { continue; }
    for (const b of browsers) {
      for (const rev of [b.revision, ...Object.values(b.revisionOverrides || {})]) {
        for (const rel of PW_EXECUTABLES[b.name] || []) {
          PW_KNOWN.add(path.join(PLAYWRIGHT_CACHE, `${b.name.replace(/-/g, "_")}-${rev}`, rel));
        }
      }
    }
  }
  return PW_KNOWN;
}
/** Native executables the lockfile toolchain ships, as EXACT paths.
 *  ⛔ 2026-10-29 review (F2), reproduced: this was a NAME PATTERN, so a NEW
 *  file planted as `@prisma/engines/query-engine-<x>` or `@esbuild/<x>/bin/esbuild`
 *  (a modified ffmpeg copy) ran with no argv rail. Now: one path per esbuild
 *  package the lockfile pins (`@esbuild/*` only for THIS platform — the lock
 *  lists every platform's optional package), plus prisma's schema engine for
 *  this platform. The query engine is not listed: this tree uses the library
 *  engine, so nothing spawns it. The lockfile's sha512 is of the tarball, and
 *  prisma downloads its engine at postinstall, so there is no file hash to pin
 *  against — overwriting an exact installed path stays the stated ceiling. */
// ponytail: darwin targets only; a linux QA host needs its prisma binaryTarget added here.
const PRISMA_TARGET = { "darwin-arm64": "darwin-arm64", "darwin-x64": "darwin" }[`${process.platform}-${process.arch}`];
let NATIVE_KNOWN = null;
function knownNatives() {
  if (NATIVE_KNOWN) return NATIVE_KNOWN;
  const fs = require("node:fs"), path = require("node:path");
  NATIVE_KNOWN = new Set();
  let lock = {};
  try { lock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package-lock.json"), "utf8")); }
  catch { return NATIVE_KNOWN; }
  const plat = `@esbuild/${process.platform}-${process.arch}`;
  for (const key of Object.keys(lock.packages || {})) {
    const name = key.split("node_modules/").pop();
    if (name === "esbuild" || name === plat) NATIVE_KNOWN.add(path.join(REPO_ROOT, key, "bin", "esbuild"));
    if (name === "@prisma/engines" && PRISMA_TARGET) NATIVE_KNOWN.add(path.join(REPO_ROOT, key, `schema-engine-${PRISMA_TARGET}`));
  }
  return NATIVE_KNOWN;
}

/** Interpreters a shebang may name: env at its system path, or node itself. */
const SYSTEM_ENV = new Set(["/usr/bin/env", "/bin/env"]);

/** True when `p` (a path or a PATH name) resolves to a node binary under a
 *  trusted root that is NOT user-writable. */
function isTrustedNode(p) {
  const real = resolveBinaryPath(p);
  if (!real || binaryName(real) !== "node") return false;
  if (real.startsWith(`${PLAYWRIGHT_CACHE}/`) || real.startsWith(`${NODE_MODULES}/`)) return false;
  return TRUSTED_BIN_ROOTS.some((root) => real === root || real.startsWith(`${root}/`));
}

/** True when `p` is a script whose shebang runs a TRUSTED node.
 *  ⛔ 2026-10-29 review (F1), reproduced: this accepted any interpreter whose
 *  basename was `node`, from any directory. `#!/private/tmp/qaf1/node -i
 *  http://127.0.0.1:9/f1.mp4` in node_modules/.bin, with a modified ffmpeg at
 *  that path, passed the guard and the kernel ran the unchecked "node", which
 *  connected out. The interpreter is now judged like any other binary: a
 *  system `env` running `node` from PATH, or an absolute node — and either way
 *  the node must resolve under a trusted, non-writable root. */
function isNodeScript(p) {
  if (!p) return false;
  const fs = require("node:fs");
  let head = "";
  try {
    const fd = fs.openSync(p, "r");
    try { const b = Buffer.alloc(512); head = b.subarray(0, fs.readSync(fd, b, 0, 512, 0)).toString("latin1"); }
    finally { fs.closeSync(fd); }
  } catch { return false; }
  const m = /^#!\s*(\S+)(.*)$/.exec(head.split("\n")[0]);
  if (!m) return false;
  const words = m[2].trim().split(/\s+/).filter(Boolean);
  if (SYSTEM_ENV.has(m[1])) {
    if (words[0] === "-S") words.shift();
    return words[0] === "node" && isTrustedNode("node");
  }
  return m[1].startsWith("/") && isTrustedNode(m[1]);
}

/** Throws when `resolved` sits in a user-writable trusted root and is not a
 *  known executable there. */
function assertKnownInWritableRoot(resolved, name) {
  const inside = (root) => resolved.startsWith(root + "/");
  const refuse = (why) => {
    throw new Error(`qa-preflight: child process "${name}" (${resolved}) is refused — ${why}. That root is user-writable, so a file planted there under an allowed name (a modified ffmpeg copy ran amovie=http this way) is not trusted by its location.`);
  };
  if (inside(PLAYWRIGHT_CACHE)) {
    if (!playwrightExecutables().has(resolved)) refuse("it is not an executable Playwright installs");
    return;
  }
  if (!inside(NODE_MODULES)) return;
  if (knownNatives().has(resolved) || isPinnedFfmpeg(resolved) || isPinnedFfprobe(resolved)) return;
  if (isNodeScript(resolved)) return;
  refuse("it is neither a known toolchain binary nor a node script");
}

/** ⛔ ROUND 4: `git` AND `docker` ARE NOW ALLOW-LISTS, NOT DENY-LISTS, AND THE
 *  VERB IS PARSED RATHER THAN GUESSED.
 *
 *  The old scan was `args.find(a => !a.startsWith("-"))` — the first non-dash
 *  word. Any global flag that carries a SEPARATE value, and any docker
 *  MANAGEMENT GROUP, shifts the verb one word and walked past both the
 *  subcommand check and the `ripple-qa-` container check. Measured, before:
 *    docker container exec ripple-v2-db psql        -> PASSES
 *    docker --context foo exec ripple-v2-db psql    -> PASSES
 *    docker --log-level info run --net=host alpine  -> PASSES
 *    docker image pull alpine                       -> PASSES
 *    git -C . fetch origin / git -c a=b fetch origin-> PASSES
 *  and `docker container exec ripple-qa-minio sh -c 'echo BYPASS-EXECUTED'`
 *  really ran. `docker container exec` is the DOCUMENTED modern spelling and
 *  `git -C <path>` is what people type without thinking, so this needed no
 *  intent at all.
 *
 *  A deny-list also loses by construction: it has to name every verb that
 *  reaches a remote, forever. An allow-list only has to name the verbs this
 *  tree actually uses, and anything unknown — a new verb, a new management
 *  group, a misparse — fails CLOSED. */

/** Global flags that consume the NEXT word, so the verb is one further along. */
const GLOBAL_FLAGS_WITH_VALUE = {
  docker: new Set([
    "--context", "-c", "--config", "--host", "-H", "--log-level", "-l",
    "--tlscacert", "--tlscert", "--tlskey",
  ]),
  git: new Set([
    "-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path",
    "--config-env", "--super-prefix", "--attr-source",
  ]),
};

/** Docker's management-command groups: `docker container exec` === `docker exec`. */
const MANAGEMENT_GROUPS = {
  docker: new Set([
    "container", "image", "network", "volume", "context", "compose", "system",
    "buildx", "builder", "plugin", "trust", "swarm", "node", "service", "stack",
    "secret", "config", "checkpoint", "manifest",
  ]),
  git: new Set(),
};

const EMPTY_SET = new Set();

/**
 * The verb a `git`/`docker` argv really runs, with global flags and their
 * values skipped and a management group resolved. `{ group, verb, rest }`;
 * `verb` is null when there is none (`git --version`, bare `docker`).
 */
function parseVerb(name, argv) {
  const args = (argv || []).map(String);
  const flags = GLOBAL_FLAGS_WITH_VALUE[name] || EMPTY_SET;
  const groups = MANAGEMENT_GROUPS[name] || EMPTY_SET;
  let group = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("-")) {
      if (!a.includes("=") && flags.has(a)) i += 1; // it eats the next word
      continue;
    }
    if (group === null && groups.has(a)) { group = a; continue; }
    return { group, verb: a, rest: args.slice(i + 1) };
  }
  return { group, verb: null, rest: [] };
}

/** git verbs that cannot reach a remote. Everything else — fetch, pull, push,
 *  clone, ls-remote, archive, submodule, remote, request-pull, send-email,
 *  daemon, and every verb not named here — is refused. `merge` is on the list
 *  on purpose: it is purely local, and the sync lane merges. */
const GIT_LOCAL_VERBS = new Set([
  "rev-parse", "status", "log", "diff", "show", "add", "commit", "checkout",
  "restore", "switch", "branch", "merge", "apply", "check-ignore", "ls-files",
  "ls-tree", "grep", "blame", "cat-file", "describe", "tag",
]);

/** git verbs allowed only in their read-only shape. */
const GIT_RESTRICTED_VERBS = {
  config: {
    ok: (rest) => rest.some((a) => /^(--get|--get-all|--get-regexp|--list|-l)$/.test(a)),
    shape: "config --get/--get-all/--get-regexp/--list",
  },
  worktree: { ok: (rest) => firstWord(rest) === "list", shape: "worktree list" },
  stash: { ok: (rest) => firstWord(rest) === "list", shape: "stash list" },
};

const firstWord = (rest) => rest.find((a) => !a.startsWith("-")) ?? null;

/** Verbs we KNOW reach a remote. Only the wording of the refusal depends on
 *  this — the allow-lists above decide. Naming them keeps the message honest:
 *  `"git fetch" reaches a remote` is more use than `"git fetch" is unknown`. */
const KNOWN_REMOTE_VERBS = {
  git: new Set(["clone", "fetch", "pull", "push", "ls-remote", "remote", "submodule",
                "request-pull", "fetch-pack", "send-pack", "upload-pack", "credential",
                "svn", "p4", "archive", "bundle", "send-email", "daemon"]),
  docker: new Set(["pull", "push", "build", "buildx", "run", "login", "logout", "search",
                   "create", "compose", "manifest", "import", "save", "load", "swarm"]),
};

/** docker verbs that need no container target. */
const DOCKER_LOCAL_VERBS = new Set(["ps", "inspect", "version", "info"]);
/** `docker network <verb>` — read-only only. `network create` is up.sh's job,
 *  and up.sh is a shell script the guard never sees. */
const DOCKER_NETWORK_VERBS = new Set(["inspect", "ls"]);

const REMOTE_ARG = /(^|\s)[a-z][a-z0-9+.-]*:\/\//i;
const SCP_STYLE_ARG = /(^|\s)[\w.+-]+@[\w.-]+:/;
/** An scp-style remote WITHOUT a `user@`: `10.0.0.123:repo.git`,
 *  `example.com:x`. `SCP_STYLE_ARG` demanded the `user@`, so dropping it
 *  walked past both argument checks. The dotted host is what keeps this off
 *  ordinary git arguments (`--pretty=format:%H`, `HEAD:path`). */
const BARE_HOST_PATH_ARG = /(^|\s|=)[A-Za-z0-9][\w-]*(?:\.[\w-]+)+:(?!\/\/)\S/;

/** Container-escape flags. `run`/`create` are already off the allow-list, so
 *  this is the second rail rather than the only one — it names the flag in the
 *  refusal, and it survives someone widening the verb list later. */
const ESCAPE_FLAG = /(^|\s)(--privileged|--net(=|\s)host|--network(=|\s)host|--pid(=|\s)host|--ipc(=|\s)host|--userns(=|\s)host|--cap-add)/;

/** ⛔ `docker exec` IS UNGUARDED EGRESS AND UNGUARDED SUPERUSER SQL, and both
 *  were measured from a fully guarded process:
 *    docker exec ripple-qa-minio curl … example.com          -> 200
 *    docker exec ripple-v2-db psql -U postgres -tAc "…"      -> postgres
 *                                                                superuser=true
 *                                                                can_connect_ripplev2=true
 *  The second is the severe one: a Postgres SUPERUSER session on the container
 *  that holds the owner's `ripplev2`, over the container's local socket, which
 *  bypasses the non-superuser `ripple_qa` role, the `REVOKE ALL ON DATABASE
 *  ripplev2`, the `_qa` name assertion AND the Prisma constructor rail in one
 *  allow-listed command.
 *
 *  So a container subcommand may only name a `ripple-qa-` container. Egress
 *  from those is closed a second way — they sit on the `qa-internal` docker
 *  network, which has no NAT to the outside (see scripts/qa/infra/up.sh). */
const DOCKER_CONTAINER_SUBCOMMANDS = new Set([
  "exec", "cp", "attach", "start", "stop", "kill", "rm", "restart", "logs",
]);
const QA_CONTAINER_PREFIX = "ripple-qa-";

/** ⚠️ ROUND 5. Flags whose VALUE is the next word, per container subcommand.
 *  `after.find(a => !a.startsWith("-"))` is the first non-dash WORD, not the
 *  container operand, so a value consumed by a preceding flag was read as the
 *  container. Measured through `assertChildAllowed`, classification only:
 *    docker ["exec","--user","ripple-qa-decoy","ripple-v2-db","psql"]  -> PASSED
 *    docker ["exec","ripple-v2-db","psql"]                             -> refused
 *  The table is PER VERB because `-t` is a boolean on `exec` (tty) and takes a
 *  value on `stop`/`restart` (timeout) — one flat set would have refused the
 *  ordinary `docker exec -it ripple-qa-minio sh`. An unknown flag that eats a
 *  word still fails CLOSED: the parse then lands on that word, which is not a
 *  `ripple-qa-` name. */
const DOCKER_FLAGS_WITH_VALUE = {
  exec: new Set(["-e", "--env", "--env-file", "-u", "--user", "-w", "--workdir", "--detach-keys"]),
  attach: new Set(["--detach-keys"]),
  start: new Set(["--checkpoint", "--checkpoint-dir", "--detach-keys"]),
  stop: new Set(["-t", "--time", "-s", "--signal"]),
  restart: new Set(["-t", "--time", "-s", "--signal"]),
  kill: new Set(["-s", "--signal"]),
  logs: new Set(["-n", "--tail", "--since", "--until"]),
  rm: EMPTY_SET,
  cp: EMPTY_SET,
};

/** The container name a docker container subcommand targets, or null when we
 *  could not tell (which is refused, like every other "I could not tell"). */
function dockerContainerArg(verb, after) {
  if (verb === "cp") {
    const remote = after.find((a) => /^[^-][^:]*:/.test(a));
    return remote ? remote.split(":")[0] : null;
  }
  const eatsNext = DOCKER_FLAGS_WITH_VALUE[verb] || EMPTY_SET;
  for (let i = 0; i < after.length; i++) {
    const a = String(after[i]);
    if (a.startsWith("-")) {
      if (!a.includes("=") && eatsNext.has(a)) i += 1; // it eats the next word
      continue;
    }
    return a; // the first POSITIONAL — the container operand
  }
  return null;
}

// ─── The Playwright CLI, as a CHILD ────────────────────────────────────────
//
// The second half of the round-5 closure. The module hook above rails the
// browser INSIDE the CLI process; this refuses the command before a browser is
// launched at all, so a guarded process that spawns the CLI gets the same
// verdict git and docker get — and the refusal names the destination instead of
// surfacing as an opaque ERR_BLOCKED_BY_CLIENT.

/** CLI verbs that take a destination. `test` is not one: its targets are spec
 *  files and its origin is `playwright.config.ts`, which installs the guard. */
const PLAYWRIGHT_URL_VERBS = new Set([
  "screenshot", "pdf", "open", "codegen", "cr", "ff", "wk", "show-trace",
]);

const NPX_LAUNCHERS = new Set(["npx", "pnpm", "yarn", "bunx"]);
const PLAYWRIGHT_CLI_FILE = /[\\/]playwright[\\/]cli\.js$/;
/** File names the CLI writes, so they are not mistaken for bare hosts.
 *  `shot.png` and `example.com` are the same SHAPE; only the last label tells
 *  them apart. Getting this wrong the other way is safe — an unknown extension
 *  is judged as a host and refused. */
const OUTPUT_FILE_EXT =
  /\.(png|jpe?g|webp|gif|pdf|har|zip|json|txt|md|html?|js|mjs|cjs|ts|py|java|cs|yaml|yml|trace|log)$/i;
const SCHEME_PREFIX = /^([a-z][a-z0-9+.-]*):\/\//i;
const BARE_HOST =
  /^(?:localhost|\[[0-9a-f:]+\]|[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)+)(?::\d+)?(?:[/?#]\S*)?$/;

/** The URL an argument aims a browser at, or null when it aims at nothing.
 *  Mirrors the CLI's own `openPage()`, which prepends `http://` to a bare
 *  host. `--proxy-server=<url>` is unwrapped too — that flag is a destination. */
function browserDestinationOf(arg) {
  const raw = String(arg).replace(/^--?[A-Za-z0-9][A-Za-z0-9-]*=/, "");
  const scheme = SCHEME_PREFIX.exec(raw);
  if (scheme) {
    const s = scheme[1].toLowerCase();
    if (s === "file" || s === "data" || s === "about" || s === "blob") return null;
    return raw;
  }
  if (raw.startsWith("-") || raw.startsWith("/") || raw.startsWith(".")) return null;
  if (!BARE_HOST.test(raw)) return null;
  const host = raw.split(/[/?#]/)[0];
  if (!host.includes(":") && OUTPUT_FILE_EXT.test(host)) return null;
  return `http://${raw}`;
}

/** The playwright CLI argv inside this child's argv, or null when this child is
 *  not the playwright CLI. */
function playwrightCliArgs(name, argv) {
  const args = (argv || []).map(String);
  if (name === "playwright") return args;
  if (NPX_LAUNCHERS.has(name)) {
    const i = args.findIndex((a) => a === "playwright" && !a.startsWith("-"));
    return i === -1 ? null : args.slice(i + 1);
  }
  if (isNodeChild(name)) {
    const i = args.findIndex((a) => PLAYWRIGHT_CLI_FILE.test(a));
    return i === -1 ? null : args.slice(i + 1);
  }
  return null;
}

function assertPlaywrightCliLocal(name, argv) {
  const args = playwrightCliArgs(name, argv);
  if (args === null) return;
  const verb = args.find((a) => !a.startsWith("-"));
  if (!verb || !PLAYWRIGHT_URL_VERBS.has(verb)) return;
  for (const arg of args) {
    const destination = browserDestinationOf(arg);
    if (!destination || browserRequestAllowed(destination)) continue;
    // ⚠️ WRITTEN TO stderr BEFORE IT IS THROWN. The refusal usually fires
    // inside `npx`, and npm SWALLOWS a spawn error — round 4 lost a whole
    // command that way (`qa.sh tsc` exited 0.15s in silence). A rail whose
    // message never reaches the hunter reads as "playwright is broken", not as
    // "you aimed the browser off the box".
    try {
      process.stderr.write(
        `\n⛔ qa-preflight refused "playwright ${verb} ${arg}" — ${destination} is not a loopback QA destination.\n`,
      );
    } catch {
      /* a closed stderr must not turn a refusal into a pass */
    }
    throw new Error(
      `qa-preflight: "playwright ${verb} ${arg}" is refused — ${destination} is not a loopback QA destination${
        isLoopbackHost(new URL(destination).hostname) ? " (:3000 is the owner's recording server)" : ""
      }. The Playwright CLI (screenshot/pdf/open/codegen/cr/ff/wk/show-trace) is the one playwright command the owner's CLAUDE.md tells a hunter to type, and it launches a browser that is not the test runner's. Capture a page on ${qaOrigin()} instead, through \`scripts/qa/infra/qa.sh playwright screenshot <url> <file>\`.`,
    );
  }
}

const whyNotLocal = (name, verb) =>
  KNOWN_REMOTE_VERBS[name].has(verb)
    ? `"${name} ${verb}" reaches a remote`
    : `"${name} ${verb}" is not a local verb, and an unrecognised verb fails closed`;

const refuse = (name, spelled, why) => {
  throw new Error(
    `qa-preflight: child process "${name}" is refused here — ${why}. ${name} is allow-listed for LOCAL work only, as an ALLOW-LIST (round 4): git = ${[...GIT_LOCAL_VERBS].join(", ")}, ${Object.values(GIT_RESTRICTED_VERBS).map((r) => r.shape).join(", ")}; docker = ${[...DOCKER_LOCAL_VERBS].join(", ")}, network inspect/ls, and ${[...DOCKER_CONTAINER_SUBCOMMANDS].join("/")} against a ${QA_CONTAINER_PREFIX}* container. "${spelled}" is not one of them, and an unrecognised verb fails CLOSED — a deny-list has to name every remote verb forever, an allow-list does not.`,
  );
};

function assertArgsLocal(name, argv) {
  if (name !== "git" && name !== "docker") return;
  const args = (argv || []).map(String);
  const joined = args.join(" ");
  const { group, verb, rest } = parseVerb(name, args);
  const spelled = `${name} ${[group, verb].filter(Boolean).join(" ") || "(no verb)"}`;

  // The argument rails first — they catch a remote hiding in an allowed verb.
  if (REMOTE_ARG.test(joined)) refuse(name, spelled, "an argument carries a URL");
  if (SCP_STYLE_ARG.test(joined)) refuse(name, spelled, "an argument carries a user@host: remote");
  if (BARE_HOST_PATH_ARG.test(joined)) refuse(name, spelled, "an argument carries a bare host:path remote");
  if (name === "docker" && ESCAPE_FLAG.test(joined)) {
    refuse(name, spelled, "an argument carries a container-escape flag (--privileged / --net host / --cap-add), which puts a container on the host's network below every rail in this file");
  }

  // No verb at all cannot reach anything: `git --version`, bare `docker`.
  if (verb === null) return;

  if (name === "git") {
    const restricted = GIT_RESTRICTED_VERBS[verb];
    if (restricted) {
      if (!restricted.ok(rest)) refuse(name, spelled, `"git ${verb}" is allowed only as \`${restricted.shape}\``);
      return;
    }
    if (!GIT_LOCAL_VERBS.has(verb)) refuse(name, spelled, whyNotLocal("git", verb));
    return;
  }

  // docker. A management group is resolved: `container exec` === `exec`.
  if (group === "network") {
    if (!DOCKER_NETWORK_VERBS.has(verb)) refuse(name, spelled, `"docker network ${verb}" is not read-only, and a docker network reaches a remote`);
    return;
  }
  if (group !== null && group !== "container") {
    refuse(name, spelled, `"docker ${group} ${verb}" is a management group with no allowed verb here${(KNOWN_REMOTE_VERBS.docker.has(verb) ? ` — "docker ${verb}" reaches a remote` : "")}`);
  }
  if (DOCKER_CONTAINER_SUBCOMMANDS.has(verb)) {
    const container = dockerContainerArg(verb, rest);
    if (container && container.startsWith(QA_CONTAINER_PREFIX)) return;
    throw new Error(
      `qa-preflight: "docker ${verb} ${container ?? "(no container named)"}" is refused — a docker container subcommand may only target a ${QA_CONTAINER_PREFIX}* container. "${container ?? "(unreadable)"}" is not one, and \`ripple-v2-db\` in particular holds the owner's ripplev2: \`docker exec ripple-v2-db psql -U postgres\` is a SUPERUSER session that bypasses the ripple_qa role, the REVOKE, the _qa name assertion and the Prisma constructor rail at once. (Round 4: \`docker container exec\` and \`docker --log-level info exec\` are the same command and are judged the same way.)`,
    );
  }
  if (!DOCKER_LOCAL_VERBS.has(verb)) refuse(name, spelled, whyNotLocal("docker", verb));
}

function assertChildAllowed(file, argv) {
  const name = binaryName(file);
  const resolved = resolveBinaryPath(file);
  // This repo's own sealed entry scripts — the shim that re-arms the guard.
  if (resolved !== null && REPO_ENTRY_SCRIPTS.has(resolved)) return name;
  // ROUND 3: the toolchain allowance is judged on the RESOLVED path when there
  // is one, and it is no longer "anything under node_modules".
  const toolchain = toolchainAllowance(resolved ?? file);
  if (!childAllowList().has(name) && !(toolchain && toolchain.ok)) {
    if (toolchain) {
      throw new Error(
        `qa-preflight: child process "${name}" (${resolved ?? file}) is refused — ${toolchain.why}. node_modules is plain user-writable, so "anything under node_modules runs" was a door, not a ceiling: a file written there and chmod +x reached the real internet. Extend a lane with QA_CHILD_ALLOW=<name>,<name> if this is genuinely toolchain.`,
      );
    }
    throw new Error(
      `qa-preflight: child process "${name}" is not allowed. A NODE_OPTIONS preload cannot follow a non-node binary, so this one would reach the real internet unguarded (that is how yt-dlp and curl escaped). Allowed: the node family (${[...NODE_FAMILY].join(", ")}), local tools (${[...LOCAL_TOOLS].join(", ")}) and the Playwright browsers. Extend a lane with QA_CHILD_ALLOW=<name>,<name>.`,
    );
  }
  // The name passed. Now the FILE has to be the file that name means.
  if (resolved !== null) {
    if (!underTrustedRoot(resolved)) {
      throw new Error(
        `qa-preflight: child process "${name}" resolves to ${resolved}, which is not under a trusted binary root. The allow-list is by name AND by path: copying a refused binary to an allowed name (yt-dlp -> /private/tmp/x/cat) is how the name-only list was walked through. Trusted roots: ${TRUSTED_BIN_ROOTS.join(", ")} and this repo's own node_modules.`,
      );
    }
    assertKnownInWritableRoot(resolved, name);
    // ⚠️ NOT "the real name must also be allow-listed". macOS ships
    // `/usr/bin/tar` as a link to `bsdtar`, and demanding that broke every
    // tarball test in `lib/portfolio/skill-output-cache.ts`. A trusted-root
    // link is a packaging detail. What is NOT a packaging detail is a link
    // whose target is one of the egress binaries this list exists to refuse,
    // so those are named and refused through any alias.
    const realName = binaryName(resolved);
    if (REFUSED_THROUGH_ALIAS.has(realName)) {
      throw new Error(
        `qa-preflight: child process "${name}" is a link to "${realName}" (${resolved}) — that binary is refused under every name it is reachable by.`,
      );
    }
  }
  assertArgsLocal(name, argv);
  assertPlaywrightCliLocal(name, argv);
  return name;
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

/** ⛔ git SPAWNS ITS OWN GRANDCHILD. `git archive --remote=10.0.0.123:repo.git`
 *  ran `ssh`, which made a real TCP connection attempt to a non-loopback
 *  address — a process the allow-list never saw and the socket floor is not in.
 *  The subcommand and argument rails above are the first two answers; this is
 *  the third and it needs no pattern to be right: git's transport helpers are
 *  pointed at `false`, so an ssh or proxy transport dies before any socket.
 *  Applied to EVERY child, not just node ones. */
const NO_TRANSPORT = "/usr/bin/false";

/** @param {Record<string, string | undefined>} [env] */
function envWithoutGitTransports(env) {
  const base = { ...(env || process.env) };
  base.GIT_SSH_COMMAND = NO_TRANSPORT;
  base.GIT_PROXY_COMMAND = NO_TRANSPORT;
  base.GIT_TERMINAL_PROMPT = "0";
  return base;
}

/** The env a child gets: git's transports disabled always, and the preload
 *  added on top for a node child. */
function childEnv(bin, env) {
  const base = envWithoutGitTransports(env);
  // ⛔ 2026-10-29, reproduced: FFREPORT=file=~/x.log made the railed ffmpeg
  // write a report outside the media roots — the env is a second argv.
  if (isFfmpegBinary(bin) || isFfprobeBinary(bin)) {
    for (const k of Object.keys(base)) if (k === "FFREPORT" || k.startsWith("AV_LOG_FORCE_")) delete base[k];
  }
  // A node-shebang script (allowed in node_modules by assertKnownInWritableRoot)
  // runs node under its own name, so it gets the preload too.
  return isNodeChild(bin) || isNodeScript(resolveBinaryPath(bin)) ? envWithGuard(base) : base;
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
      const { bin, argv } = effectiveCommand(command, args, options);
      assertChildAllowed(bin, argv);
      const opts = { ...options, env: childEnv(bin, options.env) };
      return original[name](command, localMediaArgs(command, args, options, bin), opts);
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
      const { bin, argv } = effectiveCommand(file, args, options);
      assertChildAllowed(bin, argv);
      const opts = { ...options, env: childEnv(bin, options.env) };
      const safeArgs = localMediaArgs(file, args, options, bin);
      return cb ? original[name](file, safeArgs, opts, cb) : original[name](file, safeArgs, opts);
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
      if (isFfprobeBinary(bin)) {
        throw new Error("qa-preflight: ffprobe must use execFile/spawn with local-file arguments, not a shell");
      }
      if (isFfmpegBinary(bin)) {
        throw new Error("qa-preflight: ffmpeg must use execFile/spawn with local-file arguments, not a shell");
      }
      assertChildAllowed(bin, String(command).trim().split(/\s+/).slice(1));
      const opts = { ...options, env: childEnv(bin, options.env) };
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
    return original.fork(modulePath, args, { ...options, env: envWithGuard(envWithoutGitTransports(options.env)) });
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
  installProcessBindingGuard();
  installDgramGuard();
  installDnsGuard();
  installPrismaGuard();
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
      `[qa-preflight] sealed: db=${new URL(env.DATABASE_URL).pathname.slice(1)} redis=:${env.QA_REDIS_PORT} origin=${qaOrigin(env)} bucket=ripple-qa roles=${env.WORKER_ROLES} — sockets+udp+dns loopback-only (:3000 DENIED), docker.sock denied, prisma URLs asserted, playwright railed, known hosts -> ${stubBase()}, children allow-listed${extraChildAllow(env).length ? ` (+QA_CHILD_ALLOW: ${extraChildAllow(env).join(", ")})` : ""}\n`,
    );
  }
}

/** ⛔ ROUND 4: THE ONE-LINE ANSWER TO "IS THE GUARD ACTUALLY IN THIS PROCESS?"
 *
 *  `next.config.ts` used to ask `!process.env.QA_GUARD` — PRESENCE, not the
 *  round-3 lesson of VALUE. `env.sh` exports QA_GUARD in the same shell that a
 *  `NODE_OPTIONS=` prefix strips the preload out of, so the predicate said
 *  "armed" for a process with no guard in it. This is the fact itself, not a
 *  proxy for it, and it is what the sync and hunt briefs check:
 *
 *    node -e 'console.log(require(process.env.QA_GUARD).guardInstalled())'
 *
 *  (`true` = the rails are in this process; `false` = it has none, whatever
 *  QA_GUARD says.) */
function guardInstalled() {
  return Boolean(globalThis.__qaPreflightInstalled);
}

module.exports = {
  resolvesToAllRoles,
  guardInstalled,
  parseVerb,
  GIT_LOCAL_VERBS,
  DOCKER_LOCAL_VERBS,
  isLoopbackHost,
  isOwnerServerPort,
  OWNER_SERVER_PORT,
  OWNER_DB_PORT,
  qaDbPort,
  postgresPortViolations,
  stubBase,
  OWNER_ORIGIN_IN_VALUE,
  socketTargetPort,
  socketUnixPath,
  isDockerControlSocket,
  wrapLookupOption,
  toolchainAllowance,
  ffmpegShape,
  ffmpegCanonical,
  assertKnownInWritableRoot,
  playwrightExecutables,
  isNodeScript,
  knownNatives,
  FFMPEG_SHAPES,
  isMediaTool,
  underTrustedRoot,
  envWithoutGitTransports,
  childEnv,
  browserRequestAllowed,
  guardPlaywrightExports,
  PLAYWRIGHT_PROXY,
  PLAYWRIGHT_CORE_BUNDLE_FILE,
  coreBundlePlaywright,
  browserDestinationOf,
  playwrightCliArgs,
  assertPlaywrightCliLocal,
  dockerContainerArg,
  DOCKER_CONTAINER_SUBCOMMANDS,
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
  installProcessBindingGuard,
  installDgramGuard,
  installDnsGuard,
  installPrismaGuard,
  installChildProcessGuard,
  databaseUrlViolations,
  prismaUrlOf,
  assertQaPrismaUrl,
  resolveBinaryPath,
  assertArgsLocal,
  prismaUrlViolations,
  effectiveCommand,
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
