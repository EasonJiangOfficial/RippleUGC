"use client";

/**
 * Client half of the ai-connections harness (see page.tsx). The bubble states
 * render the real app chrome (AppChromeShell); the card states render the real
 * Settings card. `/api/user/mcp-connections` is answered from fixtures by a
 * fetch wrapper installed during render, before any effect fetches.
 */
import { useEffect, useState } from "react";
import { AppChromeShell } from "@/e2e/visual/harness-components/AppChromeShell";
import { AiConnectionsCard } from "@/components/settings/AiConnectionsCard";
import { invalidateMcpConnections } from "@/components/layout/ai-connections-shared";
import { ToastProvider } from "@/lib/toast-context";
import { ToastWrapper } from "@/components/ui/ToastWrapper";
import type { McpConnection, McpConnectionsResponse } from "@/lib/mcp/connections-types";

import type { HarnessState } from "./states";

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

const CLAUDE: McpConnection = {
  id: "grant-claude",
  clientKind: "claude",
  host: "claude.ai",
  scopes: ["ripple:read", "ripple:write"],
  createdAt: "2026-11-13T15:00:00.000Z",
  lastUsedAt: minutesAgo(2),
};
const CHATGPT: McpConnection = {
  id: "grant-chatgpt",
  clientKind: "chatgpt",
  host: "chatgpt.com",
  scopes: ["ripple:read"],
  createdAt: "2026-11-02T09:00:00.000Z",
  lastUsedAt: minutesAgo(60 * 26),
};
const CLAUDE_CODE: McpConnection = {
  id: "grant-cc",
  clientKind: "claude-code",
  host: "localhost",
  scopes: ["ripple:read", "ripple:write"],
  createdAt: "2026-11-12T09:00:00.000Z",
  lastUsedAt: null,
};

function payload(over: Partial<McpConnectionsResponse>): McpConnectionsResponse {
  return {
    available: true,
    eligible: true,
    reason: null,
    impersonating: false,
    serverUrl: "https://www.rippleugc.com/api/mcp",
    connections: [],
    ...over,
  };
}

/** What GET answers per state; null = never answers; "error" = 500. */
function fixture(state: HarnessState): McpConnectionsResponse | null | "error" {
  switch (state) {
    case "card-loading":
      return null;
    case "card-error":
      return "error";
    case "bubble-connected":
    case "card-connected":
    case "card-confirm":
    case "card-revoke-error":
      return payload({ connections: [CLAUDE, CHATGPT] });
    case "bubble-claude":
      return payload({ connections: [CLAUDE_CODE] });
    case "card-ineligible":
      return payload({ eligible: false, reason: "plan", connections: [CLAUDE] });
    case "card-brand":
      return payload({ eligible: false, reason: "brand_only" });
    default:
      return payload({});
  }
}

const json = (body: unknown, status = 200) =>
  ({ ok: status < 300, status, json: async () => body }) as unknown as Response;

/** Wraps whatever window.fetch is now (AppChromeShell's stub, or the real one). */
function installMcpStub(state: HarnessState) {
  const inner = window.fetch;
  const answer = fixture(state);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    if (url.includes("/api/user/mcp-connections")) {
      if (init?.method === "DELETE") return json({}, state === "card-revoke-error" ? 500 : 204);
      if (answer === null) return new Promise<Response>(() => {});
      if (answer === "error") return json({}, 500);
      return json(answer);
    }
    return inner(input as RequestInfo, init);
  }) as typeof fetch;
  invalidateMcpConnections();
}

/** Rendered AFTER AppChromeShell, so it wraps that shell's fetch stub. */
function McpStub({ state }: { state: HarnessState }) {
  useState(() => {
    if (typeof window !== "undefined") installMcpStub(state);
    return null;
  });
  return null;
}

/** Drives the card into its confirm / revoke-error state by clicking it. */
function useDrive(state: HarnessState) {
  useEffect(() => {
    if (state !== "card-confirm" && state !== "card-revoke-error") return;
    let step = 0;
    const id = window.setInterval(() => {
      if (step === 0) {
        const revoke = document.querySelector<HTMLButtonElement>('button[aria-label="Revoke Claude"]');
        if (revoke) {
          revoke.click();
          step = state === "card-confirm" ? 2 : 1;
        }
      } else if (step === 1) {
        const confirm = document.querySelector<HTMLButtonElement>('[data-testid="ai-revoke-confirm"] button');
        if (confirm) {
          confirm.click();
          step = 2;
        }
      } else {
        window.clearInterval(id);
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [state]);
}

export function AiConnectionsStates({ state }: { state: HarnessState }) {
  useDrive(state);

  if (state.startsWith("bubble")) {
    return (
      <>
        <AppChromeShell
          kase={{ banners: "none", drawerOpen: state === "bubble-drawer", plan: "pro", rail: false }}
        />
        <McpStub state={state} />
      </>
    );
  }

  return (
    <ToastProvider>
      <McpStub state={state} />
      <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-10">
        <div className="mx-auto w-full max-w-6xl space-y-5">
          <h1 className="text-heading-3 text-themed">Settings</h1>
          <AiConnectionsCard />
        </div>
      </div>
      <ToastWrapper />
    </ToastProvider>
  );
}
