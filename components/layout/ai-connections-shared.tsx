"use client";

/**
 * Shared by the sidebar bubble (ConnectAiCard) and the Settings card
 * (AiConnectionsCard): the AI logos and ONE GET /api/user/mcp-connections per
 * full page load (spec §6.2). The promise is cached at module level, so the
 * bubble and the card share it. A revoke (or a Retry) calls
 * `invalidateMcpConnections()`, which drops the cache and makes every mounted
 * reader fetch again.
 */
import { useEffect, useState } from "react";
import { ClaudeIcon, OpenAIIcon } from "@/components/ui/PlatformIcon";
import type { McpClientKind, McpConnectionsResponse } from "@/lib/mcp/connections-types";
import { cn } from "@/lib/utils";

export const MCP_CONNECTIONS_URL = "/api/user/mcp-connections";

let pending: Promise<McpConnectionsResponse> | null = null;
const readers = new Set<() => void>();

function loadMcpConnections(): Promise<McpConnectionsResponse> {
  if (!pending) {
    const p = fetch(MCP_CONNECTIONS_URL, { cache: "no-store" }).then(async (res) => {
      if (!res.ok) throw new Error(`mcp-connections ${res.status}`);
      return (await res.json()) as McpConnectionsResponse;
    });
    // A failed load must not stick: the next reader (or Retry) fetches again.
    p.catch(() => {
      if (pending === p) pending = null;
    });
    pending = p;
  }
  return pending;
}

/** Drop the cached GET and make every mounted reader fetch again. */
export function invalidateMcpConnections(): void {
  pending = null;
  readers.forEach((reload) => reload());
}

export type McpConnectionsState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; data: McpConnectionsResponse };

export function useMcpConnections(): McpConnectionsState {
  const [state, setState] = useState<McpConnectionsState>({ status: "loading" });
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const reload = () => setGeneration((g) => g + 1);
    readers.add(reload);
    return () => {
      readers.delete(reload);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    // A Retry from the error state shows the skeleton again; a refetch after
    // a revoke keeps the current rows on screen until the new data lands.
    setState((s) => (s.status === "error" ? { status: "loading" } : s));
    loadMcpConnections().then(
      (data) => {
        if (!cancelled) setState({ status: "ready", data });
      },
      () => {
        if (!cancelled) setState({ status: "error" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [generation]);

  return state;
}

/** The app a connection belongs to. `claude-code` counts as Claude. */
export function aiAppOf(kind: McpClientKind): Exclude<McpClientKind, "claude-code"> {
  if (kind === "claude" || kind === "claude-code") return "claude";
  return kind;
}

export const AI_CLIENT_LABEL: Record<McpClientKind, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  grok: "Grok",
  cursor: "Cursor",
  "claude-code": "Claude Code",
  local: "Local program",
};

const CIRCLE =
  "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[var(--hairline)] bg-[var(--surface)]";

/** One 20px logo circle with a 14px glyph. */
export function AiClientLogo({ kind, className }: { kind: McpClientKind; className?: string }) {
  const app = aiAppOf(kind);
  return (
    <span aria-hidden="true" className={cn(CIRCLE, className)}>
      {app === "chatgpt" ? (
        <OpenAIIcon className="h-3.5 w-3.5 text-themed" />
      ) : app === "claude" ? (
        // Claude's fixed brand colour, like Discord's #5865F2.
        <ClaudeIcon className="h-3.5 w-3.5 text-[#D97757]" />
      ) : (
        // Use the same neutral mark for clients without a bundled logo.
        <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-muted)]" />
      )}
    </span>
  );
}

/** Claude and ChatGPT, overlapped. */
export function AiLogoPair({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn("inline-flex shrink-0 items-center", className)}>
      <AiClientLogo kind="claude" />
      <AiClientLogo kind="chatgpt" className="-ml-1.5 ring-2 ring-[var(--surface-secondary)]" />
    </span>
  );
}
