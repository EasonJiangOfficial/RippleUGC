import { notFound } from "next/navigation";

import { BoostedSnapchatSurfaces } from "@/e2e/visual/harness-components/BoostedSnapchatSurfaces";

/** Visual-verification harness: Boosted Snapchat outside the composer. Dev only. */
export default function BoostedSnapchatSurfacesHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <BoostedSnapchatSurfaces />;
}
