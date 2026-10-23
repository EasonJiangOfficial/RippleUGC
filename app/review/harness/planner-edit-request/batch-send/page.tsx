import { notFound } from "next/navigation";
import {
  BatchSendCostHarness,
  type BatchSendCostCase,
} from "./BatchSendCostHarness";

/**
 * Visual-verification harness — "Several" send to Ripple editors / an assigned
 * editor, in the money states that matter after editing became part of Pro and
 * Max. `?case=pool-in-limit|pool-over-limit|pool-no-credits|assigned`.
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this tree only exists under `next dev`.
 */
const CASES: BatchSendCostCase[] = [
  "pool-in-limit",
  "pool-over-limit",
  "pool-no-credits",
  "assigned",
];

export default async function BatchSendCostHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const raw = (await searchParams).case;
  const kase = CASES.includes(raw as BatchSendCostCase)
    ? (raw as BatchSendCostCase)
    : "pool-in-limit";
  return <BatchSendCostHarness kase={kase} />;
}
