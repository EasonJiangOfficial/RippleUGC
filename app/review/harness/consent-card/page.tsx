import { notFound } from "next/navigation";

import { ConsentCardStates } from "./ConsentCardStates";
import { HARNESS_STATES, type HarnessState } from "./states";

/**
 * Visual-verification harness for the AI connector consent card
 * (docs/plans/mcp-connector-spec.md §6.3) and its admin mode select (§6.5).
 * `?state=` picks the fixture:
 *
 *   read-write     Claude on claude.ai, read + write, the toggle on
 *   write-off      the same, with the write toggle switched off
 *   leader         a community leader: the extra "students" read line
 *   chatgpt        ChatGPT on chatgpt.com
 *   loopback       Claude Code (loopback): "A program on this computer…"
 *   local          a ChatGPT-family loopback client: the same neutral heading
 *   read-only      read scope only: no write toggle
 *   expired        refusal: expired or unknown link
 *   mode-off       refusal: the connector is off
 *   plan           refusal: needs a plan, with See plans
 *   brand-only     refusal: brand account
 *   staff          refusal: editor / VA seat (middleware sends a real editor
 *                  to /editor first, so this state is proved only here)
 *   impersonating  refusal: Log in as / View as is live
 *   admin          the admin Settings tab, scrolled to the AI connector select
 *
 * Gated out of production. Fixture only. The decision POST is not wired here.
 */
export default async function ConsentCardHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const sp = await searchParams;
  const state = (HARNESS_STATES as readonly string[]).includes(sp.state ?? "")
    ? (sp.state as HarnessState)
    : "read-write";
  return <ConsentCardStates key={state} state={state} />;
}
