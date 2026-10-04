import { notFound } from "next/navigation";

import { AdminBoostedSwelloSetup } from "@/e2e/visual/harness-components/AdminBoostedSwelloSetup";

/** Visual-verification harness — Boosted deals that cannot post yet, counted and marked. Dev only. */
export default function AdminBoostedSwelloSetupHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AdminBoostedSwelloSetup />;
}
