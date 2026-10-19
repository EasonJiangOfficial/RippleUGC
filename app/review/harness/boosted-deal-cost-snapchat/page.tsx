import { notFound } from "next/navigation";

import { BoostedDealCostSnapchat } from "@/e2e/visual/harness-components/BoostedDealCostSnapchat";

/** Visual-verification harness: the Boosted deal price, with and without Snapchat. Dev only. */
export default function BoostedDealCostSnapchatHarness() {
  if (process.env.NODE_ENV === "production") notFound();
  return <BoostedDealCostSnapchat />;
}
