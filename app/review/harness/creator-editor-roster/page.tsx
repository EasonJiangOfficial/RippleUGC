import { notFound } from "next/navigation";
import { CreatorEditorRosterStates } from "@/e2e/visual/harness-components/CreatorEditorRosterStates";

/**
 * Visual-verification harness — the creator editor roster card
 * (`components/editor/CreatorEditorRoster.tsx`, mounted on /settings).
 *
 * The card owns its own transport, so this page renders the REAL component
 * over a stubbed `window.fetch`.
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this tree only exists under
 * `next dev`.
 */
export default function CreatorEditorRosterHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return <CreatorEditorRosterStates />;
}
