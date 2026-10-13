import { notFound } from "next/navigation";
import { Suspense } from "react";

import { BoostedCrosspostToggle } from "@/e2e/visual/harness-components/BoostedCrosspostToggle";

/** Visual-verification harness: the composer's boosted Facebook switch and YouTube title. Dev only. */
export default function BoostedCrosspostToggleHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <Suspense><BoostedCrosspostToggle /></Suspense>;
}
