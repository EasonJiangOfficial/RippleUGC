import { notFound } from "next/navigation";
import { Suspense } from "react";

import { BoostedUnavailableReasons } from "@/e2e/visual/harness-components/BoostedUnavailableReasons";

/** Visual-verification harness — Boosted accounts that cannot post, reason named. Dev only. */
export default function BoostedUnavailableReasonsHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <Suspense><BoostedUnavailableReasons /></Suspense>;
}
