"use client";

/**
 * ConsentCard — the OAuth consent screen for the Ripple MCP connector
 * (docs/plans/mcp-connector-spec.md §6.3, SR-12, SR-13, SR-15).
 *
 * The page (`app/connect/ai/page.tsx`) validates the auth request and the
 * session server-side and passes the facts in; this component never decides
 * eligibility. Ripple branding only: no Claude or OpenAI logos here (SR-12).
 *
 * Allow / Cancel POST JSON `{rid, approve, write}` to the decision route and
 * navigate with `location.assign` to the `redirectTo` it returns (SR-15: the
 * CSP `form-action 'self'` stays as it is, so no form post leaves the site).
 */
import { useState } from "react";
import { signOut } from "next-auth/react";
import { Check } from "lucide-react";

import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Toggle } from "@/components/ui/Toggle";

export type ConsentClientKind = "claude" | "chatgpt" | "grok" | "cursor" | "claude-code" | "local";

export type ConsentRefusal =
  | null
  | "expired"
  | "mode_off"
  | "plan"
  | "brand_only"
  | "staff"
  | "impersonating";

/** The validated auth-request facts the consent page passes in. */
export interface ConsentCardProps {
  clientKind: ConsentClientKind;
  /** The validated callback hostname, or localhost for a loopback callback. */
  host: string;
  /** Requested Ripple scopes. "write" offers the toggle. */
  scopes: string[];
  userName: string;
  userEmail: string;
  isCommunityLeader: boolean;
  /** The opaque auth-request id from `/connect/ai?req=`. */
  rid: string;
  refusal: ConsentRefusal;
}

export const DECISION_URL = "/api/mcp-oauth/decision";

export function consentHeading(kind: ConsentClientKind): string {
  if (kind === "claude") return "Claude wants to use your Ripple account";
  if (kind === "chatgpt") return "ChatGPT wants to use your Ripple account";
  if (kind === "grok") return "Grok wants to use your Ripple account";
  if (kind === "cursor") return "Cursor wants to use your Ripple account";
  // A loopback redirect never names a vendor: any local program can present a
  // public client_id.
  return "A program on this computer wants to use your Ripple account";
}

const REFUSAL_TEXT: Record<Exclude<ConsentRefusal, null>, string> = {
  expired: "This link expired. Start again from your AI app.",
  mode_off: "AI connections are not available right now.",
  plan: "AI connections need an active plan.",
  brand_only: "Not available for brand accounts yet.",
  staff: "Editor and VA seats can't connect AI apps.",
  impersonating: "End Log in as / View as first, then start again.",
};

function RippleMark() {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo-black.webp" alt="RippleUGC" width={1353} height={341} className="h-8 w-auto dark:hidden" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo-white.webp" alt="RippleUGC" width={1353} height={341} className="hidden h-8 w-auto dark:block" />
    </>
  );
}

export function ConsentCard({
  clientKind,
  host,
  scopes,
  userName,
  userEmail,
  isCommunityLeader,
  rid,
  refusal,
}: ConsentCardProps) {
  const writeRequested = scopes.includes("write");
  const [write, setWrite] = useState(writeRequested);
  const [pending, setPending] = useState<null | "allow" | "cancel">(null);
  const [redirecting, setRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const returnTo = `/connect/ai?req=${encodeURIComponent(rid)}`;

  async function decide(approve: boolean) {
    setPending(approve ? "allow" : "cancel");
    setError(null);
    try {
      const res = await fetch(DECISION_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rid, approve, write: approve && writeRequested && write }),
      });
      const data = (await res.json().catch(() => null)) as { redirectTo?: unknown } | null;
      if (!res.ok || typeof data?.redirectTo !== "string") throw new Error("decision failed");
      setRedirecting(approve);
      window.location.assign(data.redirectTo);
    } catch {
      setPending(null);
      setError("Couldn't finish. Start again from your AI app.");
    }
  }

  const accountLine = (
    <div className="text-sm text-themed-muted">
      <p className="break-words">
        Signed in as {userName} · {userEmail}
      </p>
      <button
        type="button"
        onClick={() => signOut({ callbackUrl: returnTo })}
        className="mt-1 rounded-sm font-medium text-[var(--link)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
      >
        Not you? Switch account
      </button>
    </div>
  );

  return (
    <Card className="w-full max-w-[420px] bg-[var(--surface-secondary)] p-6" data-testid="consent-card">
      <RippleMark />

      {refusal ? (
        <div className="mt-6 space-y-4" data-testid="consent-refusal" data-refusal={refusal}>
          <h1 className="text-[20px] font-medium leading-[1.3] tracking-[-0.014em] text-themed">
            {REFUSAL_TEXT[refusal]}
          </h1>
          {refusal === "plan" && (
            <a
              href="/pricing/decide"
              className="glass-button-primary inline-flex h-9 items-center justify-center rounded-control px-4 text-sm font-semibold"
            >
              See plans
            </a>
          )}
          {refusal !== "expired" && accountLine}
        </div>
      ) : (
        <>
          <h1 className="mt-6 text-[20px] font-medium leading-[1.3] tracking-[-0.014em] text-themed">
            {consentHeading(clientKind)}
          </h1>
          <span
            className="mt-2 inline-block rounded-md border border-[var(--hairline)] bg-[var(--surface)] px-2 py-0.5 font-mono text-xs text-themed-muted"
            data-testid="consent-host"
          >
            {host}
          </span>

          <div className="mt-4">{accountLine}</div>

          <div className="mt-5 space-y-3 border-t border-[var(--hairline)] pt-5">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--surface-hover)] text-themed">
                <Check size={13} aria-hidden />
              </span>
              <div className="text-sm font-medium text-themed">
                <p>See your posts, schedule, accounts, deals, views and earnings.</p>
                {isCommunityLeader && (
                  <p className="mt-1 font-normal text-themed-muted">
                    …and your students&apos; posts and views, without money or emails.
                  </p>
                )}
              </div>
            </div>
            {writeRequested && (
              <Toggle
                checked={write}
                onChange={setWrite}
                label={clientKind === "grok" || clientKind === "cursor"
                  ? "Schedule, reschedule, edit and cancel posts."
                  : "Schedule, reschedule, edit and cancel posts. Claude or ChatGPT asks you before each change."}
                testId="consent-write-toggle"
                id="consent-write-toggle"
                className="mx-0 px-0"
              />
            )}
          </div>

          <p className="mt-5 text-sm text-themed-muted">
            Approve only if you just started connecting from your AI app.
          </p>

          <div className="mt-5 flex flex-col gap-2">
            <Button
              className="w-full"
              size="lg"
              onClick={() => decide(true)}
              isLoading={pending === "allow"}
              disabled={pending !== null || redirecting}
            >
              Allow
            </Button>
            <Button
              variant="secondary"
              className="w-full"
              size="lg"
              onClick={() => decide(false)}
              isLoading={pending === "cancel"}
              disabled={pending !== null || redirecting}
            >
              Cancel
            </Button>
          </div>

          {redirecting && (
            <p role="status" className="mt-3 text-sm text-themed-muted">
              Connecting… you can close this tab if it does not move.
            </p>
          )}
          {error && (
            <p role="alert" className="mt-3 text-sm text-[var(--color-danger)]">
              {error}
            </p>
          )}

          <p className="mt-5 text-xs text-themed-muted">
            You can revoke this anytime in Settings → AI connections.
          </p>
        </>
      )}
    </Card>
  );
}
