/**
 * MCP connector smoke check, read-only (docs/plans/mcp-connector-spec.md §9.5).
 *
 *   npx tsx scripts/mcp/prod-smoke.mts https://www.rippleugc.com
 *   scripts/qa/infra/qa.sh tsx scripts/mcp/prod-smoke.mts http://localhost:3141   # a sealed lane
 *
 * It sends only GET, HEAD and OPTIONS, plus one unauthenticated POST to
 * /api/mcp that is refused before any state is read or written. It holds no
 * credential and sets no cookie. Exit 0 = every check passed, 1 = a check
 * failed, 2 = bad usage.
 *
 * Checks:
 *   - PRM at the root and at /api/mcp, and the AS metadata: 200, the exact
 *     issuer/resource, no registration_endpoint, no openid/email/profile.
 *   - POST /api/mcp with no auth: 401 with the exact WWW-Authenticate value,
 *     or 503 temporarily_unavailable while the mode is OFF.
 *   - GET /api/mcp: 405, never a redirect.
 *   - OPTIONS on both .well-known documents: CORS headers.
 *   - The apex host (www stripped): what HEAD /api/mcp does there (recorded).
 *   - A non-browser user agent gets no Vercel challenge page on any of these.
 */
const UA = "ripple-mcp-smoke/1.0 (non-browser)";

const arg = process.argv[2];
if (!arg || process.argv.length > 3) {
  console.error("usage: tsx scripts/mcp/prod-smoke.mts <origin>   e.g. https://www.rippleugc.com");
  process.exit(2);
}
let ORIGIN: string;
try {
  const url = new URL(arg);
  if (url.pathname !== "/" || url.search || url.hash) throw new Error("origin only");
  ORIGIN = url.origin;
} catch {
  console.error(`not an origin: ${arg}`);
  process.exit(2);
}
const RESOURCE = `${ORIGIN}/api/mcp`;

type Row = { check: string; ok: boolean; detail: string };
const rows: Row[] = [];
const record = (check: string, ok: boolean, detail: string) => rows.push({ check, ok, detail });

async function call(path: string, init: RequestInit = {}, origin = ORIGIN) {
  const res = await fetch(`${origin}${path}`, {
    ...init, redirect: "manual", cache: "no-store",
    headers: { "user-agent": UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(15_000),
  });
  const text = init.method === "HEAD" || init.method === "OPTIONS" ? "" : await res.text();
  return { res, text };
}
/** Vercel's bot/attack challenge, as a non-browser client sees it. */
function challenged(res: Response, text: string): boolean {
  return /challenge/i.test(res.headers.get("x-vercel-mitigated") ?? "") ||
    /Vercel Security Checkpoint|vercel-challenge/i.test(text);
}
function json(text: string): Record<string, unknown> | null {
  try { const v = JSON.parse(text); return v && typeof v === "object" ? v : null; } catch { return null; }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function check(name: string, fn: () => Promise<void>) {
  try { await fn(); } catch (error) { record(name, false, error instanceof Error ? error.message : String(error)); }
}

const PRM = { resource: RESOURCE, authorization_servers: [ORIGIN], scopes_supported: ["ripple:read", "ripple:write"], bearer_methods_supported: ["header"], resource_name: "Ripple" };
for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/api/mcp"]) {
  await check(`PRM ${path}`, async () => {
    const { res, text } = await call(path);
    const body = json(text);
    record(`PRM ${path}`, res.status === 200 && same(body, PRM) && !challenged(res, text),
      `${res.status} ${challenged(res, text) ? "CHALLENGED " : ""}${text.slice(0, 200)}`);
  });
}

await check("AS metadata", async () => {
  const { res, text } = await call("/.well-known/oauth-authorization-server");
  const body = json(text) ?? {};
  const ok = res.status === 200 && body.issuer === ORIGIN &&
    body.authorization_endpoint === `${ORIGIN}/api/mcp-oauth/authorize` && body.token_endpoint === `${ORIGIN}/api/mcp-oauth/token` &&
    body.revocation_endpoint === `${ORIGIN}/api/mcp-oauth/revoke` && same(body.code_challenge_methods_supported, ["S256"]) &&
    same(body.token_endpoint_auth_methods_supported, ["none"]) && body.client_id_metadata_document_supported === true &&
    body.authorization_response_iss_parameter_supported === true && !("registration_endpoint" in body) &&
    !/openid|"email"|profile/.test(text) && !challenged(res, text);
  record("AS metadata", ok, `${res.status} issuer=${String(body.issuer)}`);
});

for (const path of ["/.well-known/oauth-protected-resource/api/mcp", "/.well-known/oauth-authorization-server"]) {
  await check(`OPTIONS ${path}`, async () => {
    const { res } = await call(path, { method: "OPTIONS", headers: { origin: "https://claude.ai", "access-control-request-method": "GET" } });
    const acao = res.headers.get("access-control-allow-origin");
    record(`OPTIONS ${path}`, res.status < 300 && acao === "*", `${res.status} allow-origin=${acao} allow-methods=${res.headers.get("access-control-allow-methods")}`);
  });
}

await check("POST /api/mcp without auth", async () => {
  const { res, text } = await call("/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  const challenge = `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp", scope="ripple:read ripple:write"`;
  const www = res.headers.get("www-authenticate");
  const off = res.status === 503 && json(text)?.error === "temporarily_unavailable";
  record("POST /api/mcp without auth", (res.status === 401 && www === challenge) || off,
    off ? "503 temporarily_unavailable (mode OFF)" : `${res.status} www-authenticate=${www}`);
});

await check("GET /api/mcp", async () => {
  const { res, text } = await call("/api/mcp");
  record("GET /api/mcp", res.status === 405 && !challenged(res, text), `${res.status}${res.headers.get("location") ? ` location=${res.headers.get("location")}` : ""}`);
});

await check("apex HEAD /api/mcp (recorded)", async () => {
  const host = new URL(ORIGIN).hostname;
  if (!host.startsWith("www.")) { record("apex HEAD /api/mcp (recorded)", true, `skipped: ${host} has no www. prefix`); return; }
  const apex = `${new URL(ORIGIN).protocol}//${host.slice(4)}`;
  const { res } = await call("/api/mcp", { method: "HEAD" }, apex);
  record("apex HEAD /api/mcp (recorded)", true, `${apex} → ${res.status}${res.headers.get("location") ? ` location=${res.headers.get("location")}` : ""}`);
});

const width = Math.max(...rows.map(r => r.check.length));
console.log(`MCP smoke — ${ORIGIN} — user agent "${UA}"`);
for (const r of rows) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.check.padEnd(width)}  ${r.detail}`);
const failed = rows.filter(r => !r.ok).length;
console.log(`${rows.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
