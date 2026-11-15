"use client";

/**
 * AI connections — the Settings card behind the sidebar's "Connect Claude"
 * bubble (spec §6.4). Mounted once by app/settings/page.tsx, outside every
 * facet gate, inside the `#ai` anchor.
 *
 * It shows the MCP server URL to paste, the Claude | ChatGPT | Grok setup steps, and
 * every live connection with a two-step Revoke. It reads the same cached
 * GET /api/user/mcp-connections as the bubble; a revoke clears that cache so
 * the bubble's label updates too.
 *
 * Not rendered when the connector is unavailable to this user or while
 * impersonating. A lapsed plan hides the setup but keeps Revoke on rows that
 * already exist.
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import { Card } from "@/components/shadcn/card";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Tabs } from "@/components/ui/Tabs";
import { useToast } from "@/lib/toast-context";
import { timeAgo } from "@/lib/relative-time";
import type { McpConnection, McpConnectionsResponse } from "@/lib/mcp/connections-types";
import {
  AI_CLIENT_LABEL,
  AiClientLogo,
  AiLogoPair,
  MCP_CONNECTIONS_URL,
  invalidateMcpConnections,
  useMcpConnections,
} from "@/components/layout/ai-connections-shared";

type SetupApp = "claude" | "chatgpt" | "grok";

/** The setup steps per app. Checked against the live UIs at rollout (R4). */
export const AI_SETUP_STEPS: Record<SetupApp, readonly string[]> = {
  claude: [
    "In Claude, open Settings → Connectors.",
    "Click Add custom connector and paste the URL above.",
    "Click Add, then Connect.",
    "Sign in to Ripple and click Allow.",
  ],
  chatgpt: [
    "In ChatGPT, open Settings → Apps & Connectors → Advanced and turn on Developer mode.",
    "Click Create and paste the URL above. Set authentication to OAuth.",
    "Click Connect, then Allow.",
  ],
  grok: [
    "Open grok.com/connectors and click New Connector.",
    "Choose Custom and paste the URL above.",
    "Sign in to Ripple and click Allow.",
  ],
};

const SETUP_TABS = [
  { id: "claude", label: "Claude" },
  { id: "chatgpt", label: "ChatGPT" },
  { id: "grok", label: "Grok" },
] as const;

const SECTION_LABEL = "mb-2 text-xs font-medium text-themed-muted";
/** The neutral notice box, the DiscordConnectionCard not-configured idiom. */
const NOTICE =
  "rounded-lg border border-themed bg-[var(--surface-secondary)] p-3.5 shadow-[inset_2px_0_0_var(--border-strong)]";

function connectedOn(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `Connected ${format(d, "MMM d")}`;
}

function CardShell({ children }: { children: React.ReactNode }) {
  return (
    <Card className="p-4" data-testid="ai-connections-card">
      {/* SettingsCardHeader's markup, with the logo pair in place of the 28px
          icon well: two overlapped 20px circles do not fit in that well. */}
      <div className="mb-4 flex items-start gap-2.5">
        <span className="inline-flex h-7 shrink-0 items-center">
          <AiLogoPair />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-body-sm font-medium text-themed">AI connections</h2>
          <p className="mt-0.5 text-xs text-themed-dim">
            Ask about your posts and schedule, reschedule or cancel them from Claude, ChatGPT or Grok.
          </p>
        </div>
      </div>
      {children}
    </Card>
  );
}

function ServerUrl({ url }: { url: string }) {
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Copied");
    } catch {
      toast.error("Couldn't copy. Select the URL and copy it.");
    }
  };
  return (
    <section data-testid="ai-server-url">
      <h3 className={SECTION_LABEL}>Server URL</h3>
      <div className="flex items-center gap-2">
        <input
          readOnly
          value={url}
          aria-label="Server URL"
          onFocus={(e) => e.currentTarget.select()}
          className="h-8 min-w-0 flex-1 rounded-md border border-themed bg-[var(--surface-secondary)] px-2.5 font-mono text-control text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        />
        <Button variant="secondary" size="sm" onClick={copy} allowDuringImpersonation>
          Copy
        </Button>
      </div>
      <p className="mt-1.5 text-xs text-themed-muted">Use this exact URL, with www.</p>
    </section>
  );
}

function SetupSteps() {
  const [app, setApp] = useState<SetupApp>("claude");
  return (
    <section data-testid="ai-setup">
      <h3 className={SECTION_LABEL}>Setup</h3>
      <Tabs
        variant="segmented"
        items={SETUP_TABS}
        value={app}
        onChange={setApp}
        label="Setup steps for"
        className="h-8"
      />
      <ol className="mt-3 space-y-2" data-testid={`ai-setup-steps-${app}`}>
        {AI_SETUP_STEPS[app].map((step, i) => (
          <li key={step} className="flex items-start gap-2.5">
            <span
              aria-hidden="true"
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-themed bg-[var(--surface-secondary)] text-micro font-medium text-themed-muted"
            >
              {i + 1}
            </span>
            <span className="pt-px text-body-sm text-themed">{step}</span>
          </li>
        ))}
      </ol>
      {app !== "grok" && (
        <p className="mt-3 text-xs text-themed-muted">
          Custom connectors may need a paid Claude or ChatGPT plan. Some ChatGPT plans are
          read-only. Claude and ChatGPT ask before every change; if you pick &apos;Always
          allow&apos; they stop asking.
        </p>
      )}
    </section>
  );
}

function ConnectionRow({
  connection,
  confirming,
  onStartRevoke,
  onCancelRevoke,
  onRevoked,
}: {
  connection: McpConnection;
  confirming: boolean;
  onStartRevoke: () => void;
  onCancelRevoke: () => void;
  onRevoked: () => void;
}) {
  const keepRef = useRef<HTMLButtonElement>(null);
  const [revoking, setRevoking] = useState(false);
  const [failed, setFailed] = useState(false);
  const label = AI_CLIENT_LABEL[connection.clientKind];
  const canWrite = connection.scopes.includes("ripple:write");
  const used = connection.lastUsedAt ? `Used ${timeAgo(connection.lastUsedAt)}` : "Not used yet";
  const meta = [connectedOn(connection.createdAt), used].filter(Boolean).join(" · ");

  useEffect(() => {
    if (confirming) keepRef.current?.focus();
    else setFailed(false);
  }, [confirming]);

  const revoke = async () => {
    setRevoking(true);
    setFailed(false);
    try {
      const res = await fetch(`${MCP_CONNECTIONS_URL}/${encodeURIComponent(connection.id)}`, {
        method: "DELETE",
      });
      // 404: already gone, which is what the user asked for.
      if (!res.ok && res.status !== 404) throw new Error(String(res.status));
      onRevoked();
    } catch {
      setFailed(true);
    } finally {
      setRevoking(false);
    }
  };

  return (
    <li data-testid="ai-connection-row" data-id={connection.id} className="px-3 py-2.5">
      <div className="flex min-h-9 items-start gap-3">
        <AiClientLogo kind={connection.clientKind} className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <p className="min-w-0 text-body-sm">
            <span className="font-medium text-themed">{label}</span>
            <span className="ml-1.5 whitespace-nowrap text-themed-muted">{connection.host}</span>
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge variant="glass" className="font-medium">
              {canWrite ? "Read & write" : "Read"}
            </Badge>
            <span className="text-xs text-themed-dim">{meta}</span>
          </div>
        </div>
        {!confirming && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onStartRevoke}
            className="shrink-0 text-[var(--color-danger)] hover:text-[var(--color-danger)]"
            aria-label={`Revoke ${label}`}
          >
            Revoke
          </Button>
        )}
      </div>
      {confirming && (
        <div
          data-testid="ai-revoke-confirm"
          className="mt-2.5 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] p-3"
        >
          <p className="text-sm text-themed">{label} stops working until you connect again.</p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <Button variant="danger" size="sm" onClick={revoke} isLoading={revoking}>
              Revoke
            </Button>
            <Button
              ref={keepRef}
              variant="ghost"
              size="sm"
              onClick={onCancelRevoke}
              disabled={revoking}
            >
              Keep
            </Button>
          </div>
          {failed && (
            <p role="alert" className="mt-2 text-sm text-[var(--color-danger)]">
              Couldn&apos;t revoke. Try again.
            </p>
          )}
        </div>
      )}
    </li>
  );
}

function Connections({ data }: { data: McpConnectionsResponse }) {
  const toast = useToast();
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const rows = (data.connections ?? []).filter((c) => !removed.has(c.id));

  return (
    <section data-testid="ai-connections-list">
      <h3 className={SECTION_LABEL}>Connected</h3>
      {rows.length === 0 ? (
        <p data-testid="ai-connections-empty" className="text-sm text-themed-muted">
          No AI apps connected yet.
        </p>
      ) : (
        <ul className="divide-y divide-[var(--hairline)] rounded-lg border border-themed">
          {rows.map((c) => (
            <ConnectionRow
              key={c.id}
              connection={c}
              confirming={confirmingId === c.id}
              onStartRevoke={() => setConfirmingId(c.id)}
              onCancelRevoke={() => setConfirmingId(null)}
              onRevoked={() => {
                setRemoved((prev) => new Set(prev).add(c.id));
                setConfirmingId(null);
                toast.success("Disconnected.");
                invalidateMcpConnections();
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

export function AiConnectionsCard() {
  const state = useMcpConnections();

  // Nothing while loading: the connector is off for most users, so a
  // skeleton would flash on every Settings visit and then vanish when
  // `available:false` arrives.
  if (state.status === "loading") return null;

  if (state.status === "error") {
    return (
      <CardShell>
        <div data-testid="ai-connections-error" className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-themed-muted">Couldn&apos;t load AI connections.</p>
          <Button variant="secondary" size="sm" onClick={invalidateMcpConnections} allowDuringImpersonation>
            Retry
          </Button>
        </div>
      </CardShell>
    );
  }

  const { data } = state;
  if (data.available !== true || data.impersonating === true) return null;

  if (data.reason === "brand_only" || data.reason === "staff") {
    return (
      <CardShell>
        <div className="space-y-4">
          <p data-testid="ai-connections-blocked" className={`${NOTICE} text-sm text-themed`}>
            {data.reason === "brand_only"
              ? "Not available for brand accounts yet."
              : "Editor and VA seats can't connect AI apps."}
          </p>
          {(data.connections ?? []).length > 0 && <Connections data={data} />}
        </div>
      </CardShell>
    );
  }

  if (!data.eligible) {
    return (
      <CardShell>
        <div className="space-y-4">
          <div data-testid="ai-connections-needs-plan" className={`${NOTICE} flex flex-wrap items-center justify-between gap-3`}>
            <p className="text-sm text-themed">AI connections need an active plan.</p>
            <Link
              href="/pricing/decide"
              className="inline-flex h-8 items-center rounded-md border border-themed px-3 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            >
              See plans
            </Link>
          </div>
          {(data.connections ?? []).length > 0 && <Connections data={data} />}
        </div>
      </CardShell>
    );
  }

  return (
    <CardShell>
      <div className="space-y-4">
        {/* Phone: URL, setup, connected (spec order). Desktop: URL over the
            connected list on the left, setup on the right, so neither column
            is left half empty. */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:grid-rows-[auto_1fr] lg:gap-x-6">
          {data.serverUrl ? <ServerUrl url={data.serverUrl} /> : null}
          <div className="lg:col-start-2 lg:row-span-2 lg:row-start-1">
            <SetupSteps />
          </div>
          <div className="lg:col-start-1">
            <Connections data={data} />
          </div>
        </div>
      </div>
    </CardShell>
  );
}
