import { notFound } from "next/navigation";
import {
  OrgResourcesLibraryHarness,
  type LibraryCase,
} from "@/e2e/visual/harness-components/OrgResourcesLibraryHarness";

/**
 * Visual-verification harness — the leader Resources library
 * (`components/org/OrgResourcesPage.tsx`, #1165) rendered against stubbed
 * fixtures. `?case=populated|empty|error`, `?readonly=1` for the staff
 * (editor) read-only view, `?theme=dark`; folder navigation is served by the
 * stub so clicking a folder row exercises the real transition.
 *
 * Gated out of production builds — see the popular-creator-panel harness page
 * for the full rationale (`next build`/`next start`/Vercel always set
 * NODE_ENV=production, so this tree only exists under `next dev`).
 */
export default async function OrgResourcesLibraryHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string; readonly?: string; theme?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const params = await searchParams;
  const raw = params.case;
  const kase: LibraryCase =
    raw === "empty" || raw === "error" ? raw : "populated";

  return (
    <OrgResourcesLibraryHarness
      kase={kase}
      readOnly={params.readonly === "1"}
      dark={params.theme === "dark"}
    />
  );
}
