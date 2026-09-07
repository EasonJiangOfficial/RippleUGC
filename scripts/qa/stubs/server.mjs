/**
 * scripts/qa/stubs/server.mjs — THE LYING THIRD PARTIES, IN ONE PROCESS.
 *
 * The V2 launch QA campaign (methodology §2) needs every outbound vendor call
 * answered locally, and it needs them answerable WRONG on demand. A stub that
 * can only succeed proves nothing about the failure branches that make up most
 * of the campaign's checklist, so every service here carries knobs that make it
 * 429, 500, hang past the caller's own timeout, drift its schema, or hand back
 * a duplicate id.
 *
 * ═══ NO DEPENDENCIES, ON PURPOSE ═══════════════════════════════════════════
 * `node:http` only. This process is started before anything else in a lane and
 * must not be able to fail on an install, a lockfile, or a native build. It is
 * also deliberately NOT a Next.js route: the app under test is the thing being
 * judged, and a stub living inside it could not answer while the app is broken.
 *
 * ═══ HOW A CALL REACHES IT ═════════════════════════════════════════════════
 * Routing is by the FIRST path segment, and everything after it is the vendor's
 * own path, untouched. So the egress guard (lane A) rewrites a host onto a
 * prefix and changes nothing else:
 *
 *   https://sheets.googleapis.com/v4/…   → http://127.0.0.1:4100/sheets/v4/…
 *   https://oauth2.googleapis.com/token  → http://127.0.0.1:4100/oauth/token
 *   https://api.postforme.dev/v1/…       → http://127.0.0.1:4100/pfm/v1/…
 *   https://discord.com/api/v10/…        → http://127.0.0.1:4100/discord/api/v10/…
 *   https://api.resend.com/…             → http://127.0.0.1:4100/resend/…
 *   https://api.stripe.com/v1/…          → http://127.0.0.1:4100/stripe/v1/…
 *   https://*.rapidapi.com/…             → http://127.0.0.1:4100/rapidapi/…
 *   https://<project>.supabase.co/…      → http://127.0.0.1:4100/supabase/…
 *   https://api.openai.com/v1/…          → http://127.0.0.1:4100/openai/v1/…
 *   https://api.groq.com/…               → http://127.0.0.1:4100/groq/…
 *   https://api.deepgram.com/v1/…        → http://127.0.0.1:4100/deepgram/v1/…
 *
 * Two of those need no guard at all — `POST_FOR_ME_API_BASE` and
 * `S3_ENDPOINT`/`S3_FORCE_PATH_STYLE` already exist as env knobs — so the PFM
 * base is simply pointed here and MinIO takes the S3 traffic.
 *
 * ═══ THE CONTROL PLANE ═════════════════════════════════════════════════════
 *   GET  /qa/recorded        every request seen: method, path, query, body
 *                            summary, timestamp. The evidence in a repro.
 *   GET  /qa/emails          every outbound email in FULL — ?to= filters by
 *                            recipient, ?limit= takes the newest N. Bodies are
 *                            untruncated, which /qa/recorded's are NOT, so this
 *                            is the ONLY place a 6-digit 2FA code is readable.
 *   DEL  /qa/emails          empty the mailbox without clearing knobs.
 *   POST /qa/reset           clear recordings, knobs and all in-memory state.
 *   POST /qa/knobs           arm failures: {"sheets":{"appendStatus":500}}
 *   GET  /qa/knobs           what is armed right now.
 *   GET  /qa/sheet           the whole in-memory spreadsheet, as rows.
 *   POST /qa/staff/fill      the STAFF SIMULATOR — a human filling post_link.
 *   GET  /qa/health          {"ok":true}
 *
 * ⛔ NOTHING HERE IS A SECURITY BOUNDARY. It is a liar for tests. It must never
 * be reachable from anything but loopback, and it holds no real credential.
 */
import http from "node:http";
import { pathToFileURL } from "node:url";

/** The canonical staff-sheet header, copied from lib/sheets/handoff-writer.ts.
 *  Kept as a literal so the stub can be started with no build step and no
 *  TypeScript; `scripts/qa/stubs/__tests__/stubs.test.ts` asserts it still
 *  equals HANDOFF_SHEET_HEADER_ROW, so a drift in the app fails there. */
export const HANDOFF_SHEET_HEADER_ROW = [
  "submitted_at",
  "creator_name",
  "platform",
  "account_handle",
  "video_url",
  "caption",
  "sound_url",
  "post_date",
  "post_time_et",
  "status",
  "post_link",
  "notes",
  "post_id",
  "hashtags",
  "ripple_status",
  "handed_off",
  "yt_made_for_kids",
  "tt_your_brand",
  "tt_branded_content",
  "cover_url",
  "first_comment",
  "yt_title",
  "yt_privacy",
  "yt_category_id",
  "ig_trial_reel",
  "tt_privacy",
  "tt_allow_comment",
  "tt_allow_duet",
  "tt_allow_stitch",
  "slot_utc",
];

/** Every knob, with its OFF value. A hunter arms one by POSTing a partial. */
function freshKnobs() {
  return {
    sheets: {
      /** HTTP status to fail `values:append` with (e.g. 500). null = succeed. */
      appendStatus: null,
      /** HTTP status to fail `values:get` with. null = succeed. */
      getStatus: null,
      /** HTTP status to fail `values:update` with. null = succeed. */
      updateStatus: null,
      /**
       * COMMIT THE ROW, THEN HANG. The client's ceiling is 8s
       * (REQUEST_TIMEOUT_MS in lib/sheets/client.ts), so the caller aborts and
       * reports TRANSIENT while the row IS in the sheet. This is the exact
       * shape that makes the recovery sweep's read-before-append load-bearing.
       */
      appendTimeoutAfterWrite: false,
      /** How long the hang above lasts. Default is past the client's 8s. */
      timeoutMs: 9_000,
      /**
       * Rename ONE header column so `findHandoffSheetHeaderMismatch` fires.
       * `true` renames `caption`; an object renames what it names.
       * e.g. {"from":"post_link","to":"posted_link"}
       */
      driftedHeader: false,
      /**
       * Google OMITS trailing empty cells, so a row whose later columns are
       * blank comes back SHORT. That is the realistic default (`true`); set it
       * false to hand back padded rows and isolate a short-row bug.
       */
      shortRows: true,
    },
    oauth: {
      /** 401 makes the token exchange fail AUTH the way a revoked token does. */
      tokenStatus: null,
      /** Google's error code in the failure body. */
      tokenError: "invalid_grant",
    },
    pfm: {
      /** Opt-in real local callback flow; exact QA_ORIGIN and path only. */
      oauthCallbackUrl: null,
      /** Status for POST /v1/social-posts (429 and 500 are the interesting two). */
      publishStatus: null,
      /** Seconds for the `Retry-After` header on a 429. null = send none. */
      retryAfter: null,
      /** Hang past the client's 30s ceiling on publish. */
      publishTimeout: false,
      timeoutMs: 31_000,
      /** Return the id of the PREVIOUS create for an identical external_id. */
      duplicateIdOnRetry: false,
      /** Create succeeds, then the result row reports success:false. */
      publishThenFail: false,
      /** How many result polls answer "no rows yet" before the real answer. */
      resultDelayPolls: 0,
    },
    discord: { status: null },
    resend: { status: null },
    /** SES is the FAILOVER path out of lib/email/providers.ts, on the same AWS
     *  credentials as S3 — "remove RESEND_API_KEY" does not disable email. */
    ses: { status: null },
    /** Drive metadata / download and the YouTube Data API, both on
     *  www.googleapis.com. */
    googleapis: { status: null },
    stripe: { status: null },
    // Profile reads require an explicit synthetic fixture. No monetary writes.
    wise: { status: 403, profiles: [] },
    /** RapidAPI is metered and has already 402'd once for real — 402 is the
     *  DEFAULT here so a lane that forgets to arm anything still cannot pretend
     *  ingest works. */
    rapidapi: { status: 402 },
    /** Supabase is DENIED by default: nothing in QA may touch the service role. */
    supabase: { status: 403 },
    openai: { status: null, responseContent: null },
    groq: { status: null },
    deepgram: { status: null },
  };
}

function freshState() {
  return {
    recorded: [],
    /**
     * FULL outbound emails, untruncated — see `GET /qa/emails`.
     *
     * ⛔ `recorded` CANNOT BE USED FOR THIS. `summarise()` cuts every body at
     * 800 characters, and an email's body is `emailShell(...)` — ~2KB of
     * inlined CSS before a single word of content. The 6-digit 2FA code sits
     * in a <div> well past the cut, so `/qa/recorded` shows the send happened
     * and can never show what it said.
     *
     * ⛔ AND NOT THE `Idempotency-Key` HEADER EITHER. `sendTwoFactorCodeEmail`
     * builds `messageKey: 2fa-code-<to>-<code>` (lib/email/two-factor.ts:58)
     * and that key rides as an idempotency header — which is a plaintext
     * secret in a header and is being removed. Anything that reads the code
     * from there breaks the moment it lands. Parse the BODY.
     */
    emails: [],
    knobs: freshKnobs(),
    /** spreadsheetId -> tab -> rows (row 0 is the header). */
    sheets: new Map(),
    pfm: {
      seq: 0,
      /** social_post_id -> { externalId, accountIds, polls, createdAt } */
      posts: new Map(),
      /** external_id -> social_post_id, for duplicateIdOnRetry. */
      byExternalId: new Map(),
      /** provider account id -> account row. */
      accounts: new Map(),
      oauthTickets: new Map(),
    },
    seq: 0,
  };
}

const state = freshState();

/** Monotonic ids so a repro can name the exact row it means. */
function nextId(prefix) {
  state.seq += 1;
  return `${prefix}${String(state.seq).padStart(6, "0")}`;
}

function snowflake() {
  state.seq += 1;
  return String(1500000000000000000n + BigInt(state.seq));
}

// ─── the in-memory spreadsheet ───────────────────────────────────────────────

/** The sheet for one (spreadsheet, tab), created with its header on first use. */
function sheetFor(spreadsheetId, tab) {
  let byTab = state.sheets.get(spreadsheetId);
  if (!byTab) {
    byTab = new Map();
    state.sheets.set(spreadsheetId, byTab);
  }
  let rows = byTab.get(tab);
  if (!rows) {
    rows = [[...HANDOFF_SHEET_HEADER_ROW]];
    byTab.set(tab, rows);
  }
  return rows;
}

/**
 * `Tab!A1`, `Tab!A:AE`, `'My Tab'!O5`, `Tab!B5:F5` → the pieces we need.
 * Split on the LAST `!` so a tab name containing one survives.
 */
export function parseA1Range(range) {
  const bang = range.lastIndexOf("!");
  const tab = (bang === -1 ? "" : range.slice(0, bang)).replace(/^'|'$/g, "");
  const a1 = bang === -1 ? range : range.slice(bang + 1);
  const [start, end] = a1.split(":");
  const cell = (s) => {
    const m = /^([A-Za-z]*)(\d*)$/.exec(s ?? "");
    if (!m) return { col: null, row: null };
    return {
      col: m[1] ? columnIndex(m[1]) : null,
      row: m[2] ? Number(m[2]) : null,
    };
  };
  return { tab, start: cell(start), end: cell(end ?? start) };
}

/** "A" -> 0, "AE" -> 30. The inverse of columnLetter in handoff-writer.ts. */
export function columnIndex(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function columnLetter(index) {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** The header as the CALLER sees it — drifted when that knob is armed. */
function liveHeader(rows) {
  const drift = state.knobs.sheets.driftedHeader;
  const header = [...(rows[0] ?? [])];
  if (!drift) return header;
  const from = drift === true ? "caption" : drift.from;
  const to = drift === true ? "caption_v2" : drift.to;
  const i = header.indexOf(from);
  if (i !== -1) header[i] = to;
  return header;
}

/** Google omits trailing empty cells. `shortRows:false` pads instead. */
function renderRow(row, width) {
  const padded = [...row];
  while (padded.length < width) padded.push("");
  if (!state.knobs.sheets.shortRows) return padded;
  let end = padded.length;
  while (end > 0 && (padded[end - 1] === "" || padded[end - 1] == null)) end -= 1;
  return padded.slice(0, end);
}

// ─── request plumbing ────────────────────────────────────────────────────────

function summarise(body) {
  if (body == null || body === "") return null;
  if (typeof body !== "object") return String(body).slice(0, 400);
  try {
    const json = JSON.stringify(body);
    return json.length > 800 ? `${json.slice(0, 800)}…` : json;
  } catch {
    return "[unserialisable]";
  }
}

function record(service, req, url, body) {
  state.recorded.push({
    at: new Date().toISOString(),
    service,
    method: req.method,
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
    body: summarise(body),
  });
}

function send(res, status, payload, headers = {}) {
  if (status === 204 || payload === undefined) {
    res.writeHead(status, headers);
    res.end();
    return;
  }
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    ...headers,
  });
  res.end(text);
}

function googleError(status, message, statusText) {
  return { error: { code: status, message, status: statusText ?? "UNKNOWN" } };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (raw.length === 0) return { raw: "", json: null };
  try {
    return { raw, json: JSON.parse(raw) };
  } catch {
    return { raw, json: null };
  }
}

// ─── /sheets — Google Sheets v4 ──────────────────────────────────────────────

async function handleSheets(req, res, url, body, rest) {
  const k = state.knobs.sheets;

  // /v4/spreadsheets/{id}/values/{range}[:append]
  const m = /^\/v4\/spreadsheets\/([^/]+)\/values\/([^/]+?)(?::(append|clear))?$/.exec(
    rest,
  );
  if (!m) return send(res, 404, googleError(404, `no stub route for ${rest}`, "NOT_FOUND"));

  const spreadsheetId = decodeURIComponent(m[1]);
  const range = decodeURIComponent(m[2]);
  const verb = m[3];
  const { tab, start, end } = parseA1Range(range);
  const rows = sheetFor(spreadsheetId, tab);

  if (verb === "append") {
    if (k.appendStatus) {
      return send(
        res,
        k.appendStatus,
        googleError(k.appendStatus, "QA stub: append rejected", "INTERNAL"),
      );
    }
    const values = Array.isArray(body?.values) ? body.values : [];
    const first = rows.length + 1;
    for (const v of values) rows.push(v.map((c) => (c == null ? "" : String(c))));
    const last = rows.length;
    const width = Math.max(1, ...values.map((v) => v.length));
    const updatedRange = `${tab}!A${first}:${columnLetter(width - 1)}${last}`;
    // COMMIT FIRST, THEN HANG: the row is already in the sheet when the caller
    // gives up. That asymmetry is the whole point of this knob.
    if (k.appendTimeoutAfterWrite) await sleep(k.timeoutMs);
    return send(res, 200, {
      spreadsheetId,
      tableRange: `${tab}!A1:${columnLetter(width - 1)}${first - 1}`,
      updates: {
        spreadsheetId,
        updatedRange,
        updatedRows: values.length,
        updatedColumns: width,
        updatedCells: values.length * width,
      },
    });
  }

  if (req.method === "GET") {
    if (k.getStatus) {
      return send(
        res,
        k.getStatus,
        googleError(k.getStatus, "QA stub: read rejected", "INTERNAL"),
      );
    }
    const header = liveHeader(rows);
    const width = Math.max(header.length, ...rows.map((r) => r.length));
    const firstRow = start.row ?? 1;
    const lastRow = end.row ?? rows.length;
    const firstCol = start.col ?? 0;
    const lastCol = end.col ?? width - 1;
    const out = [];
    for (let i = firstRow - 1; i < Math.min(lastRow, rows.length); i++) {
      const source = i === 0 ? header : rows[i];
      out.push(renderRow(source, width).slice(firstCol, lastCol + 1));
    }
    // An empty range omits `values` entirely — client.ts documents that case.
    return send(res, 200, out.length === 0 ? { range } : { range, majorDimension: "ROWS", values: out });
  }

  if (req.method === "PUT") {
    if (k.updateStatus) {
      return send(
        res,
        k.updateStatus,
        googleError(k.updateStatus, "QA stub: update rejected", "INTERNAL"),
      );
    }
    const values = Array.isArray(body?.values) ? body.values : [];
    const baseRow = (start.row ?? 1) - 1;
    const baseCol = start.col ?? 0;
    values.forEach((rowValues, r) => {
      const target = rows[baseRow + r] ?? (rows[baseRow + r] = []);
      rowValues.forEach((cell, c) => {
        while (target.length < baseCol + c) target.push("");
        target[baseCol + c] = cell == null ? "" : String(cell);
      });
    });
    return send(res, 200, {
      spreadsheetId,
      updatedRange: range,
      updatedRows: values.length,
      updatedColumns: Math.max(0, ...values.map((v) => v.length)),
      updatedCells: values.reduce((n, v) => n + v.length, 0),
    });
  }

  return send(res, 405, googleError(405, "method not allowed", "FAILED_PRECONDITION"));
}

// ─── /oauth — the Google token endpoint ──────────────────────────────────────

function handleOauth(req, res, url, body, rest) {
  if (rest !== "/token") return send(res, 404, { error: "not_found" });
  const k = state.knobs.oauth;
  if (k.tokenStatus) {
    return send(res, k.tokenStatus, {
      error: k.tokenError,
      error_description: "QA stub: token exchange refused",
    });
  }
  return send(res, 200, {
    access_token: nextId("ya29.qa-"),
    expires_in: 3599,
    scope: "https://www.googleapis.com/auth/spreadsheets",
    token_type: "Bearer",
  });
}

// ─── /pfm — Post for Me ──────────────────────────────────────────────────────

async function handlePfm(req, res, url, body, rest) {
  const k = state.knobs.pfm;
  const q = url.searchParams;

  if (req.method === "GET" && rest === "/oauth/authorize") {
    const ticket = state.pfm.oauthTickets.get(q.get("ticket"));
    if (!ticket || !k.oauthCallbackUrl || ticket.callback !== k.oauthCallbackUrl) {
      return send(res, 403, { error: "No scoped synthetic authorization ticket" });
    }
    if (!ticket.accountId) {
      const account = {
        id: nextId("sa_qa"), platform: ticket.platform,
        username: `qa_${ticket.platform}`, user_id: nextId("pu_qa"),
        profile_photo_url: null, external_id: ticket.externalId,
        status: "connected", access_token_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      };
      state.pfm.accounts.set(account.id, account);
      ticket.accountId = account.id;
    }
    const target = new URL(ticket.callback);
    target.searchParams.set("accountIds", ticket.accountId);
    target.searchParams.set("isSuccess", "true");
    res.writeHead(302, { Location: target.toString(), "Cache-Control": "no-store" });
    return res.end();
  }

  if (req.method === "POST" && rest === "/v1/social-accounts/auth-url") {
    if (k.oauthCallbackUrl) {
      let valid = false;
      try {
        const origin = new URL(process.env.QA_ORIGIN ?? "");
        const target = new URL(k.oauthCallbackUrl);
        valid = origin.protocol === "http:" && ["localhost", "127.0.0.1"].includes(origin.hostname)
          && origin.port !== "3000" && origin.port !== "" && origin.origin === process.env.QA_ORIGIN
          && target.href === `${origin.origin}/api/oauth/post-for-me/callback`
          && (!body?.redirect_url_override || body.redirect_url_override === target.href)
          && typeof body?.external_id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(body.external_id)
          && ["tiktok", "tiktok_business", "instagram", "youtube", "facebook"].includes(body?.platform);
      } catch { /* Invalid or missing scoped origin fails closed. */ }
      if (!valid) return send(res, 400, { error: "Synthetic OAuth requires the exact approved local callback" });
      const ticket = nextId("oauth_qa");
      state.pfm.oauthTickets.set(ticket, { externalId: body.external_id, platform: body.platform, callback: k.oauthCallbackUrl, accountId: null });
      return send(res, 200, { url: `${selfOrigin(req)}/pfm/oauth/authorize?ticket=${encodeURIComponent(ticket)}`, platform: body.platform });
    }
    return send(res, 200, {
      url: `${selfOrigin(req)}/pfm/oauth/authorize?state=${encodeURIComponent(
        String(body?.external_id ?? ""),
      )}`,
      platform: String(body?.platform ?? "tiktok"),
    });
  }

  if (req.method === "POST" && rest === "/v1/social-posts") {
    if (k.publishStatus) {
      const headers =
        k.publishStatus === 429 && k.retryAfter != null
          ? { "Retry-After": String(k.retryAfter) }
          : {};
      return send(
        res,
        k.publishStatus,
        { error: { message: `QA stub: publish rejected (${k.publishStatus})` } },
        headers,
      );
    }
    if (k.publishTimeout) await sleep(k.timeoutMs);

    const externalId = String(body?.external_id ?? "");
    const accountIds = Array.isArray(body?.social_accounts)
      ? body.social_accounts.map(String)
      : [];
    const prior = state.pfm.byExternalId.get(externalId);
    // A REAL PFM create is NOT idempotent — the same external_id makes a SECOND
    // post. This knob makes it behave the other way so a hunter can prove which
    // behaviour the app is actually relying on.
    if (k.duplicateIdOnRetry && prior) {
      return send(res, 200, { id: prior, external_id: externalId });
    }
    const id = nextId("sp_qa");
    state.pfm.posts.set(id, {
      id,
      externalId,
      accountIds,
      polls: 0,
      createdAt: new Date().toISOString(),
    });
    if (externalId) state.pfm.byExternalId.set(externalId, id);
    return send(res, 200, { id, external_id: externalId, status: "processing" });
  }

  if (req.method === "GET" && rest === "/v1/social-posts") {
    const externalId = q.get("external_id");
    const data = [...state.pfm.posts.values()]
      .filter((p) => !externalId || p.externalId === externalId)
      .map((p) => ({ id: p.id, external_id: p.externalId, created_at: p.createdAt }));
    return send(res, 200, { data });
  }

  if (req.method === "GET" && rest === "/v1/social-post-results") {
    const postId = q.get("post_id");
    const post = postId ? state.pfm.posts.get(postId) : null;
    if (!post) return send(res, 200, { data: [] });
    post.polls += 1;
    if (post.polls <= k.resultDelayPolls) return send(res, 200, { data: [] });
    const ids = post.accountIds.length > 0 ? post.accountIds : [null];
    const data = ids.map((accountId, i) => ({
      id: `${post.id}-r${i}`,
      post_id: post.id,
      social_account_id: accountId,
      success: !k.publishThenFail,
      error: k.publishThenFail ? "Failed to post" : null,
      details: k.publishThenFail
        ? { error: { message: "Failed to post", response: { data: { error: { code: "qa_forced_failure", message: "QA stub forced FAILED on poll" } } } } }
        : null,
      platform_data: k.publishThenFail
        ? null
        : { id: `${post.id.replace("sp_qa", "pp")}_${i}`, url: `https://example.invalid/p/${post.id}/${i}` },
    }));
    return send(res, 200, { data });
  }

  if (req.method === "GET" && rest === "/v1/social-accounts") {
    const externalId = q.get("external_id");
    const platform = q.get("platform");
    const data = [...state.pfm.accounts.values()].filter(
      (a) =>
        (!externalId || a.external_id === externalId) &&
        (!platform || a.platform === platform),
    );
    if (data.length === 0 && externalId && !k.oauthCallbackUrl) {
      // A connect flow that reaches here has just "authorised": mint the row it
      // is looking for so the callback can bind instead of dead-ending.
      const acct = {
        id: nextId("sa_qa"),
        platform: platform ?? "tiktok",
        username: `qa_${platform ?? "tiktok"}`,
        user_id: nextId("pu_qa"),
        profile_photo_url: null,
        external_id: externalId,
        status: "connected",
        access_token_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      };
      state.pfm.accounts.set(acct.id, acct);
      return send(res, 200, { data: [acct] });
    }
    return send(res, 200, { data });
  }

  const disconnect = /^\/v1\/social-accounts\/([^/]+)\/disconnect$/.exec(rest);
  if (disconnect && req.method === "POST") {
    const acct = state.pfm.accounts.get(decodeURIComponent(disconnect[1]));
    if (acct) acct.status = "disconnected";
    return send(res, 200, { ok: true });
  }

  const feed = /^\/v1\/social-account-feeds\/([^/]+)$/.exec(rest);
  if (feed && req.method === "GET") {
    return send(res, 200, { data: [], meta: { cursor: null, has_more: false, limit: 50 } });
  }

  return send(res, 404, { error: { message: `no stub route for ${rest}` } });
}

// ─── /discord ────────────────────────────────────────────────────────────────

function handleDiscord(req, res, url, body, rest) {
  const k = state.knobs.discord;
  if (k.status) {
    const headers = k.status === 429 ? { "Retry-After": "1" } : {};
    return send(res, k.status, { message: "QA stub", code: 0, retry_after: 1, global: false }, headers);
  }
  // Everything after the /discord prefix still carries Discord's own /api/v10.
  const p = rest.replace(/^\/api\/v\d+/, "");

  if (req.method === "GET" && p === "/users/@me") {
    return send(res, 200, { id: snowflake(), username: "ripple-qa-bot", bot: true });
  }
  let m;
  if ((m = /^\/guilds\/([^/]+)$/.exec(p)) && req.method === "GET") {
    return send(res, 200, { id: m[1], name: "Ripple QA Guild" });
  }
  if ((m = /^\/guilds\/([^/]+)\/roles$/.exec(p)) && req.method === "GET") {
    return send(res, 200, [
      { id: snowflake(), name: "Ripple Bot", position: 10 },
      { id: snowflake(), name: "creator", position: 3 },
      { id: snowflake(), name: "editor", position: 2 },
    ]);
  }
  if ((m = /^\/guilds\/([^/]+)\/channels$/.exec(p))) {
    if (req.method === "GET") return send(res, 200, []);
    if (req.method === "POST") {
      return send(res, 200, {
        id: snowflake(),
        name: String(body?.name ?? "qa-channel"),
        type: body?.type ?? 0,
        parent_id: body?.parent_id ?? null,
        guild_id: m[1],
      });
    }
  }
  if ((m = /^\/guilds\/([^/]+)\/members$/.exec(p)) && req.method === "GET") {
    return send(res, 200, []);
  }
  if ((m = /^\/guilds\/([^/]+)\/members\/([^/]+)$/.exec(p))) {
    if (req.method === "GET") {
      return send(res, 200, {
        user: { id: m[2], username: `qa_member_${m[2]}` },
        roles: [],
        joined_at: new Date().toISOString(),
      });
    }
    return send(res, 204);
  }
  if (/^\/guilds\/[^/]+\/members\/[^/]+\/roles\/[^/]+$/.test(p)) return send(res, 204);
  if ((m = /^\/channels\/([^/]+)\/messages$/.exec(p)) && req.method === "POST") {
    return send(res, 200, { id: snowflake(), channel_id: m[1] });
  }
  if ((m = /^\/channels\/([^/]+)\/messages\/([^/]+)$/.exec(p))) {
    if (req.method === "DELETE") return send(res, 204);
    return send(res, 200, { id: m[2], channel_id: m[1] });
  }
  if ((m = /^\/channels\/([^/]+)\/threads$/.exec(p)) && req.method === "POST") {
    return send(res, 200, { id: snowflake(), parent_id: m[1] });
  }
  if ((m = /^\/channels\/([^/]+)$/.exec(p))) {
    if (req.method === "DELETE") return send(res, 200, { id: m[1] });
    return send(res, 200, { id: m[1], name: "qa-channel", type: 0, parent_id: null });
  }
  // Anything unmapped still answers plausibly rather than breaking a flow the
  // lane is not testing — and it is RECORDED, so an unmapped call is visible.
  if (req.method === "POST") return send(res, 200, { id: snowflake() });
  if (req.method === "GET") return send(res, 200, {});
  return send(res, 204);
}

// ─── /googleapis — www.googleapis.com: Drive v3 and the YouTube Data API ─────
//
// lib/drive/folder-metadata.ts, lib/sync/youtube-sync.ts,
// lib/posting/youtube-insights.ts, lib/posting/youtube.ts and
// app/api/oauth/youtube/callback/route.ts all live on this host. It answered
// 404 "no service" for a whole lane because the guard rewrote it to
// `googleapis` and nothing here carried that name.
function handleGoogleApis(req, res, url, body, rest) {
  const k = state.knobs.googleapis;
  if (k.status) return send(res, k.status, googleError(k.status, "QA stub: googleapis rejected", "INTERNAL"));

  // Drive: a resumable/streamed download of a file's bytes.
  if (/^\/drive\/v3\/files\/[^/]+$/.test(rest) && url.searchParams.get("alt") === "media") {
    return send(res, 200, "qa-drive-bytes", { "Content-Type": "video/mp4" });
  }
  let m;
  if ((m = /^\/drive\/v3\/files\/([^/]+)$/.exec(rest))) {
    return send(res, 200, {
      id: m[1],
      name: `qa-${m[1]}`,
      mimeType: "application/vnd.google-apps.folder",
      driveId: null,
      modifiedTime: new Date().toISOString(),
    });
  }
  if (rest === "/drive/v3/files") {
    return send(res, 200, { files: [], incompleteSearch: false, nextPageToken: null });
  }

  // YouTube Data API v3 — an empty but well-formed page, which is what a
  // channel with no matching video legitimately returns.
  if (/^\/youtube\/v3\/(videos|channels|search)$/.test(rest)) {
    return send(res, 200, {
      kind: `youtube#${rest.split("/").pop()}ListResponse`,
      items: [],
      pageInfo: { totalResults: 0, resultsPerPage: 0 },
    });
  }
  // The resumable upload handshake: the real API answers with a Location.
  if (rest.startsWith("/upload/youtube/v3/videos")) {
    if (req.method === "POST") {
      return send(res, 200, { ok: true }, { Location: `${selfOrigin(req)}/googleapis/upload/youtube/v3/videos?upload_id=${nextId("qaup_")}` });
    }
    return send(res, 200, { kind: "youtube#video", id: nextId("qayt_") });
  }
  return send(res, 404, googleError(404, `no stub route for ${rest}`, "NOT_FOUND"));
}

// ─── /ses — the SES failover out of lib/email/providers.ts ───────────────────
//
// `@aws-sdk/client-ses` speaks the AWS Query protocol: POST / with a form body
// and an XML reply. Returning JSON here would make the SDK throw a parse error
// that looks nothing like a mail failure, so the shape matters.
function handleSes(req, res) {
  const k = state.knobs.ses;
  if (k.status) {
    return send(
      res,
      k.status,
      `<ErrorResponse xmlns="http://ses.amazonaws.com/doc/2010-12-01/"><Error><Type>Sender</Type><Code>MessageRejected</Code><Message>QA stub: SES rejected</Message></Error><RequestId>qa</RequestId></ErrorResponse>`,
      { "Content-Type": "text/xml; charset=utf-8" },
    );
  }
  const id = nextId("qa-ses-");
  return send(
    res,
    200,
    `<SendEmailResponse xmlns="http://ses.amazonaws.com/doc/2010-12-01/"><SendEmailResult><MessageId>${id}</MessageId></SendEmailResult><ResponseMetadata><RequestId>qa</RequestId></ResponseMetadata></SendEmailResponse>`,
    { "Content-Type": "text/xml; charset=utf-8" },
  );
}

// ─── /resend ─────────────────────────────────────────────────────────────────

/**
 * Keep the mailbox bounded. A long Playwright run signs in dozens of times and
 * every shell is ~2KB; 200 is far more than any spec reads back and cannot
 * grow into the stub's memory.
 */
const EMAIL_LOG_LIMIT = 200;

/** Record one outbound email in full. `to` is normalised to an array. */
function recordEmail(provider, { to, subject, html, text }) {
  state.emails.push({
    at: new Date().toISOString(),
    provider,
    to: Array.isArray(to) ? to : [to].filter(Boolean),
    subject: subject ?? null,
    html: html ?? null,
    text: text ?? null,
  });
  if (state.emails.length > EMAIL_LOG_LIMIT) {
    state.emails.splice(0, state.emails.length - EMAIL_LOG_LIMIT);
  }
}

function handleResend(req, res, url, body, rest) {
  const k = state.knobs.resend;
  // Captured BEFORE the knob check on purpose: a forced-failure run still
  // wants the evidence that the app tried to send, and what it tried to send.
  if (req.method === "POST" && rest.startsWith("/emails") && body && typeof body === "object") {
    recordEmail("resend", body);
  }
  if (k.status) return send(res, k.status, { name: "qa_error", message: "QA stub" });
  if (req.method === "POST" && rest.startsWith("/emails")) {
    return send(res, 200, { id: nextId("re_qa_") });
  }
  return send(res, 200, { id: nextId("re_qa_") });
}

// ─── /stripe ─────────────────────────────────────────────────────────────────
//
// Only what the webhook handlers reach for AFTER an event lands:
// subscriptions.retrieve, checkout.sessions.list/retrieve, invoices, customers.
// The events themselves are forged offline — see stripe-event.mjs.

/** Profile-only Wise fixture. Never confirms a payout or accepts arbitrary tokens. */
function handleWise(req, res, url, body, rest) {
  if (req.method !== "GET" || rest !== "/v2/profiles") {
    return send(res, 403, { error: "Wise QA adapter permits profile reads only" });
  }
  if (state.knobs.wise.status !== 200) {
    return send(res, state.knobs.wise.status ?? 403, { error: "Wise profile fixture is not armed" });
  }
  if (req.headers.authorization !== "Bearer qa-wise-profile-token") {
    return send(res, 401, { error: "Unknown synthetic Wise token" });
  }
  return send(res, 200, state.knobs.wise.profiles);
}

function handleStripe(req, res, url, body, rest) {
  const k = state.knobs.stripe;
  if (k.status) {
    return send(res, k.status, {
      error: { type: "api_error", message: "QA stub", code: "qa_forced" },
    });
  }
  const now = Math.floor(Date.now() / 1000);
  let m;

  if ((m = /^\/v1\/subscriptions\/([^/]+)$/.exec(rest)) && req.method === "GET") {
    return send(res, 200, {
      id: m[1],
      object: "subscription",
      status: "active",
      livemode: false,
      customer: "cus_qa_0001",
      cancel_at_period_end: false,
      current_period_start: now - 86_400,
      current_period_end: now + 86_400 * 29,
      items: {
        object: "list",
        data: [
          {
            id: "si_qa_0001",
            object: "subscription_item",
            current_period_start: now - 86_400,
            current_period_end: now + 86_400 * 29,
            price: {
              id: process.env.STRIPE_PRICE_MONTHLY ?? "price_qa_pro_monthly",
              object: "price",
              recurring: { interval: "month" },
            },
          },
        ],
      },
      metadata: {},
    });
  }

  if (rest === "/v1/checkout/sessions" && req.method === "GET") {
    const pi = url.searchParams.get("payment_intent");
    return send(res, 200, {
      object: "list",
      has_more: false,
      data: pi
        ? [
            {
              id: "cs_qa_0001",
              object: "checkout.session",
              livemode: false,
              payment_intent: pi,
              payment_status: "paid",
              mode: "payment",
              metadata: { kind: "credit_topup" },
            },
          ]
        : [],
    });
  }
  if (rest === "/v1/checkout/sessions" && req.method === "POST") {
    return send(res, 200, {
      id: nextId("cs_qa_"),
      object: "checkout.session",
      livemode: false,
      url: `${selfOrigin(req)}/stripe/hosted-checkout`,
    });
  }
  if ((m = /^\/v1\/checkout\/sessions\/([^/]+)$/.exec(rest)) && req.method === "GET") {
    return send(res, 200, {
      id: m[1],
      object: "checkout.session",
      livemode: false,
      payment_status: "paid",
      metadata: {},
    });
  }
  if ((m = /^\/v1\/invoices\/([^/]+)$/.exec(rest)) && req.method === "GET") {
    return send(res, 200, {
      id: m[1],
      object: "invoice",
      livemode: false,
      customer: "cus_qa_0001",
      subscription: "sub_qa_0001",
      status: "paid",
      amount_paid: 4900,
      currency: "usd",
      lines: { object: "list", data: [] },
    });
  }
  if ((m = /^\/v1\/customers\/([^/]+)$/.exec(rest)) && req.method === "GET") {
    return send(res, 200, {
      id: m[1],
      object: "customer",
      livemode: false,
      email: "creator-qa@qa.ripple.local",
      metadata: {},
    });
  }
  return send(res, 200, { object: "list", data: [], has_more: false });
}

// ─── the small ones ──────────────────────────────────────────────────────────

function handleRapidapi(req, res) {
  const k = state.knobs.rapidapi;
  if (k.status && k.status !== 200) {
    return send(res, k.status, { message: "QA stub: RapidAPI quota exhausted" });
  }
  return send(res, 200, { data: [] });
}

function handleSupabase(req, res) {
  const k = state.knobs.supabase;
  if (k.status && k.status !== 200) {
    return send(res, k.status, {
      message: "QA stub: Supabase is denied in the sealed environment",
    });
  }
  return send(res, 200, {});
}

function handleChatCompletion(res, service) {
  const k = state.knobs[service];
  if (k.status) return send(res, k.status, { error: { message: "QA stub" } });
  return send(res, 200, {
    id: nextId("chatcmpl_qa_"),
    object: "chat.completion",
    model: `${service}-qa-stub`,
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: {
          role: "assistant",
          content: typeof k.responseContent === "string" ? k.responseContent : "{}",
        },
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}

function handleDeepgram(res) {
  const k = state.knobs.deepgram;
  if (k.status) return send(res, k.status, { err_msg: "QA stub" });
  return send(res, 200, {
    metadata: { request_id: nextId("dg_qa_"), duration: 12.3 },
    results: {
      channels: [
        {
          alternatives: [
            {
              transcript: "qa stub transcript",
              confidence: 0.99,
              words: [],
              paragraphs: { transcript: "qa stub transcript", paragraphs: [] },
            },
          ],
        },
      ],
    },
  });
}

// ─── /qa — the control plane ─────────────────────────────────────────────────

/** Deep-merge only one level down; every knob group is flat. */
function armKnobs(patch) {
  for (const [service, values] of Object.entries(patch ?? {})) {
    if (!state.knobs[service]) throw new Error(`unknown stub service: ${service}`);
    for (const [name, value] of Object.entries(values ?? {})) {
      if (!(name in state.knobs[service])) {
        throw new Error(`unknown knob: ${service}.${name}`);
      }
      state.knobs[service][name] = value;
    }
  }
}

/** A platform-correct link a staff member would paste, per platform cell. */
function staffLinkFor(platform, variant, seq) {
  const p = String(platform ?? "").toLowerCase();
  const good = {
    tiktok: `https://www.tiktok.com/@qa_creator/video/74${String(seq).padStart(16, "0")}`,
    youtube: `https://www.youtube.com/watch?v=QAstub${String(seq).padStart(5, "0")}`,
    instagram: `https://www.instagram.com/reel/QAstub${String(seq).padStart(5, "0")}/`,
    facebook: `https://www.facebook.com/reel/10${String(seq).padStart(14, "0")}`,
  };
  switch (variant) {
    case "garbage":
      // What a human actually types when they are in a hurry. No URL at all —
      // the post still counts as published, with no platform id to mint.
      return "posted ✅ 3:15pm";
    case "shortened":
      return `https://bit.ly/qa${String(seq).padStart(5, "0")}`;
    case "wrongPlatform":
      // A YouTube row answered with a TikTok link, and vice versa.
      return p === "youtube" ? good.tiktok : good.youtube;
    case "trailingPunctuation":
      return `${good[p] ?? good.tiktok}.`;
    case "twoLinks":
      return `${good[p] ?? good.tiktok} ${good.youtube}`;
    default:
      return good[p] ?? good.tiktok;
  }
}

/**
 * THE STAFF SIMULATOR. A human opens the sheet and types into `post_link`.
 *
 * Body: { postId, spreadsheetId?, tab?, postLink?, links?, variant?, rowNumber? }
 * `postLink` wins if given; otherwise `variant` picks a realistic shape
 * (good | garbage | shortened | wrongPlatform | trailingPunctuation | twoLinks).
 * Returns the rows it filled so a test can assert against sheet positions.
 */
function staffFill(payload) {
  const spreadsheetId =
    payload.spreadsheetId ?? [...state.sheets.keys()][0] ?? "qa-sheet";
  const byTab = state.sheets.get(spreadsheetId);
  const tab = payload.tab ?? (byTab ? [...byTab.keys()][0] : "Untitled");
  const rows = sheetFor(spreadsheetId, tab);
  const header = rows[0] ?? [];
  const postIdCol = header.indexOf("post_id");
  const postLinkCol = header.indexOf("post_link");
  const platformCol = header.indexOf("platform");
  if (postIdCol === -1 || postLinkCol === -1) {
    throw new Error("sheet has no post_id/post_link column");
  }
  const links = payload.links ?? (payload.postLink ? [payload.postLink] : null);
  const filled = [];
  let seq = 0;
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    if (payload.rowNumber && i + 1 !== payload.rowNumber) continue;
    if (payload.postId && (row[postIdCol] ?? "").trim() !== payload.postId) continue;
    const value = links
      ? links[Math.min(seq, links.length - 1)]
      : staffLinkFor(row[platformCol], payload.variant, i);
    while (row.length <= postLinkCol) row.push("");
    row[postLinkCol] = value;
    filled.push({ rowNumber: i + 1, postId: row[postIdCol], postLink: value });
    seq += 1;
  }
  return { spreadsheetId, tab, filled };
}

function handleQa(req, res, url, body, rest) {
  if (rest === "/health") return send(res, 200, { ok: true });
  if (rest === "/recorded" && req.method === "GET") {
    const service = url.searchParams.get("service");
    return send(res, 200, {
      count: state.recorded.length,
      recorded: service
        ? state.recorded.filter((r) => r.service === service)
        : state.recorded,
    });
  }
  /**
   * GET /qa/emails[?to=<address>][&limit=<n>]
   *
   * Every outbound email in FULL, newest last — the readable mailbox that
   * `/qa/recorded` cannot be (it truncates bodies at 800 chars, and an email
   * body opens with ~2KB of inlined CSS). `?to=` filters by recipient,
   * case-insensitively.
   *
   * This is what makes e2e login work under 2FA: the code is in the body and
   * nowhere else that is safe to read.
   */
  if (rest === "/emails" && req.method === "GET") {
    const to = url.searchParams.get("to");
    const limit = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
    let emails = to
      ? state.emails.filter((e) =>
          e.to.some((addr) => String(addr).toLowerCase() === to.toLowerCase()),
        )
      : state.emails;
    if (Number.isFinite(limit) && limit > 0) emails = emails.slice(-limit);
    return send(res, 200, { count: emails.length, emails });
  }
  if (rest === "/emails" && req.method === "DELETE") {
    const n = state.emails.length;
    state.emails = [];
    return send(res, 200, { ok: true, cleared: n });
  }
  if (rest === "/reset" && req.method === "POST") {
    // A lane inheriting the PREVIOUS lane's armed knobs manufactures findings
    // (a stale sheets.shortRows + oauth.tokenError turned a healthy append into
    // an HTTP 500). Every reset is logged so a repro can prove the lane started
    // from the OFF values.
    console.log(`[qa-stubs] RESET at ${new Date().toISOString()} — ${state.recorded.length} recorded request(s) and every knob cleared`);
    const next = freshState();
    state.recorded = next.recorded;
    state.emails = next.emails;
    state.knobs = next.knobs;
    state.sheets = next.sheets;
    state.pfm = next.pfm;
    state.seq = 0;
    return send(res, 200, { ok: true });
  }
  if (rest === "/knobs" && req.method === "GET") return send(res, 200, state.knobs);
  if (rest === "/knobs" && req.method === "POST") {
    try {
      armKnobs(body);
    } catch (err) {
      return send(res, 400, { error: String(err.message ?? err) });
    }
    return send(res, 200, state.knobs);
  }
  if (rest === "/sheet" && req.method === "GET") {
    const out = {};
    for (const [id, byTab] of state.sheets) {
      out[id] = Object.fromEntries([...byTab].map(([tab, rows]) => [tab, rows]));
    }
    return send(res, 200, out);
  }
  if (rest === "/staff/fill" && req.method === "POST") {
    try {
      return send(res, 200, staffFill(body ?? {}));
    } catch (err) {
      return send(res, 400, { error: String(err.message ?? err) });
    }
  }
  return send(res, 404, { error: `no control route ${rest}` });
}

// ─── the server ──────────────────────────────────────────────────────────────

function selfOrigin(req) {
  return `http://${req.headers.host ?? "127.0.0.1:4100"}`;
}

const SERVICES = {
  sheets: handleSheets,
  // The guard rewrites oauth2.googleapis.com and accounts.google.com onto
  // `google-oauth`. `oauth` is kept as an alias so older recorded evidence and
  // hand-written probes still resolve.
  "google-oauth": handleOauth,
  oauth: handleOauth,
  googleapis: handleGoogleApis,
  ses: handleSes,
  pfm: handlePfm,
  discord: handleDiscord,
  resend: handleResend,
  stripe: handleStripe,
  wise: handleWise,
  rapidapi: handleRapidapi,
  supabase: handleSupabase,
  openai: (req, res) => handleChatCompletion(res, "openai"),
  groq: (req, res) => handleChatCompletion(res, "groq"),
  deepgram: (req, res) => handleDeepgram(res),
};

export function createQaStubServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", selfOrigin(req));
    const [, service, ...tail] = url.pathname.split("/");
    const rest = `/${tail.join("/")}`;
    const { json, raw } = await readBody(req);
    const body = json ?? (raw ? Object.fromEntries(new URLSearchParams(raw)) : null);

    if (service === "qa") {
      // The control plane is not part of the evidence trail.
      try {
        return handleQa(req, res, url, body, rest);
      } catch (err) {
        return send(res, 500, { error: String(err?.message ?? err) });
      }
    }

    record(service, req, url, body);
    const handler = SERVICES[service];
    if (!handler) {
      return send(res, 404, {
        error: `QA stub has no service "${service}" — the egress guard rewrote a host nobody stubbed. Add it here.`,
      });
    }
    try {
      await handler(req, res, url, body, rest);
    } catch (err) {
      send(res, 500, { error: String(err?.message ?? err) });
    }
  });
}

/** The services this stub answers on. The guard's own rewrite table
 *  (`KNOWN_SERVICES` in scripts/qa/guard/qa-preflight.cjs) must be a subset of
 *  this; `__tests__/guard-stub-service-agreement.test.ts` boots this server and
 *  proves it, because three names silently disagreed for a whole lane. */
export const QA_STUB_SERVICES = Object.freeze(Object.keys(SERVICES).sort());

/** Exposed for tests: the live state object, so assertions read it directly. */
export const qaStubState = state;

/** True only when this file is the entrypoint. `process.argv[1]` may be a
 *  RELATIVE path, so it must be resolved before it can be compared. */
const isMain =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.QA_STUB_PORT ?? 4100);
  createQaStubServer().listen(port, "127.0.0.1", () => {
    console.log(`[qa-stubs] listening on http://127.0.0.1:${port}`);
    console.log(
      `[qa-stubs] services: ${QA_STUB_SERVICES.join(", ")} | control: /qa/recorded /qa/emails /qa/reset /qa/knobs /qa/sheet /qa/staff/fill`,
    );
  });
}
