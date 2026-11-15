"use client";

/**
 * Connect Claude or ChatGPT — the sidebar bubble (spec §6.2), mounted directly
 * above JoinDiscordCard and in the same footer-card shell, without the
 * coloured inset edge. The whole card links to the Settings card
 * (`/settings#ai`), where the setup lives.
 *
 * The server decides who sees it: hidden unless GET /api/user/mcp-connections
 * says `available`, and hidden while impersonating or for a brand-only or
 * staff account. The client never computes a lens. A lapsed plan still shows
 * the bubble; the Settings card explains the plan.
 *
 * Dismissed with the X, on this device only (`ripple:connectAiDismissed`).
 */
import Link from "next/link";
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import type { McpConnection } from "@/lib/mcp/connections-types";
import { AiLogoPair, aiAppOf, useMcpConnections } from "@/components/layout/ai-connections-shared";

const DISMISS_KEY = "ripple:connectAiDismissed";

/** "Claude connected", "ChatGPT connected", "Grok connected", "2 AI apps connected", or null. */
export function connectedLabel(connections: readonly McpConnection[]): string | null {
  const apps = new Set(connections.map((c) => aiAppOf(c.clientKind)));
  if (apps.size === 0) return null;
  if (apps.size > 1) return `${apps.size} AI apps connected`;
  const [only] = apps;
  if (only === "claude") return "Claude connected";
  if (only === "chatgpt") return "ChatGPT connected";
  if (only === "grok") return "Grok connected";
  return "AI app connected";
}

export function ConnectAiCard() {
  const state = useMcpConnections();
  // null until the mount effect reads storage, so SSR and first paint agree.
  const [dismissed, setDismissed] = useState<boolean | null>(null);

  useEffect(() => {
    let stored = false;
    try {
      stored = window.localStorage.getItem(DISMISS_KEY) !== null;
    } catch {
      stored = false; // storage unavailable: show the card
    }
    setDismissed(stored);
  }, []);

  if (dismissed !== false || state.status !== "ready") return null;
  const data = state.data;
  if (
    data.available !== true ||
    data.impersonating === true ||
    data.reason === "brand_only" ||
    data.reason === "staff"
  ) {
    return null;
  }

  const connected = connectedLabel(data.connections ?? []);

  const dismiss = (e: React.MouseEvent<HTMLButtonElement>) => {
    // The X sits inside the link: do not navigate.
    e.preventDefault();
    e.stopPropagation();
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // storage unavailable: hidden for this page view only
    }
  };

  return (
    <div className="mx-3 mb-2" data-testid="connect-ai-card">
      <Link
        href="/settings#ai"
        aria-label="Connect Claude or ChatGPT"
        className="group relative flex h-12 items-center overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        <div className="flex min-w-0 items-center gap-2.5 pr-5">
          <AiLogoPair />
          {connected ? (
            // Two lines like the not-connected state: the full label does not
            // fit one line of the 240px sidebar ("2 AI apps conne…").
            <span className="flex min-w-0 flex-col leading-tight" title={connected}>
              <span className="truncate text-control font-medium text-themed">
                {connected.replace(/ connected$/, "")}
              </span>
              <span className="flex items-center gap-1 text-micro text-themed-muted">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-success)]"
                />
                connected
              </span>
            </span>
          ) : (
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="truncate text-control font-medium text-themed">Connect Claude</span>
              <span className="truncate text-micro text-themed-muted">or ChatGPT</span>
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Hide"
          className="absolute right-1 top-1 z-20 flex h-6 w-6 items-center justify-center rounded-md text-themed-dim transition-colors duration-state ease-state hover:text-themed focus:outline-none focus:ring-2 focus:ring-[var(--ring)] focus-visible:ring-2"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </Link>
    </div>
  );
}
