/**
 * The GET /api/user/mcp-connections contract (spec §6.4). TYPES ONLY: the
 * route (unit U7) and the UI (unit UI-A: the sidebar bubble and the Settings
 * card) both import it, so neither side can drift from the other.
 *
 * DELETE /api/user/mcp-connections/[id] revokes one connection.
 */

/** Which app holds the grant. `claude-code` counts as Claude in the bubble. */
export type McpClientKind = "claude" | "chatgpt" | "grok" | "cursor" | "claude-code" | "local";

/** Why an available connector is not usable by this user right now. */
export type McpIneligibleReason = "plan" | "brand_only" | "staff";

export interface McpConnection {
  id: string;
  clientKind: McpClientKind;
  /** e.g. `claude.ai`, `chatgpt.com`, `localhost`. */
  host: string;
  /** e.g. `["ripple:read", "ripple:write"]`. */
  scopes: string[];
  /** ISO 8601. */
  createdAt: string;
  /** ISO 8601, or null when the grant was never used. */
  lastUsedAt: string | null;
}

export interface McpConnectionsResponse {
  /** `MCP_ISSUER` is set and the admin mode admits this user. */
  available: boolean;
  /** Has a lens now (creator identity or community leader) and, creator-only, plan eligibility. */
  eligible: boolean;
  reason: McpIneligibleReason | null;
  /** Any act-as, View-as, preview-role or student view. */
  impersonating: boolean;
  /** The MCP resource URL to paste into Claude or ChatGPT. */
  serverUrl: string | null;
  /** Live grants only: not revoked, with an unexpired refresh token. */
  connections: McpConnection[];
}
