import { notFound } from "next/navigation";
import {
  CreatorRoadmapMaterialStates,
  type MaterialCase,
} from "@/e2e/visual/harness-components/CreatorRoadmapMaterialStates";

/**
 * Visual-verification harness — ADMIN → Creator Roadmap, a step's MATERIAL
 * block (`app/admin/components/AdminCreatorRoadmapTab.tsx`).
 *
 * `?case=empty|uploading|full`
 *
 * The tab owns its own transport, so every case renders the REAL component over
 * a stubbed `window.fetch` — the capture is evidence that the shipped screen is
 * wired, not that a fixture renders.
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this tree only exists under
 * `next dev`. That is the whole security story — there is no reachable
 * production URL, and the stub means no request from here can touch a database.
 */
const CASES = ["empty", "uploading", "full"] as const;

export default async function CreatorRoadmapMaterialHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const raw = (await searchParams).case;
  const kase: MaterialCase = (CASES as readonly string[]).includes(raw ?? "")
    ? (raw as MaterialCase)
    : "empty";

  return <CreatorRoadmapMaterialStates kase={kase} />;
}
