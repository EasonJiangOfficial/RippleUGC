import { notFound } from "next/navigation";
import { Suspense } from "react";

import { BoostedSnapchatAdmin } from "@/e2e/visual/harness-components/BoostedSnapchatAdmin";

/** Visual-verification harness: Snapchat + trial reels on the deal cards and the admin side. Dev only. */
export default function BoostedSnapchatAdminHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <Suspense><BoostedSnapchatAdmin /></Suspense>;
}
