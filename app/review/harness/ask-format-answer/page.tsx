import { notFound } from "next/navigation";
import { AskFormatAnswerState } from "@/e2e/visual/harness-components/AskFormatAnswerState";

/**
 * Visual-verification harness — the revamped corpus-grounded Ask answer for
 * a "most popular <campaign> formats" question (2026-07-31), including the
 * format citation cards' new peak-views + trending-freshness stat row.
 * Shell-less so it renders without auth locally. Gated out of production
 * builds.
 */
export default function AskFormatAnswerHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AskFormatAnswerState />;
}
