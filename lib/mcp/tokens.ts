import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { McpGrant, Prisma, User } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { sharedRedis } from "@/lib/rate-limit";
import { isTokenRevoked } from "@/lib/auth/session-revocation";
import { buildActorSession, runAsMcpActor, type McpClientKind, type McpScope } from "./actor";
import { mcpAvailableFor, mcpResource } from "./config";
import { isStaffOnly } from "./lenses";
import { normalizeResource, parseScopes, principalRefusal, rateLimit, redirectUrisMatch, type AuthorizationCode } from "./authorize";
import { logMcpAuth } from "./redact";

export class OAuthError extends Error {
  constructor(public error: string, public status = 400) { super(error); }
}
export const hashToken = (raw: string): string => createHash("sha256").update(raw).digest("hex");
export const mintToken = (kind: "ACCESS" | "REFRESH" | "CODE"): string => `rmcp_${kind === "ACCESS" ? "at" : kind === "REFRESH" ? "rt" : "ac"}_${randomBytes(32).toString("base64url")}`;
export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return false;
  return timingSafeEqual(Buffer.from(createHash("sha256").update(verifier).digest("base64url")), Buffer.from(challenge));
}
export async function mintCode(data: AuthorizationCode): Promise<string> {
  const code = mintToken("CODE");
  await sharedRedis().set(`mcp:code:${hashToken(code)}`, JSON.stringify(data), "EX", 60);
  return code;
}
// Both keys must be KEYS arguments so ioredis applies the environment prefix.
const CLAIM_CODE_LUA = `
local code = redis.call('GETDEL', KEYS[1])
if code then
  local pending = { state = 'pending', clientId = cjson.decode(code).clientId }
  redis.call('SET', KEYS[2], cjson.encode(pending), 'EX', 600)
  return {code, ''}
end
local used = redis.call('GET', KEYS[2])
if not used then return {'', ''} end
if string.sub(used, 1, 1) == '{' then
  local pending = cjson.decode(used)
  if pending.clientId == ARGV[1] then
    pending.state = 'reused'
    redis.call('SET', KEYS[2], cjson.encode(pending), 'KEEPTTL')
  end
  return {'', ''}
end
return {'', used}
`;
export async function revokeGrant(grantId: string, reason: string, client: Prisma.TransactionClient = prisma): Promise<void> {
  await client.mcpGrant.updateMany({ where: { id: grantId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: reason } });
  await client.mcpToken.deleteMany({ where: { grantId } });
  logMcpAuth(reason, { grantId });
}
async function mintPair(client: Prisma.TransactionClient, grant: McpGrant) {
  const access_token = mintToken("ACCESS"), refresh_token = mintToken("REFRESH");
  const now = Date.now();
  await client.mcpToken.createMany({ data: [
    { grantId: grant.id, kind: "ACCESS", tokenHash: hashToken(access_token), expiresAt: new Date(now + 3600_000) },
    { grantId: grant.id, kind: "REFRESH", tokenHash: hashToken(refresh_token), expiresAt: new Date(now + 30 * 86400_000) },
  ] });
  return { access_token, token_type: "Bearer" as const, expires_in: 3600, refresh_token, scope: grant.scopes.join(" ") };
}
export async function exchangeCode(params: URLSearchParams) {
  const raw = params.get("code") ?? "";
  if (!/^rmcp_ac_[A-Za-z0-9_-]{43}$/.test(raw)) throw new OAuthError("invalid_grant");
  const redis = sharedRedis(), hash = hashToken(raw);
  const [stored, grantId] = await redis.eval(CLAIM_CODE_LUA, 2, `mcp:code:${hash}`, `mcp:codeused:${hash}`, params.get("client_id") ?? "") as [string, string];
  if (!stored) {
    const grant = grantId ? await prisma.mcpGrant.findUnique({ where: { id: grantId } }) : null;
    if (grant && grant.clientId === params.get("client_id")) await revokeGrant(grant.id, "code_reuse");
    throw new OAuthError("invalid_grant");
  }
  const code: AuthorizationCode = JSON.parse(stored);
  if (params.get("client_id") !== code.clientId || !redirectUrisMatch(params.get("redirect_uri") ?? "", code.redirectUri) ||
      code.resource !== mcpResource() || (params.has("resource") && normalizeResource(params.get("resource")) !== code.resource) ||
      !verifyPkce(params.get("code_verifier") ?? "", code.codeChallenge)) throw new OAuthError("invalid_grant");
  if (!(await mcpAvailableFor(code.userId))) throw new OAuthError("temporarily_unavailable", 503);
  if (await principalRefusal(code.userId)) throw new OAuthError("invalid_grant");
  const result = await prisma.$transaction(async tx => {
    const grant = await tx.mcpGrant.create({ data: {
      userId: code.userId, clientId: code.clientId, clientKind: code.clientKind, redirectUri: code.redirectUri, scopes: code.scopes, resource: code.resource,
    } });
    return { grant, tokens: await mintPair(tx, grant) };
  });
  try {
    const previous = await redis.set(`mcp:codeused:${hash}`, result.grant.id, "EX", 600, "GET");
    if (!previous || JSON.parse(previous).state !== "pending") throw new OAuthError("invalid_grant");
  }
  catch (error) {
    // Never release a pair if reuse detection was not durably recorded.
    await revokeGrant(result.grant.id, "code_reuse");
    throw error;
  }
  logMcpAuth("token", { userId: code.userId, grantId: result.grant.id });
  return result;
}

async function principalValid(grant: McpGrant, user: User | null): Promise<boolean> {
  if (!user || grant.revokedAt || grant.resource !== mcpResource() || isTokenRevoked(grant.createdAt.getTime(), user.sessionsValidFrom)) return false;
  const session = await buildActorSession(user.id);
  if (!session) return false;
  const staff = await runAsMcpActor({ userId: user.id, session, grantId: grant.id, clientKind: grant.clientKind as McpClientKind, scopes: grant.scopes as McpScope[] }, () => isStaffOnly(user.id));
  if (staff) { await revokeGrant(grant.id, "role_change"); return false; }
  return true;
}
export async function verifyAccessToken(raw: string): Promise<{ grant: McpGrant; user: User } | null> {
  if (!mcpResource() || !/^rmcp_at_[A-Za-z0-9_-]{43}$/.test(raw)) return null;
  const token = await prisma.mcpToken.findUnique({ where: { tokenHash: hashToken(raw) }, include: { grant: { include: { user: true } } } });
  if (!token || token.kind !== "ACCESS" || token.expiresAt.getTime() <= Date.now()) return null;
  const { grant } = token;
  if (!(await principalValid(grant, grant.user))) return null;
  await prisma.mcpGrant.updateMany({ where: { id: grant.id, revokedAt: null, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: new Date(Date.now() - 300_000) } }] }, data: { lastUsedAt: new Date() } });
  return { grant, user: grant.user };
}
export async function rotateRefreshToken(params: URLSearchParams) {
  const raw = params.get("refresh_token") ?? "";
  if (!mcpResource() || !/^rmcp_rt_[A-Za-z0-9_-]{43}$/.test(raw)) throw new OAuthError("invalid_grant");
  const token = await prisma.mcpToken.findUnique({ where: { tokenHash: hashToken(raw) }, include: { grant: { include: { user: true } } } });
  if (!token || token.kind !== "REFRESH" || token.expiresAt.getTime() <= Date.now() || params.get("client_id") !== token.grant.clientId) throw new OAuthError("invalid_grant");
  if (params.has("resource") && normalizeResource(params.get("resource")) !== token.grant.resource) throw new OAuthError("invalid_target");
  if (!(await rateLimit(`rf:${token.grantId}`, 30))) throw new OAuthError("slow_down", 429);
  if (!(await principalValid(token.grant, token.grant.user))) throw new OAuthError("invalid_grant");
  const requestedScopes = params.has("scope") ? parseScopes(params.get("scope")) : undefined;
  if (requestedScopes === null || requestedScopes?.length === 0) throw new OAuthError("invalid_scope");
  if (requestedScopes && !requestedScopes.includes("ripple:read")) requestedScopes.unshift("ripple:read");
  const result = await prisma.$transaction(async tx => {
    // Lock the live grant row. Refresh scope narrowing and revocation serialize on
    // this row; a concurrent rotation cannot restore a scope that was removed.
    const live = await tx.mcpGrant.updateMany({ where: { id: token.grantId, revokedAt: null }, data: { revokedAt: null } });
    if (!live.count) return null;
    const grant = await tx.mcpGrant.findUnique({ where: { id: token.grantId }, include: { user: true } });
    if (!grant || !grant.user || grant.resource !== mcpResource() || isTokenRevoked(grant.createdAt.getTime(), grant.user.sessionsValidFrom)) return null;
    if (requestedScopes?.some(scope => !grant.scopes.includes(scope))) throw new OAuthError("invalid_scope");
    const now = new Date();
    const claimed = await tx.mcpToken.updateMany({ where: { id: token.id, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
    if (!claimed.count) {
      const current = await tx.mcpToken.findUnique({ where: { id: token.id } });
      if (!current || current.expiresAt <= now || !current.usedAt) return null;
      if (now.getTime() - current.usedAt.getTime() > 60_000) {
        await revokeGrant(grant.id, "refresh_reuse", tx);
        return null; // Commit revocation before reporting invalid_grant.
      }
    }
    if (requestedScopes) {
      await tx.mcpGrant.updateMany({ where: { id: grant.id, revokedAt: null }, data: { scopes: requestedScopes } });
      grant.scopes = requestedScopes;
    }
    await tx.mcpToken.deleteMany({ where: { grantId: grant.id, expiresAt: { lte: now } } });
    return mintPair(tx, grant);
  });
  if (!result) throw new OAuthError("invalid_grant");
  logMcpAuth("refresh", { grantId: token.grantId });
  return result;
}
export async function revokeToken(raw: string, clientId: string): Promise<void> {
  if (!/^rmcp_(?:at|rt)_[A-Za-z0-9_-]{43}$/.test(raw)) return;
  const token = await prisma.mcpToken.findUnique({ where: { tokenHash: hashToken(raw) }, include: { grant: true } });
  if (!token || token.grant.clientId !== clientId) return;
  if (token.kind === "REFRESH") await revokeGrant(token.grantId, "user");
  else await prisma.mcpToken.deleteMany({ where: { id: token.id } });
  logMcpAuth("revoke", { grantId: token.grantId });
}
