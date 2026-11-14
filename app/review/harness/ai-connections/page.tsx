import { notFound } from "next/navigation";

import { AiConnectionsStates } from "./AiConnectionsStates";
import { HARNESS_STATES, type HarnessState } from "./states";

/**
 * Visual-verification harness for the AI connections UI (spec §6): the REAL
 * sidebar bubble (ConnectAiCard inside the real app chrome) and the REAL
 * Settings card (AiConnectionsCard) over a stubbed
 * GET/DELETE /api/user/mcp-connections. `?state=`:
 *
 *   bubble            sidebar, not connected: "Connect Claude / or ChatGPT"
 *   bubble-connected  sidebar, Claude + ChatGPT: "2 AI apps connected"
 *   bubble-claude     sidebar, Claude Code only: "Claude connected"
 *   bubble-drawer     the mobile drawer open, not connected (view at 375px)
 *   card-loading      the 3-row skeleton (the GET never answers)
 *   card-empty        server URL, setup, "No AI apps connected yet."
 *   card-connected    two rows: Claude (Read & write), ChatGPT (Read)
 *   card-confirm      the Claude row's Revoke confirm open, focus on Keep
 *   card-revoke-error the confirm after a failed DELETE
 *   card-ineligible   lapsed plan: "See plans", one row still revocable
 *   card-brand        brand-only: "Not available for brand accounts yet."
 *   card-error        the GET failed: "Couldn't load AI connections." + Retry
 *
 * Gated out of production. Fixture only. No query, no network.
 */
export default async function AiConnectionsHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const sp = await searchParams;
  const state = (HARNESS_STATES as readonly string[]).includes(sp.state ?? "")
    ? (sp.state as HarnessState)
    : "bubble";
  return <AiConnectionsStates key={state} state={state} />;
}
