import { notFound } from "next/navigation";
import { BrandDashboardDealFilter } from "@/e2e/visual/harness-components/BrandDashboardDealFilter";

/**
 * Visual-verification harness: the brand dashboard's UGC deal filters (Top
 * videos, Latest posts). Only renders under `next dev`; stubbed data only.
 */
export default function BrandDashboardDealFilterHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <BrandDashboardDealFilter />;
}
