import { notFound } from "next/navigation";
import {
  EditRequestBoardHarness,
  type EditRequestCase,
} from "@/e2e/visual/harness-components/EditRequestBoardHarness";

/**
 * Visual-verification harness — the creator edit-request page
 * (`components/editing/EditRequestBoard.tsx`, owner spec Q12.5) rendered
 * against fixtures.
 *
 * `?case=empty|no-reference|assembling|insufficient-credits|lite|statuses`
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this tree only exists under
 * `next dev`. That is the whole security story — no auth check is needed
 * because there is no reachable production URL.
 */
const CASES: EditRequestCase[] = [
  "empty",
  "assembling",
  "no-reference",
  "insufficient-credits",
  "lite",
  "statuses",
];

export default async function EditRequestHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const raw = (await searchParams).case;
  const kase = CASES.includes(raw as EditRequestCase)
    ? (raw as EditRequestCase)
    : "empty";

  return <EditRequestBoardHarness kase={kase} />;
}
