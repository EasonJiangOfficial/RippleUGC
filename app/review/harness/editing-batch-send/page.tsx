import { notFound } from "next/navigation";
import {
  EditingBatchSendHarness,
  type HarnessRun,
  type HarnessView,
} from "@/e2e/visual/harness-components/EditingBatchSendHarness";

/**
 * Visual-verification harness — the editing page's single-vs-batch send.
 * See `e2e/visual/README.md` for how this is captured and why it exists.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It ships stubbed transport only — never a live query, never an
 * upload.
 */
export default async function EditingBatchSendHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; run?: string; editors?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const { view, run, editors } = await searchParams;
  const viewName: HarnessView =
    view === "batch" || view === "entry" ? view : "page";
  const runName: HarnessRun =
    run === "slow" || run === "partial" ? run : "ok";

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <EditingBatchSendHarness
        view={viewName}
        run={runName}
        editors={editors === "2" ? 2 : 1}
      />
    </div>
  );
}
