import { notFound } from "next/navigation";
import { ChartCardActions } from "@/e2e/visual/harness-components/ChartCardActions";

/**
 * Visual-verification harness: every ChartCard header with an action slot.
 * Only renders under `next dev`; stubbed data only.
 */
export default function ChartCardActionsHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <ChartCardActions />;
}
