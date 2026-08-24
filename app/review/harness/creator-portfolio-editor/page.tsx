import { notFound } from "next/navigation";
import { CreatorPortfolioEditorHarness } from "@/e2e/visual/harness-components/CreatorPortfolioEditorHarness";

/**
 * Visual-verification harness — the dashboard Portfolio settings editor.
 * See `e2e/visual/README.md`. Gated out of production builds.
 */
export default function CreatorPortfolioEditorHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <CreatorPortfolioEditorHarness />;
}
