import { notFound } from "next/navigation";
import { EditorQueueStates } from "@/e2e/visual/harness-components/EditorQueueStates";

/**
 * Visual-verification harness — the EDITOR QUEUE
 * (`components/editor/EditorQueueView.tsx`, the /editor/queue surface).
 *
 * `?case=populated|empty|error`
 *
 * The view owns its own transport, so EVERY case renders the REAL component
 * over a stubbed `window.fetch` — the capture is evidence that the shipped
 * component is wired, not that a fixture renders.
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this tree only exists under
 * `next dev`. That is the whole security story — no auth check is needed
 * because there is no reachable production URL, and the stub means no request
 * from here can ever touch the (production) database.
 */
const CASES = ["populated", "empty", "error"] as const;

export default async function EditorQueueHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const raw = (await searchParams).case;
  const kase = (CASES as readonly string[]).includes(raw ?? "")
    ? (raw as string)
    : "populated";

  return <EditorQueueStates kase={kase} />;
}
