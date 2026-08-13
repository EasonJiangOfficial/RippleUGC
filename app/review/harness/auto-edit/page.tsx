import { notFound } from "next/navigation";
import {
  AutoEditPageHarness,
  type AutoEditPageCase,
} from "@/e2e/visual/harness-components/AutoEditPageHarness";

/**
 * Visual-verification harness — `/auto-edit` (components/auto-edit/
 * AutoEditPageView.tsx) rendered against fixtures.
 *
 * `?case=deliveries|empty|upload|lite|bulk-partial`
 *
 * Gated out of production builds — see planner-edit-request's harness page
 * for the full reasoning (no reachable production URL, so no auth check is
 * needed here either).
 */
const CASES: AutoEditPageCase[] = [
  "deliveries",
  "empty",
  "upload",
  "lite",
  "bulk-partial",
];

export default async function AutoEditHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const raw = (await searchParams).case;
  const kase = CASES.includes(raw as AutoEditPageCase)
    ? (raw as AutoEditPageCase)
    : "deliveries";

  return <AutoEditPageHarness kase={kase} />;
}
