import { notFound } from "next/navigation";

import { AdminBoostedByCreator } from "@/e2e/visual/harness-components/AdminBoostedByCreator";

/** Visual-verification harness — Boosted deal picker grouped by creator. Dev only. */
export default function AdminBoostedByCreatorHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AdminBoostedByCreator />;
}
